from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
import math
import os
import secrets
import threading
import time
from datetime import date
from types import MappingProxyType
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from . import assets
from .config import (CLIENT_DIR, NATIVE_OPTIONAL_DECLARATION_SHA256, NATIVE_OPTIONAL_EXPECTATION_SHA256,
                     AssetModeError, AssetPlanError, lossless_assets_available, normalize_asset_mode)
from .cutout_executor import CutoutExecutor, CutoutExecutorBusy
from .cutout_export import router as cutout_export_router
from .cutout_inference import (CUTOUT_PREFIX, CutoutLocalBoundary, InferenceWorker,
                              create_inference_router, local_loopback_authorities)
from .cutout_models import ModelStore, create_model_router
from .deviantart import router as deviantart_router
from .pdf_builder import (ArtworkUnavailableError, Job, NativeServerOperations, PAPER_SIZES_MM, PdfRequestError, _checked_freeze, _checked_plain,
                          _unique_json_object, build_deck_pdf, parse_job)
from .art_placement import (IMAGE_MIMES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS,
                            frame_is_opaque, is_image_source, is_mode_values)
from .renderer import (
    CompositionModelError,
    EXTRA_ATTRIBUTE_KEYS,
    composition_sources,
    measure_card_text,
    plan_checked_ordinary_front,
    prepare_source,
    render_card_image,
    selected_title_plan,
    validate_composition_model,
)

LOG = logging.getLogger("proxyforge")

