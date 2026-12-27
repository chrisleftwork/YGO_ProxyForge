"""One-request native PDF endpoint and disconnect-owned cleanup.

Private WIP; mount only after the renderer, transport and integration review.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import struct
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from .pdf_builder import _unique_json_object
from .single_pdf_plan import SinglePDFError, parse_plan
from .single_pdf_run import SinglePDFRun
from .single_pdf_temp import PDFTempStore
from .single_pdf_writer import PDFSpoolCancelled, PDFSpoolError


_INPUT_MAGIC = b"PFIN1\n"
_OUTPUT_MAGIC = b"PFOUT1\n"
_METADATA_LIMIT = 32 * 1024 * 1024
_INPUT_LIMIT = 546 * 1024 * 1024
_ERROR_LIMIT = 65536
_DATA_CHUNK = 1024 * 1024
_LOG = logging.getLogger(__name__)


def _frame(tag, payload):
    if type(tag) is not bytes or len(tag) != 1 or type(payload) is not bytes or len(payload) > 0xffffffff:
        raise ValueError("invalid PDF output frame")
    return tag + struct.pack(">I", len(payload)) + payload


def _json_bytes(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode("ascii")


async def _wait_for_progress(work, queue):
    """Wait for real progress or worker completion without a polling delay."""
    waiting = asyncio.create_task(queue.get())
    try:
        done, _pending = await asyncio.wait((work, waiting), return_when=asyncio.FIRST_COMPLETED)
        return waiting.result() if waiting in done else None
    finally:
        if not waiting.done():
            waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)


async def _owned_io(state, operation, *args):
    """Keep a file operation owned even if its awaiting request is cancelled."""
    task = asyncio.create_task(asyncio.to_thread(operation, *args))
    state["io"] = task
    try:
        return await asyncio.shield(task)
    finally:
        if task.done():
            state["io"] = None


def _append_chunk(path, data):
    with open(path, "ab") as output:
        return output.write(data)


def _read_chunk(path, offset, length):
    with open(path, "rb") as source:
        source.seek(offset)
        return source.read(length)


def _error_payload(error):
    if isinstance(error, SinglePDFError):
        if error.kind == "material":
            value = {"kind":"material", "code":error.reason, **error.detail}
            if "quality" not in value:
                value = {"kind":"material", "actionable":False, "reason":"association-unavailable"}
        elif error.kind == "fit":
            value = ({"kind":"fit", "actionable":False, "reason":error.reason}
                     if error.detail.get("actionable") is False else {"kind":"fit", **error.detail})
        else:
            value = {"kind":error.kind, "reason":error.reason, **error.detail}
    elif isinstance(error, PDFSpoolCancelled):
        value = {"kind":"cancelled", "reason":"cancelled"}
    elif isinstance(error, PDFSpoolError):
        value = {"kind":"capacity", "reason":"output-unavailable"}
    else:
        value = {"kind":"internal", "reason":"export-failed"}
    try:
        payload = _json_bytes(value)
    except (ValueError, TypeError, OverflowError, RecursionError):
        payload = b""
    if not payload or len(payload) > _ERROR_LIMIT:
        kind = value.get("kind", "internal")
        payload = _json_bytes({"kind":kind, "actionable":False, "reason":"oversized"})
    return payload


def _first_party(scope):
    if scope.get("type") != "http" or scope.get("method") != "POST" or scope.get("scheme") != "http":
        raise SinglePDFError("request", "invalid-origin")
    headers = scope.get("headers")
    if type(headers) is not list:
        raise SinglePDFError("request", "invalid-origin")
    def one(name, required=False):
        values = [value for key,value in headers if key.lower() == name]
        if len(values) > 1 or required and len(values) != 1:
            raise SinglePDFError("request", "invalid-origin")
        try:
            return values[0].decode("ascii") if values else None
        except UnicodeError as error:
            raise SinglePDFError("request", "invalid-origin") from error
    host, origin = one(b"host", True), one(b"origin", True)
    try:
        parsed = urlsplit("http://" + host)
        port = parsed.port
    except ValueError as error:
        raise SinglePDFError("request", "invalid-origin") from error
    if (parsed.hostname not in ("127.0.0.1", "localhost", "::1") or parsed.username or parsed.password
            or parsed.path or parsed.query or parsed.fragment or port is None or origin != "http://" + host
            or one(b"sec-fetch-site") not in (None, "same-origin")
            or one(b"content-type", True) != "application/vnd.proxyforge.pdf-input-v1"):
        raise SinglePDFError("request", "invalid-origin")
    length = one(b"content-length")
    if length is not None and (not length.isdecimal() or len(length) > 12 or int(length) > _INPUT_LIMIT):
        raise SinglePDFError("capacity", "input-byte-limit")
    return int(length) if length is not None else None


class _Input:
    def __init__(self, request):
        self._source = request.stream().__aiter__()
        self._buffer = b""
        self._offset = 0
        self._finished = False
        self.count = 0

    async def _fill(self):
        while self._offset == len(self._buffer) and not self._finished:
            try:
                self._buffer = await self._source.__anext__()
                self._offset = 0
            except StopAsyncIteration:
                self._finished = True
                self._buffer = b""
        return self._offset < len(self._buffer)

    async def read_exact(self, count):
        if type(count) is not int or count < 0 or self.count + count > _INPUT_LIMIT:
            raise SinglePDFError("capacity", "input-byte-limit")
        result = bytearray()
        while len(result) < count:
            if not await self._fill():
                raise SinglePDFError("request", "truncated-input")
            take = min(count - len(result), len(self._buffer) - self._offset)
            result.extend(self._buffer[self._offset:self._offset + take])
            self._offset += take
            self.count += take
        return bytes(result)

    async def end(self):
        if await self._fill():
            raise SinglePDFError("request", "extra-input")


class _OwnedStreamingResponse(StreamingResponse):
    """Retain the attempt when send or disconnect ends response iteration."""

    def __init__(self, content, owner, state, **kwargs):
        super().__init__(content, **kwargs)
        self._owner, self._state = owner, state

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            # This runs even when the iterator is suspended at a yield, or
            # when sending the response start fails before its first advance.
            self._state["cancel"].set()
            self._owner._schedule_cleanup(self._state)


class SinglePDFOwner:
    """One active request; cancelled work stays busy until actual cleanup."""

    def __init__(self):
        self._active = None
        self._cleanup_tasks = set()
        self._closing = False
        self._temp_store = PDFTempStore()

    async def startup(self):
        try:
            result = await asyncio.to_thread(self._temp_store.sweep)
        except OSError:
            # A bad scratch root or sweep must not prevent unrelated App
            # startup. Each export still rechecks its gate before creating.
            _LOG.exception("Could not scan the PDF scratch folder at startup")
            return {"removed":0, "skipped":0, "failures":("startup-sweep",)}
        if result["failures"]:
            _LOG.error("Could not remove %d orphaned PDF folders at startup", len(result["failures"]))
        return result

    async def _cleanup(self, state, *, completed=False):
        if not completed:
            state["cancel"].set()
        io = state.get("io")
        if io is not None:
            try:
                await asyncio.shield(io)
            except asyncio.CancelledError:
                raise
            except Exception:
                # The request already reports the I/O failure; its closed
                # file descriptor is safe to remove with the attempt folder.
                pass
            state["io"] = None
        stream = None if completed else state.get("stream")
        if stream is not None:
            await stream.aclose()
            state["stream"] = None
        work = state.get("work")
        if work is not None:
            try:
                await asyncio.shield(work)
            except asyncio.CancelledError:
                # Never release shared resources while a worker can still run.
                raise
            except Exception:
                pass
        failures = []
        runner = state.get("runner")
        if runner is not None:
            try:
                await asyncio.to_thread(runner.close)
            except Exception as error:
                failures.append(error)
                _LOG.exception("Could not close PDF rendering resources")
        try:
            await asyncio.to_thread(state["tmp"].cleanup)
        except Exception as error:
            failures.append(error)
            _LOG.exception("Could not remove the PDF scratch folder; startup will check it")
        if self._active is state:
            self._active = None
        if failures:
            raise PDFSpoolError("PDF cleanup did not complete.") from failures[0]

    def _schedule_cleanup(self, state, *, completed=False):
        prior = state.get("cleanup")
        if prior is not None:
            return prior
        task = asyncio.create_task(self._cleanup(state, completed=completed))
        state["cleanup"] = task
        self._cleanup_tasks.add(task)
        def finished(done):
            self._cleanup_tasks.discard(done)
            if not done.cancelled():
                done.exception()
        task.add_done_callback(finished)
        return task

    async def endpoint(self, request: Request):
        state = None
        first_party = False
        try:
            expected_length = _first_party(request.scope)
            first_party = True
            if self._closing or self._active is not None:
                raise SinglePDFError("capacity", "export-busy")
            state = {"tmp":self._temp_store.create(), "cancel":threading.Event(),
                     "runner":None, "work":None, "io":None,
                     "parent":asyncio.current_task(), "stream_task":None, "stream":None}
            self._active = state
            scratch = Path(state["tmp"].name)
            reader = _Input(request)
            if await reader.read_exact(len(_INPUT_MAGIC)) != _INPUT_MAGIC:
                raise SinglePDFError("request", "invalid-framing")
            metadata_size = struct.unpack(">I", await reader.read_exact(4))[0]
            if metadata_size == 0 or metadata_size > _METADATA_LIMIT:
                raise SinglePDFError("capacity", "metadata-byte-limit")
            raw = await reader.read_exact(metadata_size)
            try:
                metadata = json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=_unique_json_object,
                    parse_constant=lambda _value: (_ for _ in ()).throw(ValueError("invalid number")))
                plan = parse_plan(metadata)
            except SinglePDFError:
                raise
            except (ValueError, TypeError, UnicodeError, RecursionError) as error:
                raise SinglePDFError("request", "invalid-metadata") from error
            declared = len(_INPUT_MAGIC) + 4 + metadata_size + sum(row["byteLength"] for row in plan["originals"].values())
            if declared > _INPUT_LIMIT or expected_length is not None and expected_length != declared:
                raise SinglePDFError("capacity", "input-byte-limit")
            paths = {}
            for ident, row in plan["originals"].items():
                fd, name = tempfile.mkstemp(prefix="original-", dir=scratch)
                path = Path(name)
                digest = hashlib.sha256()
                remaining = row["byteLength"]
                os.close(fd)
                while remaining:
                    block = await reader.read_exact(min(remaining, _DATA_CHUNK))
                    count = await _owned_io(state, _append_chunk, path, block)
                    if count != len(block):
                        raise SinglePDFError("capacity", "staging-failed")
                    digest.update(block)
                    remaining -= len(block)
                if "sha256:" + digest.hexdigest() != ident:
                    owners = plan["originalOwners"][ident]
                    if owners:
                        front = owners[0]
                        raise SinglePDFError("missing-picture", "invalid", tileId=front["tileId"],
                            copyIds=list(front["copyIds"]), name=front["model"].get("name", ""), attachmentId=ident)
                    raise SinglePDFError("request", "invalid-custom-back")
                paths[ident] = path
            await reader.end()
            if expected_length is not None and reader.count != expected_length:
                raise SinglePDFError("request", "truncated-input")
            queue = asyncio.Queue()
            loop = asyncio.get_running_loop()
            def progress(completed, total):
                loop.call_soon_threadsafe(queue.put_nowait, (completed, total))
            runner = SinglePDFRun(plan, paths, scratch, state["cancel"], progress)
            state["runner"] = runner

            async def stream():
                state["stream_task"] = asyncio.current_task()
                try:
                    yield _OUTPUT_MAGIC
                    state["work"] = asyncio.create_task(asyncio.to_thread(runner.run))
                    while not state["work"].done():
                        current = await _wait_for_progress(state["work"], queue)
                        if current is not None:
                            completed, total = current
                            yield _frame(b"P", _json_bytes({"completed":completed, "total":total}))
                    # Callbacks submitted by the worker precede its completion.
                    await asyncio.sleep(0)
                    while not queue.empty():
                        completed, total = queue.get_nowait()
                        yield _frame(b"P", _json_bytes({"completed":completed, "total":total}))
                    result = await state["work"]
                    if state["cancel"].is_set():
                        raise PDFSpoolCancelled("The PDF export was cancelled.")
                    header = {"jobId":plan["jobId"], "attempt":plan["attempt"],
                              "snapshotId":plan["snapshotId"], "byteLength":result["byteLength"]}
                    yield _frame(b"M", _json_bytes(header))
                    remaining = result["byteLength"]
                    offset = 0
                    while remaining:
                        if state["cancel"].is_set():
                            raise PDFSpoolCancelled("The PDF export was cancelled.")
                        block = await _owned_io(state, _read_chunk, result["path"], offset,
                                                min(remaining, _DATA_CHUNK))
                        if not block:
                            raise SinglePDFError("internal", "staged-output-truncated")
                        remaining -= len(block)
                        offset += len(block)
                        yield _frame(b"D", block)
                    if state["cancel"].is_set():
                        raise PDFSpoolCancelled("The PDF export was cancelled.")
                    # The staged file has been fully sent and closed. Release
                    # the one request folder before success is declared.
                    state["stream"] = None
                    cleanup = self._schedule_cleanup(state, completed=True)
                    await asyncio.shield(cleanup)
                    if state["cancel"].is_set():
                        raise PDFSpoolCancelled("The PDF export was cancelled.")
                    yield _frame(b"Z", b"")
                except asyncio.CancelledError:
                    state["cancel"].set()
                    raise
                except Exception as error:
                    yield _frame(b"E", _error_payload(error))
                finally:
                    state["cancel"].set()
            state["stream"] = stream()
            return _OwnedStreamingResponse(state["stream"], self, state,
                media_type="application/vnd.proxyforge.pdf-stream-v1", headers={"Cache-Control":"no-store"})
        except asyncio.CancelledError:
            if state is not None:
                self._schedule_cleanup(state)
            raise
        except BaseException as error:
            if state is not None:
                self._schedule_cleanup(state)
            if first_party and isinstance(error, SinglePDFError) and error.kind not in ("capacity",):
                payload = _error_payload(error)
                async def refused():
                    yield _OUTPUT_MAGIC
                    yield _frame(b"E", payload)
                return StreamingResponse(refused(), media_type="application/vnd.proxyforge.pdf-stream-v1",
                                         headers={"Cache-Control":"no-store"})
            status = 413 if isinstance(error, SinglePDFError) and error.kind == "capacity" else 400
            return JSONResponse(status_code=status, content=json.loads(_error_payload(error)))

    async def shutdown(self):
        self._closing = True
        state = self._active
        if state is not None:
            state["cancel"].set()
            parent = state.get("stream_task") or state.get("parent")
            if parent is not None and parent is not asyncio.current_task() and not parent.done():
                parent.cancel()
                await asyncio.gather(parent, return_exceptions=True)
            if self._active is state:
                self._schedule_cleanup(state)
        tasks = tuple(self._cleanup_tasks)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        return self._active is None