app = FastAPI(title="YGO ProxyForge Local", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _native_v2_first_party_origin(scope):
    """Validate a direct same-origin loopback v2 POST, without creating a session.

    The future ingress must call this *outside* wildcard CORS, including before
    preflight handling, and separately authenticate the reservation/session.
    This boundary trusts the locally served app and local processes; browser
    headers do not prove that a particular UI click occurred.
    """
    paths = {"/api/export-pdf/v2/reserve", "/api/export-pdf/v2/admit",
             "/api/export-pdf/v2/render", "/api/export-pdf/v2/retire",
             "/api/export-pdf/v2/recover-retire"}
    try:
        if (type(scope) is not dict or scope.get("type") != "http" or scope.get("method") != "POST"
                or scope.get("scheme") != "http" or scope.get("root_path", "") != ""
                or scope.get("path") not in paths or type(scope.get("query_string")) is not bytes
                or scope["query_string"] != b"" or type(scope.get("raw_path")) is not bytes
                or scope["raw_path"] != scope["path"].encode("ascii")):
            raise PdfRequestError("The checked native request origin is not valid.")
        authorities = local_loopback_authorities(scope["client"], scope["server"])
        if not authorities:
            raise PdfRequestError("The checked native request origin is not valid.")
        required = {b"host", b"origin", b"sec-fetch-site", b"sec-fetch-mode",
                    b"sec-fetch-dest", b"content-type"}
        values = {}
        if type(scope.get("headers")) is not list:
            raise PdfRequestError("The checked native request origin is not valid.")
        for pair in scope["headers"]:
            if (not isinstance(pair, (tuple, list)) or len(pair) != 2
                    or type(pair[0]) is not bytes or type(pair[1]) is not bytes):
                raise PdfRequestError("The checked native request origin is not valid.")
            name = pair[0].lower()
            if name in required:
                if name in values:
                    raise PdfRequestError("The checked native request origin is not valid.")
                values[name] = pair[1].decode("ascii", errors="strict")
        if set(values) != required:
            raise PdfRequestError("The checked native request origin is not valid.")
        host = values[b"host"]
        if (host not in authorities or values[b"origin"] != "http://" + host
                or values[b"sec-fetch-site"] != "same-origin"
                or values[b"sec-fetch-mode"] not in ("cors", "same-origin")
                or values[b"sec-fetch-dest"] != "empty"
                or values[b"content-type"] != "application/json; charset=utf-8"):
            raise PdfRequestError("The checked native request origin is not valid.")
        return "http://" + host
    except (KeyError, TypeError, ValueError, UnicodeError) as exc:
        if isinstance(exc, PdfRequestError):
            raise
        raise PdfRequestError("The checked native request origin is not valid.") from exc


def _native_v2_credentials(scope):
    """Extract the port-scoped session cookie and, except at reserve, a ticket.

    These values are only presented capabilities; the reservation owner must
    still authenticate them against the same validated first-party origin.
    """
    _native_v2_first_party_origin(scope)
    cookies, tickets, commitments, proofs = [], [], [], []
    for name, value in scope["headers"]:
        if name.lower() == b"cookie":
            cookies.append(value)
        elif name.lower() == b"x-pf-native-ticket":
            tickets.append(value)
        elif name.lower() == b"x-pf-native-recovery-commitment":
            commitments.append(value)
        elif name.lower() == b"x-pf-native-recovery-proof":
            proofs.append(value)
        elif name.lower().startswith(b"x-pf-native-recovery-"):
            raise PdfRequestError("The checked native credentials are not valid.")
    if len(cookies) > 1 or len(tickets) > 1 or proofs:
        raise PdfRequestError("The checked native credentials are not valid.")

    def token(value):
        allowed = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
        if type(value) is not bytes or len(value) != 43 or any(ch not in allowed for ch in value):
            raise PdfRequestError("The checked native credentials are not valid.")
        return value.decode("ascii")

    session = None
    cookie_name = b"pf_native_v2_" + str(scope["server"][1]).encode("ascii")
    if cookies:
        if any(ch < 32 or ch == 127 for ch in cookies[0]):
            raise PdfRequestError("The checked native credentials are not valid.")
        for part in cookies[0].split(b";"):
            name, separator, value = part.lstrip(b" ").partition(b"=")
            if name.rstrip(b" ") == cookie_name and name != cookie_name:
                raise PdfRequestError("The checked native credentials are not valid.")
            if name == cookie_name:
                if not separator or session is not None:
                    raise PdfRequestError("The checked native credentials are not valid.")
                session = token(value)
    if scope["path"] == "/api/export-pdf/v2/reserve":
        if tickets or len(commitments) != 1 or not _native_v2_hex(commitments[0]):
            raise PdfRequestError("The checked native credentials are not valid.")
        return session, None
    if commitments or session is None or len(tickets) != 1:
        raise PdfRequestError("The checked native credentials are not valid.")
    return session, token(tickets[0])


def _native_v2_hex(value):
    return (type(value) is bytes and len(value) == 64
            and all(ch in b"0123456789abcdef" for ch in value))


def _native_v2_recovery_credentials(scope):
    origin = _native_v2_first_party_origin(scope)
    if scope["path"] != "/api/export-pdf/v2/recover-retire":
        raise PdfRequestError("The checked native recovery is unavailable.")
    cookies, tickets, proofs, commitments = [], [], [], []
    for name, value in scope["headers"]:
        lower = name.lower()
        if lower == b"cookie":
            cookies.append(value)
        elif lower == b"x-pf-native-ticket":
            tickets.append(value)
        elif lower == b"x-pf-native-recovery-proof":
            proofs.append(value)
        elif lower == b"x-pf-native-recovery-commitment":
            commitments.append(value)
        elif lower.startswith(b"x-pf-native-recovery-"):
            raise PdfRequestError("The checked native recovery is unavailable.")
    allowed = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
    if (cookies or commitments or len(tickets) != 1 or len(proofs) != 1 or not _native_v2_hex(proofs[0])
            or len(tickets[0]) != 43 or any(ch not in allowed for ch in tickets[0])):
        raise PdfRequestError("The checked native recovery is unavailable.")
    return origin, tickets[0].decode("ascii"), proofs[0]


async def _native_v2_receive_body(scope, receive, limit):
    """Read one bounded ASGI request, refusing truncation and disconnects."""
    _native_v2_first_party_origin(scope)
    expected_limit = 256 * 1024 * 1024 if scope["path"] == "/api/export-pdf/v2/admit" else 65536
    if type(limit) is not int or limit != expected_limit or not callable(receive):
        raise PdfRequestError("The checked native request body is not valid.")
    lengths = [value for name, value in scope["headers"] if name.lower() == b"content-length"]
    transfers = [value for name, value in scope["headers"] if name.lower() == b"transfer-encoding"]
    if (len(lengths) > 1 or (lengths and transfers)
            or (lengths and (not lengths[0] or len(lengths[0]) > 12 or not lengths[0].isdigit()))):
        raise PdfRequestError("The checked native request body is not valid.")
    declared = int(lengths[0]) if lengths else None
    if declared is not None and declared > limit:
        raise PdfRequestError("The checked native request body is not valid.")
    body = bytearray()
    for _ in range(65536):
        message = await receive()
        if (type(message) is not dict or message.get("type") != "http.request"
                or type(message.get("body", b"")) is not bytes
                or type(message.get("more_body", False)) is not bool):
            raise PdfRequestError("The checked native request body is not valid.")
        chunk = message.get("body", b"")
        if (len(chunk) > limit - len(body)
                or (declared is not None and len(chunk) > declared - len(body))):
            raise PdfRequestError("The checked native request body is not valid.")
        body.extend(chunk)
        if not message.get("more_body", False):
            if declared is not None and declared != len(body):
                raise PdfRequestError("The checked native request body is not valid.")
            return bytes(body)
    raise PdfRequestError("The checked native request body is not valid.")


class _NativeV2ClosedBoundary:
    """Keep v2 ingress and its serving owner outside wildcard v1 CORS."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path")
        raw = scope.get("raw_path")
        root = scope.get("root_path", "")
        effective = path
        # Match Starlette's segment-aware root stripping for route matching.
        if type(path) is str and type(root) is str and root and path.startswith(root):
            if path == root:
                effective = ""
            elif path[len(root)] == "/":
                effective = path[len(root):]
        is_v2 = ((type(path) is str and path.startswith("/api/export-pdf/v2"))
                 or (type(effective) is str and effective.startswith("/api/export-pdf/v2"))
                 or (type(raw) is bytes and raw.startswith(b"/api/export-pdf/v2")))
        owner = getattr(app.state, "_pf_native_v2_owner", None)
        if (type(owner) is not _NativeV2PrivateIngress or owner._closing
                or owner._workers._loop is not asyncio.get_running_loop()):
            owner = None
        if not is_v2:
            if not (owner is not None and scope.get("type") == "http"
                    and scope.get("method") == "GET" and path == "/api/health"):
                await self.app(scope, receive, send)
                return
            start = None
            passthrough = False

            async def health_send(message):
                nonlocal start, passthrough
                if passthrough:
                    await send(message)
                    return
                if message.get("type") == "http.response.start":
                    start = message
                    return
                if message.get("type") != "http.response.body" or start is None:
                    if start is not None:
                        await send(start)
                    passthrough = True
                    await send(message)
                    return
                body = message.get("body", b"")
                if (start.get("status") != 200 or message.get("more_body", False)
                        or type(body) is not bytes or len(body) > 65536):
                    await send(start)
                    passthrough = True
                    await send(message)
                    return
                try:
                    payload = json.loads(body, object_pairs_hook=_unique_json_object)
                    valid = (type(payload) is dict and payload.get("status") == "ok"
                             and payload.get("engine") == "python-pillow-reportlab"
                             and type(payload.get("api")) is int and payload["api"] >= 3
                             and type(payload.get("capabilities")) is dict
                             and "checkedNativePdf" not in payload["capabilities"]
                             and "checkedNativePdfPrint" not in payload["capabilities"])
                except (ValueError, TypeError):
                    valid = False
                if (valid and not owner._closing
                        and len(owner._workers._tasks) < owner._MAX_REQUESTS
                        and getattr(app.state, "_pf_native_v2_owner", None) is owner):
                    try:
                        task = owner._workers._track(asyncio.to_thread(owner.authority_current))
                        done, _pending = await asyncio.wait((task,), timeout=0.75)
                        valid = task in done and task.result() is True
                    except Exception:
                        valid = False
                else:
                    valid = False
                if valid and not owner._closing and getattr(app.state, "_pf_native_v2_owner", None) is owner:
                    payload["capabilities"]["checkedNativePdf"] = {
                        "version": 2, "cookieRecovery": True,
                        "declarationSha256": NATIVE_OPTIONAL_DECLARATION_SHA256,
                        "optionalAuthoritySha256": NATIVE_OPTIONAL_EXPECTATION_SHA256,
                    }
                    payload["capabilities"]["checkedNativePdfPrint"] = {
                        "version": 1, "backModes": ["none", "custom"], "registrationMarks": True,
                        "cropMarks": True, "bleed": True, "cutBorder": True,
                    }
                    updated = json.dumps(payload, separators=(",", ":"), ensure_ascii=True).encode("ascii")
                    # Shutdown can begin while response headers are being sent.
                    # Omitting length permits a last-moment return to the original body.
                    start = dict(start)
                    start["headers"] = [(key, value) for key, value in start.get("headers", [])
                                        if key.lower() != b"content-length"]
                    await send(start)
                    if not owner._closing and getattr(app.state, "_pf_native_v2_owner", None) is owner:
                        message = dict(message, body=updated)
                else:
                    await send(start)
                passthrough = True
                await send(message)

            await self.app(scope, receive, health_send)
            return
        if scope.get("type") == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope.get("type") != "http":
            return
        try:
            _native_v2_first_party_origin(scope)
        except PdfRequestError:
            await Response(status_code=403)(scope, receive, send)
            return
        if owner is None:
            await Response(status_code=404)(scope, receive, send)
            return
        started = False

        async def guarded_send(message):
            nonlocal started
            if message.get("type") == "http.response.start":
                started = True
            await send(message)

        try:
            await owner(scope, receive, guarded_send)
        except PdfRequestError:
            if started:
                raise
            await Response(status_code=503)(scope, receive, send)


# Starlette adds later middleware outside earlier middleware. Keep this guard
# outside wildcard CORSMiddleware, including when a real v2 owner is attached.
app.add_middleware(_NativeV2ClosedBoundary)


class _NativeV2IdleReservations:
    """Bounded in-process first-party sessions and worker-free reservations.

    This private owner has no route and cannot admit or render an operation.
    The future ingress must protect the session as an HttpOnly same-origin
    cookie and serialize every later admission with this same reservation lock.
    A returned session or ticket is not proof of a UI click.
    """

    _TTL_SECONDS = 300
    _TERMINAL_SECONDS = 600
    _MAX_RESERVATIONS = 64
    _MAX_PER_SESSION = 8

    def __init__(self):
        self._lock = threading.RLock()
        self._sessions = {}
        self._current_sessions = {}
        self._reservations = {}

    def _prune(self, now):
        # Expiration of an idle reservation closes only that worker-free
        # state. Future admitted operations must never be discarded here.
        for ticket, record in list(self._reservations.items()):
            if record["state"] == "idle" and now >= record["deadline"]:
                record["terminal"] = MappingProxyType({"version": 2, "ticket": ticket,
                    "requestSha256": record["identity"]["requestSha256"], "admission": None,
                    "closed": True, "disposition": "cancelled", "publication": "not-committed", "pdfSha256": None})
                record["state"], record["retain_until"] = "closed", now + self._TERMINAL_SECONDS
            elif (record["state"] == "closed" and not record["worker_held"]
                  and now >= record["retain_until"]):
                del self._reservations[ticket]
        used = {record["session"] for record in self._reservations.values()}
        for session in list(self._sessions):
            if session not in used:
                del self._sessions[session]
        for origin, session in list(self._current_sessions.items()):
            if session not in self._sessions:
                del self._current_sessions[origin]

    def reserve(self, scope, body, session=None):
        """Return a real idle reservation and its server-owned session token.

        A caller may set the returned token only in its protected same-origin
        session cookie. No worker, native material or PDF operation is created.
        """
        origin = _native_v2_first_party_origin(scope)
        if scope["path"] != "/api/export-pdf/v2/reserve" or type(body) is not bytes or len(body) > 65536:
            raise PdfRequestError("The checked native reservation is not valid.")
        presented_session, _ticket = _native_v2_credentials(scope)
        if session is not None and session != presented_session:
            raise PdfRequestError("The checked native session is not valid.")
        commitment = next(value for name, value in scope["headers"]
                          if name.lower() == b"x-pf-native-recovery-commitment").decode("ascii")
        identity = _native_wire_json(body)
        try:
            if (set(identity) != {"version", "jobId", "attempt", "policy", "snapshotId", "requestSha256"}
                    or type(identity["version"]) is not int or identity["version"] != 2
                    or type(identity["attempt"]) is not int
                    or not 0 <= identity["attempt"] <= 9007199254740991
                    or identity["policy"] != "requested" or type(identity["snapshotId"]) is not str
                    or not identity["snapshotId"] or len(identity["snapshotId"]) > 256
                    or type(identity["requestSha256"]) is not str or len(identity["requestSha256"]) != 64
                    or any(ch not in "0123456789abcdef" for ch in identity["requestSha256"])):
                raise PdfRequestError("The checked native reservation is not valid.")
            identity["snapshotId"].encode("utf-8", errors="strict")
            parse_job({"job": {"v": 1, "jobId": identity["jobId"], "attempt": identity["attempt"],
                               "policy": "requested", "approved": []}})
            if session is not None and type(session) is not str:
                raise PdfRequestError("The checked native session is not valid.")
            with self._lock:
                now = time.monotonic()
                self._prune(now)
                if len(self._reservations) >= self._MAX_RESERVATIONS:
                    raise PdfRequestError("The checked native reservation capacity is unavailable.")
                if any(secrets.compare_digest(record["recovery_commitment"], commitment)
                       for record in self._reservations.values()):
                    raise PdfRequestError("The checked native reservation is unavailable.")
                if session is not None:
                    if self._sessions.get(session) != origin or self._current_sessions.get(origin) != session:
                        raise PdfRequestError("The checked native session is not valid.")
                    if sum(record["session"] == session for record in self._reservations.values()) >= self._MAX_PER_SESSION:
                        raise PdfRequestError("The checked native reservation capacity is unavailable.")
                else:
                    if (presented_session in self._sessions or any(record["origin"] == origin
                            and (record["state"] != "closed" or record["worker_held"])
                            for record in self._reservations.values())):
                        raise PdfRequestError("The checked native session is not available.")
                    session = secrets.token_urlsafe(32)
                    if session in self._sessions:
                        raise PdfRequestError("The checked native session is not available.")
                    self._sessions[session] = origin
                    self._current_sessions[origin] = session
                ticket = secrets.token_urlsafe(32)
                if ticket in self._reservations:
                    if not any(record["session"] == session for record in self._reservations.values()):
                        self._sessions.pop(session, None)
                        if self._current_sessions.get(origin) == session:
                            self._current_sessions.pop(origin, None)
                    raise PdfRequestError("The checked native reservation is not available.")
                expires = int(time.time() * 1000) + self._TTL_SECONDS * 1000
                self._reservations[ticket] = {"session": session, "origin": origin,
                    "identity": _checked_freeze(identity), "state": "idle", "deadline": now + self._TTL_SECONDS,
                    "retain_until": None, "terminal": None, "busy": False, "cancelled": False,
                    "owners": None, "delivery": None, "admission": None, "result": None,
                    "publication": "not-committed", "send_returned": False, "acknowledged": False,
                    "claim": None, "claim_operations": None, "worker_started": False, "worker_held": False,
                    "recovery_commitment": commitment}
                return MappingProxyType({"version": 2, "ticket": ticket, "expiresAt": expires}), session
        except (KeyError, TypeError, ValueError, UnicodeError, OverflowError) as exc:
            if isinstance(exc, PdfRequestError):
                raise
            raise PdfRequestError("The checked native reservation is not valid.") from exc

    def retire_idle(self, scope, session, ticket, request):
        """Close only an unused reservation; never acknowledge a native worker."""
        origin = _native_v2_first_party_origin(scope)
        if scope["path"] != "/api/export-pdf/v2/retire":
            raise PdfRequestError("The checked native retirement is not valid.")
        return self._retire_idle(origin, session, ticket, request)

    def _retire_idle(self, origin, session, ticket, request, expected_record=None):
        if (type(origin) is not str or type(session) is not str or type(ticket) is not str
                or type(request) is not dict or set(request) != {"disposition", "admission", "pdfSha256"}
                or request["disposition"] != "cancelled" or request["admission"] is not None
                or request["pdfSha256"] is not None):
            raise PdfRequestError("The checked native retirement is not valid.")
        with self._lock:
            now = time.monotonic()
            self._prune(now)
            record = self._reservations.get(ticket)
            if (record is None or (expected_record is not None and record is not expected_record)
                    or self._sessions.get(session) != origin
                    or record["session"] != session or record["origin"] != origin):
                raise PdfRequestError("The checked native reservation is unavailable.")
            if record["state"] == "closed":
                if record["terminal"]["disposition"] != "cancelled" or record["terminal"]["admission"] is not None:
                    raise PdfRequestError("The checked native retirement is unavailable.")
                return record["terminal"]
            if record["state"] != "idle":
                raise PdfRequestError("The checked native retirement is pending.")
            terminal = MappingProxyType({"version": 2, "ticket": ticket,
                "requestSha256": record["identity"]["requestSha256"], "admission": None,
                "closed": True, "disposition": "cancelled", "publication": "not-committed", "pdfSha256": None})
            record["state"], record["terminal"], record["retain_until"] = "closed", terminal, now + self._TERMINAL_SECONDS
            return terminal

    def close_idle_for_shutdown(self):
        """Close only reservations that never claimed a worker."""
        with self._lock:
            now = time.monotonic()
            for ticket, record in self._reservations.items():
                if (record["state"] != "idle" or record["busy"] or record["worker_held"]
                        or record["claim"] is not None or record["delivery"] is not None):
                    continue
                terminal = MappingProxyType({"version": 2, "ticket": ticket,
                    "requestSha256": record["identity"]["requestSha256"], "admission": None,
                    "closed": True, "disposition": "cancelled", "publication": "not-committed", "pdfSha256": None})
                record["state"], record["terminal"], record["retain_until"] = "closed", terminal, now + self._TERMINAL_SECONDS

    def claim_admission(self, scope, session, ticket, body, operations):
        """Atomically authenticate and claim an idle reservation before dispatch."""
        origin = _native_v2_first_party_origin(scope)
        parsed_session, parsed_ticket = _native_v2_credentials(scope)
        if (scope["path"] != "/api/export-pdf/v2/admit" or type(session) is not str or type(ticket) is not str
                or parsed_session != session or parsed_ticket != ticket
                or type(body) is not bytes or not body or len(body) > 256 * 1024 * 1024
                or type(operations) is not NativeServerOperations):
            raise PdfRequestError("The checked native admission is not valid.")
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or self._sessions.get(session) != origin or record["session"] != session
                    or record["origin"] != origin or record["state"] != "idle"):
                raise PdfRequestError("The checked native reservation is unavailable.")
            if any(other is not record and (other["state"] not in ("idle", "closed") or other["worker_held"])
                   for other in self._reservations.values()):
                raise PdfRequestError("The checked native operation capacity is unavailable.")
            claim = object()
            record["state"], record["busy"], record["claim"] = "admitting", True, claim
            record["claim_operations"] = operations
            return record, claim

    def cancel_unstarted_claim(self, ticket, record, claim):
        """Retain cleanup ownership if dispatch failed before the worker began."""
        with self._lock:
            if (self._reservations.get(ticket) is record and record["claim"] is claim
                    and record["state"] == "admitting" and not record["worker_started"]):
                record["cancelled"], record["state"], record["busy"] = True, "cleanup", False
                return True
            return False

    def admit(self, scope, session, ticket, body, operations, record, claim):
        """Run exactly one previously authenticated, already claimed admission."""
        origin = _native_v2_first_party_origin(scope)
        parsed_session, parsed_ticket = _native_v2_credentials(scope)
        with self._lock:
            if (self._reservations.get(ticket) is not record or self._sessions.get(session) != origin
                    or parsed_session != session or parsed_ticket != ticket
                    or record["session"] != session or record["origin"] != origin
                    or record["claim"] is not claim or record["claim_operations"] is not operations
                    or type(body) is not bytes or not body or len(body) > 256 * 1024 * 1024
                    or record["state"] != "admitting"
                    or not record["busy"] or record["worker_started"]):
                raise PdfRequestError("The checked native claim is not valid.")
            record["worker_started"] = True

        def current(job, fronts, runs):
            with self._lock:
                owners = record["owners"]
                return (self._reservations.get(ticket) is record and not record["cancelled"]
                        and record["state"] in ("admitting", "admitted", "rendering", "ready",
                                                "serializing", "publishing", "published", "terminal-cleanup")
                        and time.monotonic() < record["deadline"]
                        and owners is not None and owners[0] is job and owners[1] is fronts and owners[2] is runs)

        def material_current(job, front, copies, asset_mode, selected, art, originals):
            with self._lock:
                owners = record["owners"]
                if owners is None or not current(job, owners[1], owners[2]):
                    return False
                for owned_front, material in zip(owners[1], owners[3]):
                    if owned_front is front:
                        return (copies is front["copyIds"] and asset_mode == material["assetMode"]
                                and selected == material["selected"] and art == material["art"]
                                and originals == material["originals"])
                return False

        def output_current(job, fronts, runs, options, back_owner):
            with self._lock:
                owners = record["owners"]
                return (owners is not None and current(job, fronts, runs) and options == owners[4]
                        and back_owner is owners[6])

        def wire_current(digest, job, operation):
            with self._lock:
                owners, delivery = record["owners"], record["delivery"]
                return (owners is not None and delivery is not None and current(job, owners[1], owners[2])
                        and digest == record["identity"]["requestSha256"]
                        and operation is delivery._operation._bound_operation)

        delivery = None
        try:
            with self._lock:
                if record["cancelled"] or time.monotonic() >= record["deadline"]:
                    raise PdfRequestError("The checked native operation was cancelled.")
            identity = record["identity"]
            if hashlib.sha256(body).hexdigest() != identity["requestSha256"]:
                raise PdfRequestError("The checked native reservation differs from the request.")
            owners = _native_wire_owners(body)
            job, fronts, runs, materials, options, snapshot, back_owner = owners
            if (job.job_id != identity["jobId"] or job.attempt != identity["attempt"]
                    or job.policy != identity["policy"] or snapshot != identity["snapshotId"]):
                raise PdfRequestError("The checked native reservation differs from the request.")
            with self._lock:
                if (record["cancelled"] or record["state"] != "admitting"
                        or time.monotonic() >= record["deadline"]):
                    raise PdfRequestError("The checked native operation was cancelled.")
                record["owners"] = owners
            delivery = _begin_native_v2(operations, version=2, job=job, fronts=fronts, runs=runs,
                materials=materials, options=options, back_owner=back_owner, accepted_current=current,
                material_current=material_current, output_current=output_current)
            with self._lock:
                record["delivery"] = delivery
                if (record["cancelled"] or record["state"] != "admitting"
                        or time.monotonic() >= record["deadline"]):
                    raise PdfRequestError("The checked native operation was cancelled.")
            admission = delivery.bind_wire(body, wire_current)
            with self._lock:
                record["admission"] = admission
                if (record["cancelled"] or record["state"] != "admitting"
                        or time.monotonic() >= record["deadline"]):
                    raise PdfRequestError("The checked native operation was cancelled.")
                record["state"], record["busy"] = "admitted", False
            return admission
        except BaseException:
            # Keep the exact delivery for a later genuine close even if the
            # admission response was never returned to the browser.
            with self._lock:
                if delivery is not None:
                    record["delivery"] = delivery
                record["cancelled"], record["state"], record["busy"] = True, "cleanup", False
            raise

    def claim_render(self, scope, session, ticket, admission):
        """Authenticate and claim one render before dispatching its worker."""
        origin = _native_v2_first_party_origin(scope)
        parsed_session, parsed_ticket = _native_v2_credentials(scope)
        if (scope["path"] != "/api/export-pdf/v2/render" or type(session) is not str or type(ticket) is not str
                or parsed_session != session or parsed_ticket != ticket or type(admission) is not dict):
            raise PdfRequestError("The checked native render request is not valid.")
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or self._sessions.get(session) != origin or record["session"] != session
                    or record["origin"] != origin or record["state"] != "admitted" or record["busy"]
                    or record["cancelled"] or time.monotonic() >= record["deadline"]
                    or record["admission"] is None or record["delivery"] is None):
                raise PdfRequestError("The checked native operation is unavailable.")
            try:
                matches = _native_same_json(admission, _checked_plain(record["admission"]))
            except (TypeError, ValueError, RecursionError) as exc:
                raise PdfRequestError("The checked native admission differs.") from exc
            if not matches:
                raise PdfRequestError("The checked native admission differs.")
            claim = object()
            record["render_claim"], record["render_started"] = claim, False
            record["state"], record["busy"] = "rendering", True
            return record, claim

    def cancel_unstarted_render(self, ticket, record, claim):
        with self._lock:
            if (self._reservations.get(ticket) is record and record.get("render_claim") is claim
                    and record["state"] == "rendering" and not record["render_started"]):
                record["cancelled"], record["state"], record["busy"] = True, "cleanup", False
                return True
            return False

    def stage_render(self, ticket, record, claim):
        """Run the exact claimed render; retain all result bytes in the owner."""
        with self._lock:
            if (self._reservations.get(ticket) is not record or record.get("render_claim") is not claim
                    or record["state"] != "rendering" or not record["busy"] or record["render_started"]):
                raise PdfRequestError("The checked native render claim is not valid.")
            record["render_started"] = True
            delivery = record["delivery"]
        try:
            with self._lock:
                if record["cancelled"] or time.monotonic() >= record["deadline"]:
                    raise PdfRequestError("The checked native operation was cancelled.")
            delivery.prepare()
            result = delivery.claim_wire()
            with self._lock:
                if (record["cancelled"] or record["state"] != "rendering"
                        or time.monotonic() >= record["deadline"]):
                    raise PdfRequestError("The checked native operation was cancelled.")
                # Only the server owner retains the mapping; nothing is sent
                # or returned to the caller before a future commit decision.
                record["result"], record["state"], record["busy"] = result, "ready", False
        except BaseException:
            try:
                delivery.cancel()
            finally:
                with self._lock:
                    record["cancelled"], record["state"], record["busy"] = True, "cleanup", False
            raise

    def retire_admitted(self, scope, session, ticket, request):
        """Cancel work; acknowledge only a proven pre-publication close.

        After commitment, latch cancellation but leave terminal state pending.
        Return (HTTP status, immutable body); 202 is never a terminal receipt.
        """
        origin = _native_v2_first_party_origin(scope)
        if scope["path"] != "/api/export-pdf/v2/retire":
            raise PdfRequestError("The checked native retirement is not valid.")
        return self._retire_admitted(origin, session, ticket, request)

    def _retire_admitted(self, origin, session, ticket, request, expected_record=None):
        if (type(origin) is not str or type(session) is not str or type(ticket) is not str
                or type(request) is not dict or set(request) != {"disposition", "admission", "pdfSha256"}
                or request["disposition"] != "cancelled" or request["pdfSha256"] is not None):
            raise PdfRequestError("The checked native retirement is not valid.")
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or (expected_record is not None and record is not expected_record)
                    or self._sessions.get(session) != origin or record["session"] != session
                    or record["origin"] != origin):
                raise PdfRequestError("The checked native reservation is unavailable.")
            if request["admission"] is not None:
                try:
                    matches = (record["admission"] is not None
                               and _native_same_json(request["admission"], _checked_plain(record["admission"])))
                except (TypeError, ValueError, RecursionError) as exc:
                    raise PdfRequestError("The checked native retirement admission differs.") from exc
                if not matches:
                    raise PdfRequestError("The checked native retirement admission differs.")
            if record["state"] == "closed":
                terminal = record["terminal"]
                if terminal["disposition"] != "cancelled":
                    raise PdfRequestError("The checked native retirement is unavailable.")
                return 200, terminal
            if record["state"] == "idle":
                return 200, self._retire_idle(origin, session, ticket, request, record)
            if record["state"] not in ("admitting", "admitted", "rendering", "ready", "serializing", "cleanup",
                                       "publishing", "published", "publication-failed", "terminal-cleanup"):
                raise PdfRequestError("The checked native retirement is unavailable.")
            record["cancelled"] = True
            postcommit = record["state"] in ("publishing", "published", "publication-failed", "terminal-cleanup")
            delivery, was_busy = record["delivery"], record["busy"] or postcommit
            if not was_busy:
                record["busy"], record["state"] = True, "cleanup"
            pending = MappingProxyType({"version": 2, "ticket": ticket,
                "requestSha256": record["identity"]["requestSha256"], "closed": False, "status": "pending"})
        try:
            if delivery is not None:
                delivery.cancel()
            if was_busy:
                return 202, pending
            closed = delivery is None or delivery.close()
            with self._lock:
                if not closed:
                    return 202, pending
                # bind_wire may have issued an admission before its response
                # was lost; never replace that server fact with null.
                admission = record["admission"]
                if admission is None and delivery is not None:
                    admission = delivery._issued_admission
                terminal = MappingProxyType({"version": 2, "ticket": ticket,
                    "requestSha256": record["identity"]["requestSha256"], "admission": admission,
                    "closed": True, "disposition": "cancelled", "publication": "not-committed", "pdfSha256": None})
                record["state"], record["terminal"] = "closed", terminal
                record["retain_until"] = time.monotonic() + self._TERMINAL_SECONDS
                record["owners"], record["delivery"], record["admission"], record["result"] = None, None, admission, None
                return 200, terminal
        finally:
            if not was_busy:
                with self._lock:
                    record["busy"] = False

    async def publish(self, scope, session, ticket, admission, send, owned_record, publication_claim, current):
        """Commit one staged result to ASGI, recording final-send return only.

        A complete ASGI send is not proof of browser receipt or validated PDF.
        A separate real terminal owner is still required after commit.
        """
        origin = _native_v2_first_party_origin(scope)
        if (scope["path"] != "/api/export-pdf/v2/render" or type(session) is not str or type(ticket) is not str
                or type(admission) is not dict or not callable(send) or not callable(current)
                or publication_claim is None):
            raise PdfRequestError("The checked native publication is not valid.")
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or record is not owned_record or record.get("publication_claim") is not publication_claim
                    or self._sessions.get(session) != origin or record["session"] != session
                    or record["origin"] != origin or record["state"] != "ready" or record["busy"]
                    or record["cancelled"] or time.monotonic() >= record["deadline"]
                    or record["admission"] is None or record["result"] is None):
                raise PdfRequestError("The checked native publication is unavailable.")
            try:
                matches = _native_same_json(admission, _checked_plain(record["admission"]))
            except (TypeError, ValueError, RecursionError) as exc:
                raise PdfRequestError("The checked native admission differs.") from exc
            if not matches:
                raise PdfRequestError("The checked native admission differs.")
            result, delivery = record["result"], record["delivery"]
            record["state"], record["busy"] = "serializing", True
        committed = False
        try:
            receipt = json.dumps(_checked_plain(result["receipt"]), allow_nan=False,
                                 separators=(",", ":")).encode("utf-8")
            pdf = result["pdf"]
            if (not receipt or len(receipt) > 256 * 1024 * 1024 or type(pdf) is not bytes
                    or not pdf or len(pdf) > 128 * 1024 * 1024):
                raise PdfRequestError("The checked native publication is not valid.")
            result["assert_current"]()
            def begin_publication():
                nonlocal committed
                with self._lock:
                    if (record["cancelled"] or record["state"] != "serializing" or not current()
                            or time.monotonic() >= record["deadline"]):
                        raise PdfRequestError("The checked native operation was cancelled.")
                    record["state"], record["publication"] = "publishing", "unknown"
                    committed = True

            total = 4 + len(receipt) + len(pdf)
            await send({"type": "http.response.start", "status": 200, "headers": [
                (b"content-type", b"application/vnd.proxyforge.native-pdf-v2"),
                (b"content-length", str(total).encode("ascii")), (b"cache-control", b"no-store")]},
                before_send=begin_publication)

            def continue_publication():
                with self._lock:
                    if (record["cancelled"] or not current() or record["state"] != "publishing"
                            or time.monotonic() >= record["deadline"]):
                        raise PdfRequestError("The checked native operation was cancelled.")

            for data in (len(receipt).to_bytes(4, "big"), receipt, pdf):
                for offset in range(0, len(data), 1024 * 1024):
                    result["assert_current"]()
                    await send({"type": "http.response.body", "body": data[offset:offset + 1024 * 1024],
                                "more_body": True}, before_send=continue_publication)
            result["assert_current"]()
            def begin_final_send():
                with self._lock:
                    if (record["cancelled"] or not current() or record["state"] != "publishing"
                            or time.monotonic() >= record["deadline"]):
                        raise PdfRequestError("The checked native operation was cancelled.")
                    record["final_send_started"] = True

            await send({"type": "http.response.body", "body": b"", "more_body": False},
                       before_send=begin_final_send)
            with self._lock:
                # Uvicorn may return without sending after disconnect. Keep
                # publication unknown until a real correlated client ack.
                record["send_returned"], record["busy"] = True, False
                if record["cancelled"] or time.monotonic() >= record["deadline"]:
                    record["cancelled"], record["state"] = True, "publication-failed"
                else:
                    record["state"] = "published"
        except BaseException:
            try:
                delivery.cancel()
            finally:
                with self._lock:
                    record["cancelled"], record["busy"] = True, False
                    record["state"] = "publication-failed" if committed else "cleanup"
            raise

    def retire_publication(self, scope, session, ticket, request):
        """Retire a committed publication after its real send and client ack.

        A client acknowledgment is a first-party assertion, not proof of a
        human click or a saved file. Pending/failed cleanup never says closed.
        """
        origin = _native_v2_first_party_origin(scope)
        if scope["path"] != "/api/export-pdf/v2/retire":
            raise PdfRequestError("The checked native retirement is not valid.")
        return self._retire_publication(origin, session, ticket, request)

    def _retire_publication(self, origin, session, ticket, request, expected_record=None):
        if (type(origin) is not str or type(session) is not str or type(ticket) is not str
                or type(request) is not dict or set(request) != {"disposition", "admission", "pdfSha256"}
                or request["disposition"] not in ("cancelled", "delivered")
                or (request["disposition"] == "cancelled" and request["pdfSha256"] is not None)
                or (request["disposition"] == "delivered" and
                    (type(request["admission"]) is not dict or type(request["pdfSha256"]) is not str))):
            raise PdfRequestError("The checked native retirement is not valid.")
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or (expected_record is not None and record is not expected_record)
                    or self._sessions.get(session) != origin or record["session"] != session
                    or record["origin"] != origin):
                raise PdfRequestError("The checked native reservation is unavailable.")
            if request["admission"] is not None:
                try:
                    matches = (record["admission"] is not None
                               and _native_same_json(request["admission"], _checked_plain(record["admission"])))
                except (TypeError, ValueError, RecursionError) as exc:
                    raise PdfRequestError("The checked native retirement admission differs.") from exc
                if not matches:
                    raise PdfRequestError("The checked native retirement admission differs.")
            if record["state"] == "closed":
                if (request["disposition"] == "delivered"
                        and request["pdfSha256"] != record["terminal"]["pdfSha256"]):
                    raise PdfRequestError("The checked native acknowledgment differs.")
                return 200, record["terminal"]
            precommit = record["state"] in ("idle", "admitting", "admitted", "rendering", "ready",
                                              "serializing", "cleanup")
            if precommit and request["disposition"] != "cancelled":
                raise PdfRequestError("The checked native publication is unavailable.")
            if precommit:
                if record["state"] == "idle":
                    return 200, self._retire_idle(origin, session, ticket, request, record)
                # Win against admission/render/commit before releasing this
                # lock; delivery cancellation and actual close remain outside.
                record["cancelled"] = True
            if not precommit:
                if (record["state"] not in ("publishing", "published", "publication-failed", "terminal-cleanup")
                        or record["admission"] is None or record["delivery"] is None or record["result"] is None):
                    raise PdfRequestError("The checked native publication is unavailable.")
                digest = record["result"]["receipt"]["pdf"]["sha256"]
                if request["disposition"] == "delivered" and request["pdfSha256"] != digest:
                    raise PdfRequestError("The checked native acknowledgment differs.")
                if request["disposition"] == "cancelled":
                    record["cancelled"] = True
                elif record["send_returned"]:
                    record["acknowledged"] = True
                pending = MappingProxyType({"version": 2, "ticket": ticket,
                    "requestSha256": record["identity"]["requestSha256"], "closed": False, "status": "pending"})
                delivery, was_busy = record["delivery"], record["busy"]
                prior_state = record["state"]
                if not was_busy:
                    record["state"], record["busy"] = "terminal-cleanup", True
        if precommit:
            return self._retire_admitted(origin, session, ticket, request, record)
        try:
            if request["disposition"] == "cancelled":
                delivery.cancel()
            if was_busy:
                return 202, pending
            if request["disposition"] == "delivered" and record["acknowledged"]:
                try:
                    record["result"]["assert_current"]()
                except Exception:
                    with self._lock:
                        record["cancelled"] = True
            if not delivery.close():
                return 202, pending
            with self._lock:
                complete = record["acknowledged"] and record["send_returned"]
                delivered = (complete and not record["cancelled"]
                             and time.monotonic() < record["deadline"]
                             and request["disposition"] == "delivered")
                terminal = MappingProxyType({"version": 2, "ticket": ticket,
                    "requestSha256": record["identity"]["requestSha256"], "admission": record["admission"],
                    "closed": True, "disposition": "delivered" if delivered else "discarded",
                    "publication": "complete" if complete else "unknown", "pdfSha256": digest})
                record["state"], record["terminal"] = "closed", terminal
                record["publication"], record["retain_until"] = terminal["publication"], time.monotonic() + self._TERMINAL_SECONDS
                record["owners"], record["delivery"], record["result"] = None, None, None
                return 200, terminal
        finally:
            if not was_busy:
                with self._lock:
                    if record["state"] == "terminal-cleanup":
                        record["state"] = "publication-failed" if record["cancelled"] else prior_state
                    record["busy"] = False

    def recover_retirement(self, origin, ticket, proof, request):
        """Authenticate possession for one exact retained ticket's retirement."""
        if (type(origin) is not str or type(ticket) is not str or not _native_v2_hex(proof)
                or type(request) is not dict
                or set(request) != {"requestSha256", "disposition", "admission", "pdfSha256"}
                or type(request["requestSha256"]) is not str
                or len(request["requestSha256"]) != 64
                or any(ch not in "0123456789abcdef" for ch in request["requestSha256"])):
            raise PdfRequestError("The checked native recovery is unavailable.")
        digest = hashlib.sha256(b"PF_NATIVE_V2_RETIRE_RECOVERY\x00" + bytes.fromhex(proof.decode("ascii"))).hexdigest()
        with self._lock:
            self._prune(time.monotonic())
            record = self._reservations.get(ticket)
            if (record is None or record["origin"] != origin
                    or self._sessions.get(record["session"]) != origin
                    or not secrets.compare_digest(record["recovery_commitment"], digest)
                    or not secrets.compare_digest(record["identity"]["requestSha256"], request["requestSha256"])):
                raise PdfRequestError("The checked native recovery is unavailable.")
            session = record["session"]
        retirement = {"disposition": request["disposition"], "admission": request["admission"],
                      "pdfSha256": request["pdfSha256"]}
        status, result = self._retire_publication(origin, session, ticket, retirement, record)
        return status, result, session, record


class _NativeV2AdmissionWorkers:
    """Retain one server-owned admission worker across request disconnect.

    This private owner has no route or lifespan registration. The eventual
    ingress must keep one instance on one loop and own shutdown separately.
    """

    def __init__(self, reservations):
        if type(reservations) is not _NativeV2IdleReservations:
            raise PdfRequestError("The checked native worker owner is not valid.")
        self._reservations = reservations
        self._operations = NativeServerOperations()
        self._loop = None
        self._tasks = set()
        self._admissions = {}
        self._cleanups = {}

    def _on_loop(self):
        loop = asyncio.get_running_loop()
        if self._loop is None:
            self._loop = loop
        if self._loop is not loop:
            raise PdfRequestError("The checked native worker loop changed.")

    def _track(self, coroutine):
        self._on_loop()
        try:
            task = asyncio.create_task(coroutine)
        except BaseException:
            close = getattr(coroutine, "close", None)
            if callable(close):
                close()
            raise
        self._tasks.add(task)

        def done(completed):
            self._tasks.discard(completed)
            if not completed.cancelled():
                completed.exception()

        task.add_done_callback(done)
        return task

    def _owned_entry(self, scope, session, ticket):
        origin = _native_v2_first_party_origin(scope)
        parsed_session, parsed_ticket = _native_v2_credentials(scope)
        entry = self._admissions.get(ticket)
        if (entry is None or parsed_session != session or parsed_ticket != ticket
                or entry["session"] != session or entry["origin"] != origin):
            raise PdfRequestError("The checked native worker is not available.")
        with self._reservations._lock:
            record = self._reservations._reservations.get(ticket)
            if (record is not entry["record"] or record["claim"] is not entry["claim"]
                    or self._reservations._sessions.get(session) != origin
                    or record["session"] != session or record["origin"] != origin):
                raise PdfRequestError("The checked native worker is not available.")
        return entry

    def _release_closed_entry(self, ticket, entry):
        tasks = (entry["worker"], entry["watcher"], entry["admission_response"], entry["render_worker"],
                 entry["render_watcher"], entry["publication"], *entry["admission_sends"],
                 *entry["publication_sends"])
        if (entry["closed"] and all(task is None or task.done() for task in tasks)
                and self._admissions.get(ticket) is entry):
            with self._reservations._lock:
                record = self._reservations._reservations.get(ticket)
                if (record is not entry["record"] or record["claim"] is not entry["claim"]
                        or record["state"] != "closed"):
                    return
                record["worker_held"] = False
                self._admissions.pop(ticket, None)
                expiry = entry["expiry"]
                if expiry is not None and expiry is not asyncio.current_task() and not expiry.done():
                    expiry.cancel()

    def _schedule_expiry(self, scope, session, ticket, entry):
        """Retire this exact owned ticket at its monotonic deadline."""
        self._on_loop()

        async def expire():
            while True:
                with self._reservations._lock:
                    record = self._reservations._reservations.get(ticket)
                    if record is not entry["record"] or record["claim"] is not entry["claim"]:
                        return
                    delay = record["deadline"] - time.monotonic()
                if delay <= 0:
                    break
                await asyncio.sleep(delay)
            with self._reservations._lock:
                record = self._reservations._reservations.get(ticket)
                if (self._admissions.get(ticket) is not entry or record is not entry["record"]
                        or record["claim"] is not entry["claim"]):
                    return
                if record["state"] == "closed" and record["terminal"] is not None:
                    entry["closed"] = True
                    already_closed = True
                else:
                    already_closed = False
            if already_closed:
                self._release_closed_entry(ticket, entry)
            else:
                self._schedule_abandon(scope, session, ticket, entry)

        entry["expiry"] = self._track(expire())

    def _schedule_abandon(self, scope, session, ticket, entry):
        self._on_loop()
        with self._reservations._lock:
            record = self._reservations._reservations.get(ticket)
            if (self._admissions.get(ticket) is not entry or session != entry["session"] or record is not entry["record"]
                    or record["claim"] is not entry["claim"]):
                return
            closed = record["state"] == "closed" and record["terminal"] is not None
            if closed:
                entry["closed"] = True
            else:
                entry["abandoned"] = True
        for response in (entry["admission_response"], entry["publication"], *entry["admission_sends"],
                         *entry["publication_sends"]):
            if response is not None and not response.done():
                response.cancel()
        if closed:
            self._release_closed_entry(ticket, entry)
            return
        prior = self._cleanups.get(ticket)
        if prior is not None and not prior.done():
            return
        retire_scope = dict(scope)
        retire_scope["headers"] = [tuple(pair) for pair in scope["headers"]]
        retire_scope["client"], retire_scope["server"] = tuple(scope["client"]), tuple(scope["server"])
        retire_scope["path"] = "/api/export-pdf/v2/retire"
        retire_scope["raw_path"] = b"/api/export-pdf/v2/retire"
        request = {"disposition": "cancelled", "admission": None, "pdfSha256": None}

        async def attempt_close():
            for _ in range(3):
                close = self._track(asyncio.to_thread(
                    self._reservations.retire_publication, retire_scope, session, ticket, request))
                try:
                    try:
                        status, _body = await asyncio.wait_for(asyncio.shield(close), timeout=5)
                    except asyncio.TimeoutError:
                        # Keep this exact close and the per-ticket cleanup slot
                        # until the underlying thread really returns.
                        status, _body = await asyncio.shield(close)
                    if status == 200:
                        entry["closed"] = True
                        self._release_closed_entry(ticket, entry)
                        return True
                except Exception:
                    pass
                await asyncio.sleep(0.1)
            return False

        async def abandon():
            # First latch cancellation, even if the constructor is still busy.
            if await attempt_close():
                return
            workers = (entry["worker"], entry["render_worker"])
            for worker in workers:
                if worker is None:
                    continue
                try:
                    await asyncio.wait_for(asyncio.shield(worker), timeout=120)
                except asyncio.TimeoutError:
                    # Keep the cleanup slot until the thread actually ends.
                    try:
                        await asyncio.shield(worker)
                    except asyncio.CancelledError:
                        if not worker.cancelled():
                            raise
                    except Exception:
                        pass
                except asyncio.CancelledError:
                    if not worker.cancelled():
                        raise
                except Exception:
                    pass
            for response in (entry["admission_response"], entry["publication"], *entry["admission_sends"],
                             *entry["publication_sends"]):
                if response is None:
                    continue
                done, _pending = await asyncio.wait((response,), timeout=5)
                if response not in done:
                    # Capture before retrying close so a concurrent send
                    # completion cannot be lost while cleanup is coalesced.
                    pending = tuple(task for task in (entry["admission_response"], entry["publication"],
                                                      *entry["admission_sends"], *entry["publication_sends"])
                                    if task is not None and not task.done())
                    if await attempt_close():
                        return ()
                    return pending
                try:
                    response.result()
                except asyncio.CancelledError:
                    if not response.cancelled():
                        raise
                except Exception:
                    pass
            await attempt_close()
            return ()

        cleanup = self._track(abandon())
        self._cleanups[ticket] = cleanup

        def finished(completed):
            if self._cleanups.get(ticket) is completed:
                self._cleanups.pop(ticket, None)
                if not completed.cancelled() and completed.exception() is None and completed.result():
                    for response in completed.result():
                        response.add_done_callback(
                            lambda _done: self._schedule_abandon(retire_scope, session, ticket, entry))

        cleanup.add_done_callback(finished)

    async def admit_until_disconnect(self, scope, session, ticket, body, receive):
        """Run one real admission and retain it if its request is abandoned."""
        self._on_loop()
        origin = _native_v2_first_party_origin(scope)
        parsed_session, parsed_ticket = _native_v2_credentials(scope)
        if (scope["path"] != "/api/export-pdf/v2/admit" or parsed_session != session
                or parsed_ticket != ticket or not callable(receive) or ticket in self._admissions
                or len(self._admissions) >= self._reservations._MAX_RESERVATIONS):
            raise PdfRequestError("The checked native worker is not available.")
        # Deferred expiry and cleanup must not depend on mutable ASGI fields.
        scope = dict(scope)
        scope["headers"] = [tuple(pair) for pair in scope["headers"]]
        scope["client"], scope["server"] = tuple(scope["client"]), tuple(scope["server"])
        record, claim = self._reservations.claim_admission(scope, session, ticket, body, self._operations)
        try:
            entry = {"session": session, "origin": origin, "record": record, "claim": claim, "scope": scope,
                     "worker": None, "watcher": None, "render_worker": None, "render_watcher": None,
                     "admission_response": None, "publication": None,
                     "admission_sends": set(), "publication_sends": set(),
                     "expiry": None, "closed": False,
                     "abandoned": False, "handed_off": False}
            self._admissions[ticket] = entry
            with self._reservations._lock:
                if (self._reservations._reservations.get(ticket) is not record or record["claim"] is not claim
                        or record["state"] != "admitting"):
                    raise PdfRequestError("The checked native claim is not valid.")
                record["worker_held"] = True
        except BaseException:
            self._admissions.pop(ticket, None)
            self._reservations.cancel_unstarted_claim(ticket, record, claim)
            raise
        try:
            worker = self._track(asyncio.to_thread(
                self._reservations.admit, scope, session, ticket, body, self._operations, record, claim))
            entry["worker"] = worker

            def worker_finished(_done):
                if self._reservations.cancel_unstarted_claim(ticket, record, claim):
                    self._schedule_abandon(scope, session, ticket, entry)
                self._release_closed_entry(ticket, entry)

            worker.add_done_callback(worker_finished)
            self._schedule_expiry(scope, session, ticket, entry)
            watcher = self._track(receive())
            entry["watcher"] = watcher
            watcher.add_done_callback(lambda _done: self._release_closed_entry(ticket, entry))
            done, _pending = await asyncio.wait((worker, watcher), timeout=120,
                                                return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                # Any event after the completed request body abandons this
                # attempt; a disconnect must not orphan its native worker.
                watcher.result()
                raise PdfRequestError("The checked native request was disconnected.")
            if worker not in done:
                raise PdfRequestError("The checked native admission timed out.")
            watcher.cancel()
            finished, _pending = await asyncio.wait((watcher,), timeout=1)
            if watcher not in finished or not watcher.cancelled():
                if watcher in finished:
                    watcher.result()
                raise PdfRequestError("The checked native request was disconnected.")
            admission = worker.result()
            with self._reservations._lock:
                if (self._reservations._reservations.get(ticket) is not record or record["claim"] is not claim
                        or self._admissions.get(ticket) is not entry or entry["abandoned"]
                        or not record["worker_held"]
                        or record["state"] != "admitted" or record["busy"] or record["cancelled"]
                        or record["admission"] is not admission or time.monotonic() >= record["deadline"]):
                    raise PdfRequestError("The checked native admission is no longer current.")
                entry["handed_off"] = True
            return admission
        except BaseException:
            if entry["worker"] is None:
                self._reservations.cancel_unstarted_claim(ticket, record, claim)
            self._schedule_abandon(scope, session, ticket, entry)
            raise
        finally:
            watcher = entry["watcher"]
            if watcher is not None and not watcher.done():
                watcher.cancel()

    def abandon_admission(self, scope, session, ticket):
        """Cancel a retained admission after response failure or owner expiry."""
        self._on_loop()
        entry = self._owned_entry(scope, session, ticket)
        self._schedule_abandon(scope, session, ticket, entry)

    def release_admission_task(self, scope, session, ticket):
        """Release only a finished task reference, not its native operation."""
        self._on_loop()
        entry = self._owned_entry(scope, session, ticket)
        worker, watcher = entry["worker"], entry["watcher"]
        if (entry["abandoned"] or not entry["handed_off"] or worker is None or not worker.done()
                or worker.cancelled() or worker.exception() is not None
                or (watcher is not None and not watcher.done()) or ticket in self._cleanups):
            raise PdfRequestError("The checked native worker is not available.")
        with self._reservations._lock:
            if (self._reservations._reservations.get(ticket) is not entry["record"]
                    or entry["record"]["claim"] is not entry["claim"] or entry["abandoned"]
                    or not entry["handed_off"] or not entry["record"]["worker_held"]):
                raise PdfRequestError("The checked native worker is not available.")
            # Keep the record pin and expiry owner after the response task is
            # released; only actual terminal reconciliation can retire them.
            entry["worker"] = None

    async def render_and_publish(self, scope, session, ticket, admission, receive, send):
        """Retain one render and publication while watching the same request."""
        self._on_loop()
        entry = self._owned_entry(scope, session, ticket)
        if (scope["path"] != "/api/export-pdf/v2/render" or not callable(receive) or not callable(send)
                or not entry["handed_off"] or entry["abandoned"]
                or entry["render_worker"] is not None or ticket in self._cleanups):
            raise PdfRequestError("The checked native render worker is not available.")
        scope = dict(scope)
        scope["headers"] = [tuple(pair) for pair in scope["headers"]]
        scope["client"], scope["server"] = tuple(scope["client"]), tuple(scope["server"])
        # A duplicate or invalid caller must never cancel an existing worker.
        record, claim = self._reservations.claim_render(scope, session, ticket, admission)
        try:
            worker = self._track(asyncio.to_thread(self._reservations.stage_render, ticket, record, claim))
            entry["render_worker"] = worker

            def worker_finished(done):
                unstarted = self._reservations.cancel_unstarted_render(ticket, record, claim)
                if unstarted or done.cancelled() or done.exception() is not None or entry["abandoned"]:
                    self._schedule_abandon(scope, session, ticket, entry)
                self._release_closed_entry(ticket, entry)

            worker.add_done_callback(worker_finished)
            watcher = self._track(receive())
            entry["render_watcher"] = watcher
            watcher.add_done_callback(lambda _done: self._release_closed_entry(ticket, entry))
            done, _pending = await asyncio.wait((worker, watcher), timeout=120,
                                                return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                watcher.result()
                raise PdfRequestError("The checked native request was disconnected.")
            if worker not in done:
                raise PdfRequestError("The checked native render timed out.")
            worker.result()
            with self._reservations._lock:
                if (self._admissions.get(ticket) is not entry
                        or self._reservations._reservations.get(ticket) is not record
                        or record["claim"] is not entry["claim"] or record.get("render_claim") is not claim
                        or entry["abandoned"] or not record["worker_held"] or record["state"] != "ready"
                        or record["busy"] or record["cancelled"] or record["result"] is None
                        or time.monotonic() >= record["deadline"] or watcher.done()):
                    raise PdfRequestError("The checked native render is no longer current.")
                publication_claim = object()
                record["publication_claim"] = publication_claim

            def publication_current():
                return (self._admissions.get(ticket) is entry and not entry["abandoned"]
                        and self._reservations._reservations.get(ticket) is record
                        and record.get("publication_claim") is publication_claim and not watcher.done())

            publication = self._track(self._reservations.publish(
                scope, session, ticket, admission, send, record, publication_claim, publication_current))
            entry["publication"] = publication

            def publication_finished(done):
                if done.cancelled() or done.exception() is not None or entry["abandoned"]:
                    self._schedule_abandon(scope, session, ticket, entry)
                self._release_closed_entry(ticket, entry)

            publication.add_done_callback(publication_finished)
            done, _pending = await asyncio.wait((publication, watcher), timeout=120,
                                                return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                watcher.result()
                with self._reservations._lock:
                    final_started = record.get("final_send_started", False)
                if not final_started:
                    raise PdfRequestError("The checked native request was disconnected.")
                # Uvicorn can report disconnect after normal response
                # completion. Await the actual send; receipt remains unknown.
                if publication not in done:
                    done, _pending = await asyncio.wait((publication,), timeout=120)
            if publication not in done:
                raise PdfRequestError("The checked native publication timed out.")
            publication.result()
            if not watcher.done():
                watcher.cancel()
                finished, _pending = await asyncio.wait((watcher,), timeout=1)
                if watcher not in finished:
                    raise PdfRequestError("The checked native request was disconnected.")
                if not watcher.cancelled():
                    watcher.result()
                    with self._reservations._lock:
                        if not record.get("final_send_started", False):
                            raise PdfRequestError("The checked native request was disconnected.")
            # A correlated retire may already have closed the record while
            # watcher cancellation yielded. Its real terminal governs; a
            # returned send alone is never a delivery acknowledgment.
        except BaseException:
            if entry["render_worker"] is None:
                self._reservations.cancel_unstarted_render(ticket, record, claim)
            self._schedule_abandon(scope, session, ticket, entry)
            raise
        finally:
            watcher = entry["render_watcher"]
            if watcher is not None and not watcher.done():
                watcher.cancel()

    def reconcile_terminal(self, scope, session, ticket):
        """Release a retained task only after the exact record really closed."""
        self._on_loop()
        entry = self._owned_entry(scope, session, ticket)
        with self._reservations._lock:
            if entry["record"]["state"] != "closed" or entry["record"]["terminal"] is None:
                raise PdfRequestError("The checked native terminal is unavailable.")
            entry["closed"] = True
        self._release_closed_entry(ticket, entry)

    def reconcile_recovered_terminal(self, origin, session, ticket, record):
        """Release only an exact recovery-authenticated real terminal owner."""
        self._on_loop()
        entry = self._admissions.get(ticket)
        with self._reservations._lock:
            if (self._reservations._reservations.get(ticket) is not record
                    or self._reservations._sessions.get(session) != origin
                    or record["session"] != session or record["origin"] != origin
                    or record["state"] != "closed" or record["terminal"] is None):
                raise PdfRequestError("The checked native terminal is unavailable.")
            if entry is None:
                if record["worker_held"]:
                    raise PdfRequestError("The checked native terminal is unavailable.")
                return
            if (entry["record"] is not record or entry["claim"] is not record["claim"]
                    or entry["session"] != session or entry["origin"] != origin):
                raise PdfRequestError("The checked native terminal is unavailable.")
            entry["closed"] = True
        self._release_closed_entry(ticket, entry)


class _NativeV2PrivateIngress:
    """ASGI ingress retained by a single same-loop process owner."""

    _MAX_REQUESTS = 16
    _MAX_ADMISSION_BODIES = 1
    _BODY_SECONDS = 30
    _SEND_SECONDS = 15

    def __init__(self):
        self._reservations = _NativeV2IdleReservations()
        self._workers = _NativeV2AdmissionWorkers(self._reservations)
        self._requests = {}
        self._closing = False

    def _release_request(self, token, entry):
        if (self._requests.get(token) is entry and entry["finished"]
                and all(task.done() for task in entry["io"])):
            self._requests.pop(token, None)

    def authority_current(self):
        """Check the reviewed metadata pair without following path links."""
        if self._closing:
            return False
        for app_root, relative, limit, digest in (
                (False, "runtime-resources.json", 16 * 1024 * 1024, NATIVE_OPTIONAL_DECLARATION_SHA256),
                (True, "js/runtime_history_expectation.js", 2 * 1024 * 1024, NATIVE_OPTIONAL_EXPECTATION_SHA256)):
            fd = -1
            valid = False
            try:
                fd = assets._native_asset_root("front", app_root=app_root)
                data = assets._read_native_regular(fd, relative, "front", max_bytes=limit)
                valid = hashlib.sha256(data).hexdigest() == digest
            except Exception:
                valid = False
            finally:
                if fd >= 0:
                    try:
                        os.close(fd)
                    except Exception:
                        valid = False
            if not valid:
                return False
        return not self._closing

    async def shutdown(self, timeout=30):
        """Stop intake and await actual owned closure, or report incomplete."""
        self._workers._on_loop()
        if type(timeout) not in (int, float) or not 0 <= timeout <= 120 or not math.isfinite(timeout):
            raise PdfRequestError("The checked native shutdown is not valid.")
        self._closing = True
        current = asyncio.current_task()
        for lease in list(self._requests.values()):
            parent = lease["parent"]
            if not lease["finished"] and parent is not None and parent is not current and not parent.done():
                parent.cancel()
        self._reservations.close_idle_for_shutdown()
        for ticket, entry in list(self._workers._admissions.items()):
            with self._reservations._lock:
                record = self._reservations._reservations.get(ticket)
                if (record is entry["record"] and record["claim"] is entry["claim"]
                        and record["state"] == "closed" and record["terminal"] is not None):
                    entry["closed"] = True
            if entry["closed"]:
                self._workers._release_closed_entry(ticket, entry)
            else:
                self._workers._schedule_abandon(entry["scope"], entry["session"], ticket, entry)
        deadline = time.monotonic() + timeout
        while True:
            await asyncio.sleep(0)
            with self._reservations._lock:
                records_closed = all(record["state"] == "closed" and record["terminal"] is not None
                                     and not record["worker_held"]
                                     for record in self._reservations._reservations.values())
            tasks = {task for task in self._workers._tasks if task is not current and not task.done()}
            parents = {lease["parent"] for lease in self._requests.values()
                       if not lease["finished"] and lease["parent"] is not None and lease["parent"] is not current
                       and not lease["parent"].done()}
            if (records_closed and not self._requests and not self._workers._admissions
                    and not self._workers._cleanups and not tasks):
                return True
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not (tasks or parents):
                return False
            await asyncio.wait(tasks | parents, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)

    async def __call__(self, scope, receive, send):
        self._workers._on_loop()
        path = scope.get("path") if type(scope) is dict else None
        if (self._closing or len(self._requests) >= self._MAX_REQUESTS
                or (path == "/api/export-pdf/v2/admit"
                    and sum(entry["admission"] for entry in self._requests.values()) >= self._MAX_ADMISSION_BODIES)):
            # The enclosing ASGI server must bound and reject excess peers.
            raise PdfRequestError("The checked native request capacity is unavailable.")
        token = object()
        lease = {"admission": path == "/api/export-pdf/v2/admit", "origin": None, "io": set(), "finished": False,
                 "parent": asyncio.current_task()}
        self._requests[token] = lease
        started = False
        ticket_owner, send_group = None, None

        def track_owned(coroutine, owner=None, group=None):
            task = self._workers._track(coroutine)
            lease["io"].add(task)
            if owner is not None:
                owner[group].add(task)

            def io_finished(completed):
                lease["io"].discard(completed)
                if owner is not None:
                    owner[group].discard(completed)
                    self._workers._release_closed_entry(ticket, owner)
                self._release_request(token, lease)

            task.add_done_callback(io_finished)
            return task

        async def bounded_io(coroutine, seconds, owner=None, group=None):
            task = track_owned(coroutine, owner, group)
            try:
                done, _pending = await asyncio.wait((task,), timeout=seconds)
                if task not in done:
                    raise PdfRequestError("The checked native request timed out.")
                return task.result()
            finally:
                if not task.done():
                    task.cancel()

        async def response_send(message, before_send=None):
            async def invoke_send():
                nonlocal started
                if before_send is not None:
                    before_send()
                if message.get("type") == "http.response.start":
                    if started:
                        raise PdfRequestError("The checked native response is unavailable.")
                    started = True
                await send(message)

            await bounded_io(invoke_send(), self._SEND_SECONDS, ticket_owner, send_group)

        async def send_json(status, value, cookie=None, before_body=None):
            payload = json.dumps(_checked_plain(value), allow_nan=False,
                                 separators=(",", ":")).encode("utf-8")
            headers = [(b"content-type", b"application/json; charset=utf-8"),
                       (b"content-length", str(len(payload)).encode("ascii")),
                       (b"cache-control", b"no-store")]
            if cookie is not None:
                cookie_name = b"pf_native_v2_" + str(scope["server"][1]).encode("ascii")
                headers.append((b"set-cookie", cookie_name + b"=" + cookie.encode("ascii")
                                + b"; Path=/api/export-pdf/v2; Max-Age=900; HttpOnly; SameSite=Strict"))
            await response_send({"type": "http.response.start", "status": status, "headers": headers})
            await response_send({"type": "http.response.body", "body": payload, "more_body": False},
                                before_send=before_body)

        try:
            origin = _native_v2_first_party_origin(scope)
            lease["origin"] = origin
            proof = None
            if scope["path"] == "/api/export-pdf/v2/recover-retire":
                origin, ticket, proof = _native_v2_recovery_credentials(scope)
                session = None
            else:
                session, ticket = _native_v2_credentials(scope)
            scope = dict(scope)
            scope["headers"] = [tuple(pair) for pair in scope["headers"]]
            scope["client"], scope["server"] = tuple(scope["client"]), tuple(scope["server"])
            path = scope["path"]
            if path == "/api/export-pdf/v2/admit":
                with self._reservations._lock:
                    if any(record["state"] not in ("idle", "closed") or record["worker_held"]
                           for record in self._reservations._reservations.values()):
                        raise PdfRequestError("The checked native operation capacity is unavailable.")
            limit = 256 * 1024 * 1024 if path == "/api/export-pdf/v2/admit" else 65536
            body = await bounded_io(_native_v2_receive_body(scope, receive, limit), self._BODY_SECONDS)
            if self._closing:
                raise PdfRequestError("The checked native owner is shutting down.")
            if path in ("/api/export-pdf/v2/reserve", "/api/export-pdf/v2/admit", "/api/export-pdf/v2/render"):
                authority = track_owned(asyncio.to_thread(self.authority_current))
                done, _pending = await asyncio.wait((authority,), timeout=self._BODY_SECONDS)
                if authority not in done or authority.result() is not True or self._closing:
                    raise PdfRequestError("The checked native authority is unavailable.")
            if path == "/api/export-pdf/v2/reserve":
                if session is not None:
                    with self._reservations._lock:
                        self._reservations._prune(time.monotonic())
                        if session not in self._reservations._sessions:
                            session = None
                if (session is None and any(other is not lease and other["origin"] == origin
                                            for other in self._requests.values())):
                    raise PdfRequestError("The checked native session is not available.")
                reservation, session = self._reservations.reserve(scope, body, session)
                await send_json(200, reservation, session)
                return
            if path == "/api/export-pdf/v2/admit":
                admission = await self._workers.admit_until_disconnect(scope, session, ticket, body, receive)
                entry = self._workers._owned_entry(scope, session, ticket)
                ticket_owner, send_group = entry, "admission_sends"
                watcher = None
                body_started = False
                try:
                    watcher = self._workers._track(receive())
                    entry["watcher"] = watcher
                    watcher.add_done_callback(lambda _done: self._workers._release_closed_entry(ticket, entry))

                    def before_body():
                        nonlocal body_started
                        with self._reservations._lock:
                            record = entry["record"]
                            if (self._workers._admissions.get(ticket) is not entry
                                    or self._reservations._reservations.get(ticket) is not record
                                    or record["claim"] is not entry["claim"] or entry["abandoned"]
                                    or not entry["handed_off"] or not record["worker_held"]
                                    or record["state"] != "admitted" or record["cancelled"] or watcher.done()
                                    or record["admission"] is not admission or time.monotonic() >= record["deadline"]):
                                raise PdfRequestError("The checked native admission is no longer current.")
                            body_started = True

                    response = self._workers._track(send_json(200, admission, before_body=before_body))
                    entry["admission_response"] = response
                    response.add_done_callback(lambda _done: self._workers._release_closed_entry(ticket, entry))
                    done, _pending = await asyncio.wait((response, watcher), timeout=120,
                                                        return_when=asyncio.FIRST_COMPLETED)
                    if watcher in done:
                        watcher.result()
                        if not body_started:
                            raise PdfRequestError("The checked native request was disconnected.")
                        if response not in done:
                            done, _pending = await asyncio.wait((response,), timeout=120)
                    if response not in done:
                        raise PdfRequestError("The checked native admission response timed out.")
                    response.result()
                    if not watcher.done():
                        watcher.cancel()
                        finished, _pending = await asyncio.wait((watcher,), timeout=1)
                        if watcher not in finished:
                            raise PdfRequestError("The checked native request was disconnected.")
                        if not watcher.cancelled():
                            watcher.result()
                    with self._reservations._lock:
                        still_owned = self._workers._admissions.get(ticket) is entry
                        closed = entry["record"]["state"] == "closed" and entry["record"]["terminal"] is not None
                    if still_owned and not closed:
                        self._workers.release_admission_task(scope, session, ticket)
                        if entry["admission_response"] is response:
                            entry["admission_response"] = None
                    elif still_owned:
                        self._workers._release_closed_entry(ticket, entry)
                except BaseException:
                    if self._workers._admissions.get(ticket) is entry:
                        self._workers._schedule_abandon(scope, session, ticket, entry)
                    raise
                finally:
                    if watcher is not None and not watcher.done():
                        watcher.cancel()
                return
            request = _native_wire_json(body)
            if path == "/api/export-pdf/v2/recover-retire":
                async def recover():
                    status, result, owned_session, record = await asyncio.to_thread(
                        self._reservations.recover_retirement, origin, ticket, proof, request)
                    if status == 200:
                        self._workers.reconcile_recovered_terminal(origin, owned_session, ticket, record)
                    return status, result

                task = track_owned(recover())
                status, result = await asyncio.shield(task)
                await send_json(status, result)
                return
            if path == "/api/export-pdf/v2/render":
                ticket_owner, send_group = self._workers._owned_entry(scope, session, ticket), "publication_sends"
                await self._workers.render_and_publish(scope, session, ticket, request, receive, response_send)
                return
            if path == "/api/export-pdf/v2/retire":
                async def retire():
                    status, result = await asyncio.to_thread(
                        self._reservations.retire_publication, scope, session, ticket, request)
                    if status == 200 and ticket in self._workers._admissions:
                        self._workers.reconcile_terminal(scope, session, ticket)
                    return status, result

                # A lost HTTP response does not cancel the real close owner.
                task = track_owned(retire())
                status, result = await asyncio.shield(task)
                await send_json(status, result)
                return
            raise PdfRequestError("The checked native request is not valid.")
        except Exception:
            if not started:
                # A rejected request must not attach its error send to an
                # already valid ticket. Existing owned children stay tracked.
                ticket_owner, send_group = None, None
                await send_json(400, MappingProxyType({"error": "The checked native request is unavailable."}))
            else:
                raise
        finally:
            lease["parent"] = None
            lease["finished"] = True
            self._release_request(token, lease)


class _NativeV2Delivery:
    """Private server handoff; it is not an HTTP response or client credential."""

    def __init__(self, operation, fronts, materials, options, back_owner):
        self._operation = operation
        self._fronts, self._materials, self._options = fronts, materials, options
        self._back_owner = back_owner
        self._lock = threading.RLock()
        self._state = "new"
        self._wire = None
        self._issued_admission = None
        self._bytes_exposed = False
        self._work_owner = None
        self._retiring = False
        self._cancelled_ack = None

    def bind_wire(self, request_body, wire_current):
        """Bind a trusted accepted-click authority before any preparation."""
        with self._lock:
            if self._state != "new" or self._wire is not None or self._work_owner is not None:
                raise PdfRequestError("The checked native wire binding is not available.")
            self._state = "binding"
            self._work_owner = threading.get_ident()
        try:
            admission, requirements, materials = _native_v2_admission(self, request_body, wire_current)
            digest, job = admission["requestSha256"], self._operation._job
            bound_operation = self._operation._bound_operation
            self._operation.bind_wire_guard(lambda: wire_current(digest, job, bound_operation))
            self._operation._attempt.assert_current()
            with self._lock:
                if self._state != "binding":
                    raise PdfRequestError("The checked native operation was cancelled.")
                self._wire = (admission, requirements, materials, wire_current)
                self._issued_admission = admission
                self._state = "new"
            return admission
        except BaseException as error:
            self.cancel()
            try:
                if not self.close():
                    error.retry_cleanup = self.close
            except BaseException as cleanup:
                error.retry_cleanup = self.close
                raise error from cleanup
            raise
        finally:
            with self._lock:
                self._work_owner = None

    def prepare(self):
        """Prepare while cancellation remains available through this handle."""
        with self._lock:
            if self._state != "new" or self._work_owner is not None:
                raise PdfRequestError("The checked native preparation is not available.")
            self._state = "preparing"
            self._work_owner = threading.get_ident()
        try:
            for front, material in zip(self._fronts, self._materials):
                if (type(material) is not MappingProxyType
                        or set(material) != {"front", "assetMode", "selected", "art", "originals"}
                        or material["front"] is not front):
                    raise PdfRequestError("The checked native materials changed.")
                self._operation.prepare_front(front, asset_mode=material["assetMode"],
                    selected=material["selected"], art=material["art"], originals=material["originals"])
            for front in self._fronts:
                self._operation.encode_front(front)
            self._operation.encode_pdf(self._options, self._back_owner)
            with self._lock:
                if self._state != "preparing":
                    raise PdfRequestError("The checked native operation was cancelled.")
                self._state = "ready"
        except BaseException as error:
            self.cancel()
            try:
                if not self.close():
                    error.retry_cleanup = self.close
            except BaseException as cleanup:
                error.retry_cleanup = self.close
                raise error from cleanup
            raise
        finally:
            with self._lock:
                self._work_owner = None

    def _claim(self, *, expose):
        with self._lock:
            if self._state != "ready" or self._work_owner != threading.get_ident():
                raise PdfRequestError("The checked native delivery is not ready.")
            self._state = "claiming"
        try:
            result = self._operation.claim_delivery()
            with self._lock:
                if self._state != "claiming":
                    raise PdfRequestError("The checked native operation was cancelled.")
                self._state = "claimed"
                if expose:
                    self._bytes_exposed = True
            return result
        except BaseException as error:
            self.cancel()
            try:
                if not self.close():
                    error.retry_cleanup = self.close
            except BaseException as cleanup:
                error.retry_cleanup = self.close
                raise error from cleanup
            raise

    def claim(self):
        with self._lock:
            if self._state != "ready" or self._work_owner is not None:
                raise PdfRequestError("The checked native delivery is not ready.")
            self._work_owner = threading.get_ident()
        try:
            return self._claim(expose=True)
        finally:
            with self._lock:
                self._work_owner = None

    def claim_wire(self):
        """Return server-verified receipt and bytes to a trusted transport only."""
        with self._lock:
            binding = self._wire
            if binding is None or self._state != "ready" or self._work_owner is not None:
                raise PdfRequestError("The checked native wire binding is unavailable.")
            self._work_owner = threading.get_ident()
        try:
            result = self._claim(expose=False)
            mapped = _native_v2_receipt(result, *binding, self.cancel)
            with self._lock:
                if self._state != "claimed" or self._wire is not binding:
                    raise PdfRequestError("The checked native operation was cancelled.")
                self._bytes_exposed = True
            return mapped
        except BaseException as error:
            self.cancel()
            try:
                if not self.close():
                    error.retry_cleanup = self.close
            except BaseException as cleanup:
                error.retry_cleanup = self.close
                raise error from cleanup
            raise
        finally:
            with self._lock:
                self._work_owner = None

    def cancel(self):
        with self._lock:
            if self._state != "closed":
                self._state = "cancelled"
        self._operation.cancel()

    def close(self):
        self.cancel()
        with self._lock:
            if self._work_owner is not None:
                return False
        closed = self._operation.close()
        if closed:
            with self._lock:
                self._state = "closed"
                self._fronts, self._materials, self._options = (), (), None
                self._back_owner = None
                self._wire = None
        return closed

    def retire(self, disposition):
        """Acknowledge cancellation only after server-owned cleanup completes.

        Once bytes have left the internal owner, only a real trusted transport
        can establish whether they were published. No such transport is
        registered here, so neither disposition is invented for that case.
        None means an active worker or cleanup still needs a later retry.
        """
        if disposition != "cancelled":
            raise PdfRequestError("The checked native publication authority is unavailable.")
        with self._lock:
            if self._cancelled_ack is not None:
                return self._cancelled_ack
            if self._issued_admission is None or self._bytes_exposed:
                raise PdfRequestError("The checked native terminal state is unavailable.")
            if self._retiring:
                return None
            self._retiring = True
            self._state = "cancelled"
            admission = self._issued_admission
        try:
            self._operation.cancel()
            with self._lock:
                if self._work_owner is not None:
                    return None
            if not self.close():
                return None
            ack = MappingProxyType({**admission, "closed": True, "disposition": "cancelled"})
            with self._lock:
                self._cancelled_ack = ack
            return ack
        finally:
            with self._lock:
                self._retiring = False


def _begin_native_v2(operations, *, version, job, fronts, runs, materials, options, back_owner,
                     accepted_current, material_current, output_current):
    """Begin a v2 handoff for the server-owned authenticated admission.

    The caller retains the actual reservation and cancellation authority.
    A client's submitted click remains an assertion rather than independent
    server proof; the transport serializes publication with cancellation.
    """
    if (type(operations) is not NativeServerOperations or type(version) is not int or version != 2
            or type(fronts) is not tuple or not fronts or type(runs) is not tuple or not runs
            or type(materials) is not tuple or len(materials) != len(fronts)
            or type(options) is not MappingProxyType
            or not all(callable(callback) for callback in (accepted_current, material_current, output_current))):
        raise PdfRequestError("The checked native admission is not valid.")
    direct_options = _checked_plain(options)
    direct_keys = {"format", "scale", "gap", "safetyMargin", "registrationMarks", "cropMarks",
                   "bleed", "cutBorder", "backMode"}
    if direct_options.get("backMode") == "custom":
        direct_keys.add("backAttachmentId")
    if (set(direct_options) != direct_keys
            or type(direct_options["format"]) is not str or direct_options["format"] not in PAPER_SIZES_MM
            or type(direct_options["scale"]) not in (int, float)
            or not 70 <= direct_options["scale"] <= 130 or direct_options["scale"] % 1 != 0
            or type(direct_options["gap"]) not in (int, float)
            or not 0 <= direct_options["gap"] <= 10 or (direct_options["gap"] * 2) % 1 != 0
            or any(type(direct_options[key]) is not bool for key in
                   ("safetyMargin", "registrationMarks", "cropMarks", "bleed"))
            or type(direct_options["cutBorder"]) not in (int, float)
            or direct_options["cutBorder"] not in (0, 0.5, 1)
            or (direct_options["registrationMarks"] and direct_options["cropMarks"])
            or direct_options["backMode"] not in ("none", "custom")):
        raise PdfRequestError("The checked native back owner is unavailable.")
    if direct_options["backMode"] == "none":
        if back_owner is not None:
            raise PdfRequestError("The checked native back owner is unavailable.")
    else:
        ident = direct_options["backAttachmentId"]
        if (type(ident) is not str or len(ident) != 71 or not ident.startswith("sha256:")
                or any(ch not in "0123456789abcdef" for ch in ident[7:])
                or type(back_owner) is not tuple or len(back_owner) != 2
                or type(back_owner[0]) is not MappingProxyType or type(back_owner[1]) is not bytes
                or set(back_owner[0]) != {"id", "mime", "byteLength", "widthPx", "heightPx"}
                or back_owner[0]["id"] != ident or back_owner[0]["mime"] not in IMAGE_MIMES
                or any(type(back_owner[0][key]) is not int or back_owner[0][key] <= 0
                       for key in ("byteLength", "widthPx", "heightPx"))
                or back_owner[0]["byteLength"] != len(back_owner[1])
                or len(back_owner[1]) > MAX_SOURCE_BYTES
                or back_owner[0]["widthPx"] * back_owner[0]["heightPx"] > MAX_SOURCE_PIXELS
                or "sha256:" + hashlib.sha256(back_owner[1]).hexdigest() != ident):
            raise PdfRequestError("The checked native back owner is unavailable.")
    for front, material in zip(fronts, materials):
        if (type(material) is not MappingProxyType
                or set(material) != {"front", "assetMode", "selected", "art", "originals"}
                or material["front"] is not front):
            raise PdfRequestError("The checked native materials are not valid.")
    operation = operations.begin(job, fronts, runs, accepted_current=accepted_current,
                                 material_current=material_current, output_current=output_current)
    return _NativeV2Delivery(operation, fronts, materials, options, back_owner)


def _native_wire_json(data):
    if type(data) is not bytes or not data or len(data) > 256 * 1024 * 1024:
        raise PdfRequestError("The checked native request is not valid.")

    def reject_constant(_value):
        raise ValueError("non-finite JSON value")

    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("non-finite JSON value")
        return number

    try:
        value = json.loads(data.decode("utf-8", errors="strict"), object_pairs_hook=_unique_json_object,
                           parse_constant=reject_constant, parse_float=finite_float)
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise PdfRequestError("The checked native request is not valid.") from exc
    if type(value) is not dict:
        raise PdfRequestError("The checked native request is not valid.")
    return value


def _native_wire_front(front):
    """Remove only the registered descriptor paths omitted by the client."""
    value = _checked_plain(front)
    attribute = value["drawPlan"]["attribute"]
    if attribute is not None:
        name = str(value["model"].get("attribute") or "").upper()
        attribute["label"] = "" if name in EXTRA_ATTRIBUTE_KEYS else (value["model"].get("attributeLabel") or name)
    title = value["titlePlan"]
    if title is not None and title["recipeProvider"] is not None:
        title["recipeProvider"].pop("path", None)
    ordinary = value["ordinary"]
    for identity in ordinary["plan"]["faces"]:
        identity.pop("path", None)
    for role in ordinary["plan"]["roles"]:
        for identity in role["faces"]:
            identity.pop("path", None)
    for source in ordinary["sourceEntries"]:
        source["identity"].pop("path", None)
    return value


def _native_wire_runs(runs):
    return [{key: _checked_plain(run[key]) for key in ("tileId", "editGroupId", "section", "index", "copyIds")}
            for run in runs]


def _native_same_json(left, right):
    return json.dumps(left, sort_keys=True, allow_nan=False, separators=(",", ":")) == json.dumps(
        right, sort_keys=True, allow_nan=False, separators=(",", ":"))


def _native_wire_projection(wire, job, fronts, runs, materials, options, back_owner):
    """Check the path-free body against the server's already accepted owners."""
    keys = {"version", "jobId", "attempt", "policy", "snapshotId", "approved", "options", "runs",
            "requirements", "materials", "fronts", "originals"}
    if (set(wire) != keys or type(wire["version"]) is not int or wire["version"] != 2
            or wire["jobId"] != job.job_id or type(wire["attempt"]) is not int or wire["attempt"] != job.attempt
            or wire["policy"] != "requested" or wire["approved"] != []
            or type(wire["snapshotId"]) is not str or not wire["snapshotId"] or len(wire["snapshotId"]) > 256
            or not _native_same_json(wire["options"], _checked_plain(options))
            or not _native_same_json(wire["runs"], _native_wire_runs(runs))
            or type(wire["fronts"]) is not list or len(wire["fronts"]) != len(fronts)
            or type(wire["requirements"]) is not list or type(wire["materials"]) is not list
            or type(wire["originals"]) is not list or len(wire["originals"]) > 4096):
        raise PdfRequestError("The checked native request does not match its owner.")
    if not wire["requirements"] or len(wire["requirements"]) != len(wire["materials"]):
        raise PdfRequestError("The checked native source plan is not valid.")
    requested_options = _checked_plain(options)
    option_keys = {"format", "scale", "gap", "safetyMargin", "registrationMarks", "cropMarks",
                   "bleed", "cutBorder", "backMode"}
    if requested_options.get("backMode") == "custom":
        option_keys.add("backAttachmentId")
    if (set(requested_options) != option_keys
            or type(requested_options["format"]) is not str
            or requested_options["format"] not in PAPER_SIZES_MM
            or type(requested_options["scale"]) not in (int, float)
            or not 70 <= requested_options["scale"] <= 130 or requested_options["scale"] % 1 != 0
            or type(requested_options["gap"]) not in (int, float)
            or not 0 <= requested_options["gap"] <= 10 or (requested_options["gap"] * 2) % 1 != 0
            or any(type(requested_options[key]) is not bool for key in
                   ("safetyMargin", "registrationMarks", "cropMarks", "bleed"))
            or type(requested_options["cutBorder"]) not in (int, float)
            or requested_options["cutBorder"] not in (0, 0.5, 1)
            or (requested_options["registrationMarks"] and requested_options["cropMarks"])
            or requested_options["backMode"] not in ("none", "custom")):
        raise PdfRequestError("The checked native print options are not valid.")
    seen_sources = set()
    for requirement, selected in zip(wire["requirements"], wire["materials"]):
        if (type(requirement) is not dict or set(requirement) != {"assetId", "copyIds", "variants", "role"}
                or type(selected) is not dict
                or set(selected) != {"kind", "assetId", "variant", "version", "sha256", "copyIds"}
                or type(requirement["assetId"]) is not str or not requirement["assetId"]
                or requirement["assetId"] in seen_sources or selected["assetId"] != requirement["assetId"]
                or requirement["variants"] not in ("paired", "shared")
                or type(requirement["role"]) is not str or not requirement["role"]
                or selected["kind"] not in ("frame", "render", "font")
                or selected["variant"] not in (("standard", "lossless") if requirement["variants"] == "paired" else ("shared",))
                or type(selected["version"]) is not str or not selected["version"]
                or type(selected["sha256"]) is not str or len(selected["sha256"]) != 64
                or any(ch not in "0123456789abcdef" for ch in selected["sha256"])
                or type(requirement["copyIds"]) is not list or not requirement["copyIds"]
                or any(type(copy_id) is not str or not copy_id for copy_id in requirement["copyIds"])
                or len(set(requirement["copyIds"])) != len(requirement["copyIds"])
                or selected["copyIds"] != requirement["copyIds"]):
            raise PdfRequestError("The checked native source plan is not valid.")
        seen_sources.add(requirement["assetId"])
    originals = {}
    for front, material, row in zip(fronts, materials, wire["fronts"]):
        if (type(row) is not dict or set(row) != {"front", "fit", "assetMode", "selected", "art", "originalIds"}
                or not _native_same_json(row["front"], _native_wire_front(front))
                or row["assetMode"] != material["assetMode"]
                or not _native_same_json(row["selected"], _checked_plain(material["selected"]))
                or not _native_same_json(row["art"], _checked_plain(material["art"]))):
            raise PdfRequestError("The checked native front does not match its owner.")
        art = _checked_plain(material["art"])
        ids = []
        for part in ("base", "foreground", "background"):
            ref = art[part]
            if ref is not None and ref["attachmentId"] not in ids:
                ids.append(ref["attachmentId"])
        if row["originalIds"] != ids or set(material["originals"]) != set(ids):
            raise PdfRequestError("The checked native original association is not valid.")
        snapshot = _checked_plain(front)
        roles = [item["input"]["role"] for item in snapshot["ordinary"]["roles"]
                 if item["geometry"]["kind"] == "effect"]
        fit = row["fit"]
        if (type(fit) is not dict or fit.get("engine") != "python" or fit.get("measured") is not True
                or type(fit.get("boxes")) is not list or len(fit["boxes"]) != len(roles)
                or any(type(box) is not dict or box.get("key") != role or type(box.get("lines")) is not int
                       or not 0 <= box["lines"] <= 9007199254740991 or type(box.get("lost")) is not int or box["lost"] != 0
                       or type(box.get("omitted")) is not int or box["omitted"] != 0
                       for box, role in zip(fit["boxes"], roles))):
            raise PdfRequestError("The checked native measurement is not valid.")
        for ident in ids:
            item = material["originals"][ident]
            if type(item) is not tuple or len(item) != 2 or type(item[1]) is not bytes:
                raise PdfRequestError("The checked native original is not valid.")
            row_value = _checked_plain(item[0])
            prior = originals.get(ident)
            if prior is not None and (not _native_same_json(prior[0], row_value) or prior[1] != item[1]):
                raise PdfRequestError("The checked native originals conflict.")
            originals[ident] = (row_value, item[1])
    if requested_options.get("backMode") == "custom":
        ident = requested_options.get("backAttachmentId")
        if (type(ident) is not str or len(ident) != 71 or not ident.startswith("sha256:")
                or any(ch not in "0123456789abcdef" for ch in ident[7:])
                or type(back_owner) is not tuple or len(back_owner) != 2
                or type(back_owner[0]) is not MappingProxyType or type(back_owner[1]) is not bytes
                or back_owner[0].get("id") != ident):
            raise PdfRequestError("The checked native back owner is not valid.")
        back_row = _checked_plain(back_owner[0])
        prior = originals.get(ident)
        if prior is not None and (not _native_same_json(prior[0], back_row) or prior[1] != back_owner[1]):
            raise PdfRequestError("The checked native originals conflict.")
        originals[ident] = (back_row, back_owner[1])
    elif requested_options.get("backMode") != "none" or back_owner is not None:
        raise PdfRequestError("The checked native back owner is not valid.")
    seen = set()
    original_bytes = 0
    for row in wire["originals"]:
        if (type(row) is not dict or set(row) != {"id", "mime", "byteLength", "widthPx", "heightPx", "base64"}
                or type(row["id"]) is not str or row["id"] in seen or row["id"] not in originals
                or row["mime"] not in IMAGE_MIMES or type(row["base64"]) is not str
                or any(type(row[key]) is not int or row[key] <= 0 for key in ("byteLength", "widthPx", "heightPx"))
                or row["byteLength"] > MAX_SOURCE_BYTES or row["widthPx"] * row["heightPx"] > MAX_SOURCE_PIXELS
                or len(row["base64"]) > ((MAX_SOURCE_BYTES + 2) // 3) * 4):
            raise PdfRequestError("The checked native original is not valid.")
        try:
            data = base64.b64decode(row["base64"], validate=True)
        except (ValueError, TypeError) as exc:
            raise PdfRequestError("The checked native original is not valid.") from exc
        metadata = {key: row[key] for key in ("id", "mime", "byteLength", "widthPx", "heightPx")}
        expected_row, expected_data = originals[row["id"]]
        if (not _native_same_json(metadata, expected_row) or data != expected_data or len(data) != row["byteLength"]
                or "sha256:" + hashlib.sha256(data).hexdigest() != row["id"]):
            raise PdfRequestError("The checked native original differs from its owner.")
        original_bytes += len(data)
        if original_bytes > 512 * 1024 * 1024:
            raise PdfRequestError("The checked native original byte budget was exceeded.")
        seen.add(row["id"])
    if seen != set(originals):
        raise PdfRequestError("The checked native originals are incomplete.")
    return wire["snapshotId"]


def _native_wire_owners(request_body):
    """Reconstruct owners from a first-party client's asserted body.

    The reservation owner retains these exact objects after authenticating
    the request. This reconstruction does not prove an independent UI click.
    Registered bytes, image decoding and measured paint are checked later by
    the existing native material and rendering owners.
    """
    wire = _native_wire_json(request_body)
    try:
        if (type(wire.get("version")) is not int or wire["version"] != 2
                or type(wire.get("attempt")) is not int
                or not 0 <= wire["attempt"] <= 9007199254740991
                or wire.get("policy") != "requested" or wire.get("approved") != []
                or type(wire.get("fronts")) is not list or not wire["fronts"]
                or type(wire.get("runs")) is not list or not wire["runs"]
                or type(wire.get("originals")) is not list or len(wire["originals"]) > 4096
                or type(wire.get("options")) is not dict):
            raise PdfRequestError("The checked native request is not valid.")
        job = parse_job({"job": {"v": 1, "jobId": wire["jobId"], "attempt": wire["attempt"],
                                 "policy": "requested", "approved": []}})

        originals = {}
        original_bytes = 0
        for row in wire["originals"]:
            if (type(row) is not dict
                    or set(row) != {"id", "mime", "byteLength", "widthPx", "heightPx", "base64"}
                    or type(row["id"]) is not str or row["id"] in originals
                    or row["mime"] not in IMAGE_MIMES or type(row["base64"]) is not str
                    or any(type(row[key]) is not int or row[key] <= 0
                           for key in ("byteLength", "widthPx", "heightPx"))
                    or row["byteLength"] > MAX_SOURCE_BYTES
                    or row["widthPx"] * row["heightPx"] > MAX_SOURCE_PIXELS
                    or len(row["base64"]) > ((MAX_SOURCE_BYTES + 2) // 3) * 4):
                raise PdfRequestError("The checked native original is not valid.")
            data = base64.b64decode(row["base64"], validate=True)
            if (len(data) != row["byteLength"]
                    or "sha256:" + hashlib.sha256(data).hexdigest() != row["id"]):
                raise PdfRequestError("The checked native original is not valid.")
            original_bytes += len(data)
            if original_bytes > 512 * 1024 * 1024:
                raise PdfRequestError("The checked native original byte budget was exceeded.")
            metadata = _checked_freeze({key: row[key] for key in
                                        ("id", "mime", "byteLength", "widthPx", "heightPx")})
            originals[row["id"]] = (metadata, data)

        fronts, materials, by_tile, by_edit = [], [], {}, {}
        for row in wire["fronts"]:
            if (type(row) is not dict
                    or set(row) != {"front", "fit", "assetMode", "selected", "art", "originalIds"}
                    or type(row["front"]) is not dict or type(row["selected"]) is not list
                    or type(row["art"]) is not dict or type(row["originalIds"]) is not list
                    or type(row["assetMode"]) is not str or row["assetMode"] not in ("standard", "lossless")):
                raise PdfRequestError("The checked native front is not valid.")
            supplied = row["front"]
            if (set(supplied) != {"tileId", "editGroupId", "copyIds", "model", "watermark",
                                  "editionPlan", "titlePlan", "drawPlan", "ordinary"}
                    or type(supplied["tileId"]) is not str or not supplied["tileId"]
                    or supplied["tileId"] in by_tile or type(supplied["editGroupId"]) is not str
                    or not supplied["editGroupId"] or type(supplied["copyIds"]) is not list
                    or type(supplied["model"]) is not dict or type(supplied["watermark"]) is not dict):
                raise PdfRequestError("The checked native front is not valid.")
            model, watermark, edition = supplied["model"], supplied["watermark"], supplied["editionPlan"]
            art = row["art"]
            if (set(art) != {"tileId", "editGroupId", "base", "foreground", "background", "mode", "identity", "values"}
                    or art["tileId"] != supplied["tileId"] or art["editGroupId"] != supplied["editGroupId"]
                    or art["mode"] not in ("normal", "overframe") or type(art["identity"]) is not bool
                    or not is_mode_values(art["values"])):
                raise PdfRequestError("The checked native artwork owner is not valid.")
            base = art["base"]
            if base is not None:
                if (type(base) is not dict or set(base) != {"artworkId", "attachmentId"}
                        or type(base["attachmentId"]) is not str or len(base["attachmentId"]) != 71
                        or not base["attachmentId"].startswith("sha256:")
                        or any(ch not in "0123456789abcdef" for ch in base["attachmentId"][7:])
                        or (base["artworkId"] is not None and
                            (type(base["artworkId"]) is not str or not base["artworkId"].isascii()
                             or not base["artworkId"].isdecimal() or base["artworkId"][0] == "0"))):
                    raise PdfRequestError("The checked native artwork owner is not valid.")
            if ((art["foreground"] != base and not is_image_source(art["foreground"]))
                    or (art["background"] is not None and not is_image_source(art["background"]))):
                raise PdfRequestError("The checked native artwork owner is not valid.")
            values = art["values"]
            identity = (art["mode"] == "normal" and art["background"] is None
                        and "backgroundColor" not in values and "backgroundFrame" not in values and frame_is_opaque(values)
                        and values["foreground"] == {"zoom": 1, "dx": 0, "dy": 0, "opacity": 1})
            if art["identity"] != identity:
                raise PdfRequestError("The checked native artwork owner is not valid.")
            group = {"mode": art["mode"], "values": values, "background": art["background"],
                     "foreground": None if art["foreground"] == base else art["foreground"]}
            prior_group = by_edit.get(supplied["editGroupId"])
            if prior_group is not None and prior_group != group:
                raise PdfRequestError("The checked native artwork group is not consistent.")
            by_edit[supplied["editGroupId"]] = group
            expected = plan_checked_ordinary_front(model, watermark, edition, assets.ordinary_face_policy,
                                                   title_plan=selected_title_plan(model),
                                                   frame_opacity=values["frameOpacity"],
                                                   frame_region_opacity=values.get("frameRegionOpacity"),
                                                   background_frame=values.get("backgroundFrame"))
            # Each run and its front must share this exact frozen model object.
            front = MappingProxyType({"tileId": supplied["tileId"], "editGroupId": supplied["editGroupId"],
                "copyIds": _checked_freeze(supplied["copyIds"]), "model": _checked_freeze(model),
                "watermark": _checked_freeze(watermark), "editionPlan": _checked_freeze(edition),
                "titlePlan": _checked_freeze(expected["titlePlan"]),
                "drawPlan": _checked_freeze(expected["drawPlan"]),
                "ordinary": _checked_freeze(expected["ordinary"])})
            front_originals = {}
            for ident in row["originalIds"]:
                if type(ident) is not str or ident in front_originals or ident not in originals:
                    raise PdfRequestError("The checked native original association is not valid.")
                front_originals[ident] = originals[ident]
            material = MappingProxyType({"front": front, "assetMode": row["assetMode"],
                "selected": _checked_freeze(row["selected"]), "art": _checked_freeze(art),
                "originals": MappingProxyType(front_originals)})
            fronts.append(front)
            materials.append(material)
            by_tile[front["tileId"]] = front

        runs = []
        for row in wire["runs"]:
            if (type(row) is not dict or set(row) != {"tileId", "editGroupId", "section", "index", "copyIds"}
                    or type(row["tileId"]) is not str or row["tileId"] not in by_tile):
                raise PdfRequestError("The checked native runs are not valid.")
            run = {key: _checked_freeze(row[key]) for key in ("tileId", "editGroupId", "section", "index", "copyIds")}
            run["model"] = by_tile[row["tileId"]]["model"]
            runs.append(MappingProxyType(run))
        fronts, runs, materials = tuple(fronts), tuple(runs), tuple(materials)
        options = _checked_freeze(wire["options"])
        back_owner = None
        if options.get("backMode") == "custom":
            ident = options.get("backAttachmentId")
            if type(ident) is not str or ident not in originals:
                raise PdfRequestError("The checked native back owner is not valid.")
            back_owner = originals[ident]
        snapshot = _native_wire_projection(wire, job, fronts, runs, materials, options, back_owner)
        return job, fronts, runs, materials, options, snapshot, back_owner
    except (KeyError, TypeError, ValueError, RecursionError) as exc:
        if isinstance(exc, PdfRequestError):
            raise
        raise PdfRequestError("The checked native request is not valid.") from exc


def _native_v2_admission(delivery, request_body, wire_current):
    """Bind an exact path-free body to an already trusted server operation.

    wire_current is server-owned authority for the accepted click and exact
    request digest. A request-supplied value cannot stand in for this guard.
    This function is private and has no registered route.
    """
    if type(delivery) is not _NativeV2Delivery or not callable(wire_current):
        raise PdfRequestError("The checked native admission is unavailable.")
    wire = _native_wire_json(request_body)
    operation = delivery._operation
    job, fronts, runs = operation._job, delivery._fronts, operation._runs
    snapshot = _native_wire_projection(wire, job, fronts, runs, delivery._materials,
                                       delivery._options, delivery._back_owner)
    digest = hashlib.sha256(request_body).hexdigest()
    operation._attempt.assert_current()
    if wire_current(digest, job, operation._bound_operation) is not True:
        raise PdfRequestError("The checked native click authority is unavailable.")
    operation_id, generation = operation.admission_identity()
    operation._attempt.assert_current()
    if wire_current(digest, job, operation._bound_operation) is not True:
        raise PdfRequestError("The checked native click authority changed.")
    operation._attempt.assert_current()
    admission = MappingProxyType({"version": 2, "jobId": job.job_id, "attempt": job.attempt,
        "policy": job.policy, "snapshotId": snapshot, "requestSha256": digest,
        "operationId": operation_id, "generation": generation})
    # Keep only path-free receipt rows; original base64 and the raw request do
    # not become part of the long-lived output guard.
    return admission, _checked_freeze(wire["requirements"]), _checked_freeze(wire["materials"])


def _native_v2_receipt(result, admission, expected_requirements, expected_materials, wire_current, on_stale):
    """Build the client's exact receipt from rendered, independently verified facts."""
    if (type(result) is not MappingProxyType or type(admission) is not MappingProxyType
            or type(expected_requirements) is not tuple or type(expected_materials) is not tuple
            or not callable(wire_current) or not callable(on_stale) or not callable(result.get("assert_current"))):
        raise PdfRequestError("The checked native receipt owner is not valid.")
    job = result.get("job")
    expected_keys = {"version", "jobId", "attempt", "policy", "snapshotId", "requestSha256",
                     "operationId", "generation"}
    if (type(job) is not Job or set(admission) != expected_keys or type(admission["version"]) is not int
            or admission["version"] != 2 or admission["jobId"] != job.job_id
            or type(admission["attempt"]) is not int or admission["attempt"] != job.attempt
            or admission["policy"] != job.policy or type(admission["snapshotId"]) is not str
            or not admission["snapshotId"] or type(admission["requestSha256"]) is not str
            or len(admission["requestSha256"]) != 64
            or any(ch not in "0123456789abcdef" for ch in admission["requestSha256"])
            or admission["operationId"] != result.get("operationId")
            or type(admission["generation"]) is not int or admission["generation"] != result.get("generation")):
        raise PdfRequestError("The checked native admission identity differs.")

    def guard():
        try:
            result["assert_current"]()
            if wire_current(admission["requestSha256"], job, result["operation"]) is not True:
                raise PdfRequestError("The checked native click authority changed.")
            result["assert_current"]()
            return True
        except BaseException:
            on_stale()
            raise

    guard()
    facts_by_tile = {}
    for row in result["verifiedFacts"]:
        if (type(row) is not MappingProxyType or set(row) != {"tileId", "facts"}
                or row["tileId"] in facts_by_tile or type(row["facts"]) is not tuple):
            raise PdfRequestError("The checked native source facts are not valid.")
        facts_by_tile[row["tileId"]] = row["facts"]
    source_rows = {}
    for run in result["runs"]:
        tile, copies = run["tileId"], run["copyIds"]
        if tile not in facts_by_tile:
            raise PdfRequestError("The checked native source owners are incomplete.")
        for fact in facts_by_tile[tile]:
            if (type(fact) is not MappingProxyType
                    or set(fact) != {"kind", "assetId", "variant", "version", "sha256", "role", "variants"}):
                raise PdfRequestError("The checked native source facts are not valid.")
            asset_id = fact["assetId"]
            prior = source_rows.get(asset_id)
            if prior is None:
                prior = {"fact": fact, "copyIds": []}
                source_rows[asset_id] = prior
            elif any(prior["fact"][key] != fact[key] for key in ("kind", "variant", "version", "sha256", "variants")):
                raise PdfRequestError("The checked native source identities conflict.")
            if any(copy_id in prior["copyIds"] for copy_id in copies):
                raise PdfRequestError("The checked native source copies are duplicated.")
            prior["copyIds"].extend(copies)
    requirements, selected = [], []
    for asset_id, row in source_rows.items():
        fact, copies = row["fact"], row["copyIds"]
        requirements.append({"assetId": asset_id, "copyIds": list(copies),
                             "variants": fact["variants"], "role": fact["role"]})
        selected.append({"kind": fact["kind"], "assetId": asset_id, "variant": fact["variant"],
                         "version": fact["version"], "sha256": fact["sha256"], "copyIds": list(copies)})
    if (not _native_same_json(requirements, _checked_plain(expected_requirements))
            or not _native_same_json(selected, _checked_plain(expected_materials))):
        raise PdfRequestError("The checked native source receipt differs from the accepted job.")
    data = result.get("pdf")
    if type(data) is not bytes or not data.startswith(b"%PDF-") or len(data) > 128 * 1024 * 1024:
        raise PdfRequestError("The checked native PDF bytes are not valid.")
    receipt_value = {"admission": _checked_plain(admission), "options": _checked_plain(result["options"]),
        "runs": _native_wire_runs(result["runs"]), "materials": selected,
        "fronts": _checked_plain(result["fronts"]), "pdf": {"type": "application/pdf",
            "byteLength": len(data), "sha256": hashlib.sha256(data).hexdigest()}}
    if result["options"].get("backMode") == "custom":
        back, layout = result.get("back"), result.get("layout")
        copies = [copy_id for run in result["runs"] for copy_id in run["copyIds"]]
        if (type(back) is not MappingProxyType or type(layout) is not MappingProxyType
                or set(back) != {"attachmentId", "mime", "byteLength", "widthPx", "heightPx", "copyIds"}
                or back["attachmentId"] != result["options"].get("backAttachmentId")
                or list(back["copyIds"]) != copies
                or set(layout) != {"cols", "rows", "pages"}):
            raise PdfRequestError("The checked native back receipt is not valid.")
        receipt_value["back"] = _checked_plain(back)
        receipt_value["layout"] = _checked_plain(layout)
    elif "back" in result or "layout" in result:
        raise PdfRequestError("The checked native back receipt is not valid.")
    receipt = _checked_freeze(receipt_value)
    guard()
    return MappingProxyType({"receipt": receipt, "pdf": data, "assert_current": guard})


@app.get("/api/health")
def health() -> dict[str, Any]:
    """api counts the server's revisions that the app depends on (SERVER_API in
    js/pdf_server.js): raise both together when the app needs a route or a field of an answer that
    an older server lacks, so that a server started before an update is told apart.

    losslessAssets says whether the whole optional lossless pack is installed under ASSETS_DIR,
    checked anew on every call. It only informs: a request needs the files it draws and no others.
    capabilities names the model features this server draws, beyond those of API 2."""
    return {
        "status": "ok",
        "engine": "python-pillow-reportlab",
        "api": 3,
        "losslessAssets": lossless_assets_available(),
        "capabilities": {},
    }


def _asset_conflict(exc: AssetPlanError, job: Job | None = None) -> HTTPException:
    """409 for images that cannot be used as asked: no image or PDF is sent. A job also gets its
    identity and what failed, on which copies."""
    detail: dict[str, Any] = {"code": exc.code, "message": exc.message}
    if job:
        detail.update(jobId=job.job_id, attempt=job.attempt, issues=exc.issues)
    return HTTPException(status_code=409, detail=detail)


@app.post("/api/render-card")
def api_render_card(payload: dict[str, Any]) -> Response:
    model = payload.get("model")
    if not isinstance(model, dict):
        raise HTTPException(status_code=400, detail="Missing 'model' object.")
    watermark = payload.get("watermark") or {}
    try:
        asset_mode = normalize_asset_mode(payload.get("assetMode"))
        validate_composition_model(model)
        needed = assets.requirements([(composition_sources(model, watermark), [])], "none")
        images = assets.resolve_plan(needed, asset_mode, prepare_source)
        img = render_card_image(model, watermark, asset_mode, load=images.__getitem__)
    except (AssetModeError, CompositionModelError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except AssetPlanError as exc:
        raise _asset_conflict(exc) from exc
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png")


@app.post("/api/measure-text")
def api_measure_text(payload: dict[str, Any]) -> dict[str, Any]:
    """How the text boxes of each model print with the server's fonts (measure_card_text), so the
    app checks a PDF made here against this renderer's wrapping rather than the browser's."""
    models = payload.get("models")
    if not isinstance(models, list) or not all(isinstance(m, dict) for m in models):
        raise HTTPException(status_code=400, detail="Missing 'models' list.")
    return {"results": [measure_card_text(m) for m in models]}


@app.post("/api/export-pdf")
def api_export_pdf(payload: dict[str, Any]) -> Response:
    job: Job | None = None
    try:
        job = parse_job(payload)
        pdf_bytes = build_deck_pdf(payload)
    except AssetPlanError as exc:
        raise _asset_conflict(exc, job) from exc
    except ArtworkUnavailableError as exc:
        detail = {"code": exc.code, "message": exc.message, "issues": exc.issues}
        if job:
            detail.update(jobId=job.job_id, attempt=job.attempt)
        raise HTTPException(status_code=409, detail=detail) from exc
    except (PdfRequestError, AssetModeError, CompositionModelError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        # Raised by a library for a value it cannot use: its words stay in this log
        LOG.warning("PDF request rejected", exc_info=exc)
        raise HTTPException(status_code=400, detail="The PDF request has a value that cannot be used.") from exc
    except Exception as exc:
        LOG.error("PDF generation failed", exc_info=exc)
        detail = "PDF generation failed. The server window has the details."
        raise HTTPException(status_code=500, detail=detail) from exc

    filename = f"ygo-edison-proxies-{date.today().isoformat()}.pdf"
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if job:
        headers.update({"X-PF-Job": job.job_id, "X-PF-Attempt": str(job.attempt), "X-PF-Policy": job.policy})
    return Response(content=pdf_bytes, media_type="application/pdf", headers=headers)


# One export request; user Cancel closes that same response stream.
from .single_pdf_route import SinglePDFOwner
_single_pdf_owner = SinglePDFOwner()


@app.on_event("startup")
async def _single_pdf_startup():
    await _single_pdf_owner.startup()


@app.post("/api/export-pdf/single")
async def api_single_export_pdf(request: Request):
    return await _single_pdf_owner.endpoint(request)


@app.on_event("shutdown")
async def close_single_export_pdf():
    if not await _single_pdf_owner.shutdown():
        raise RuntimeError("single PDF cleanup remains pending")


app.include_router(deviantart_router)

_cutout_models = ModelStore()
_cutout_executor = CutoutExecutor(lambda threads: InferenceWorker(_cutout_models, threads))


async def _unload_cutout_idle(_model_id):
    try:
        await _cutout_executor.close_idle()
    except CutoutExecutorBusy:
        return False
    return True


@app.on_event("shutdown")
async def close_cutout():
    try:
        await _cutout_executor.shutdown()
    finally:
        await _cutout_models.close()


app.add_middleware(CutoutLocalBoundary)
app.include_router(create_model_router(_cutout_models, unload_idle=_unload_cutout_idle), prefix=CUTOUT_PREFIX)
app.include_router(create_inference_router(_cutout_models, _cutout_executor), prefix=CUTOUT_PREFIX)
app.include_router(cutout_export_router, prefix=CUTOUT_PREFIX)

if CLIENT_DIR.exists():
    app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
