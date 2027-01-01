"""Local CutOut request admission and CPU inference."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import logging
import re
import struct
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import APIRouter, HTTPException, Request
from PIL import Image, ImageChops
from starlette import formparsers
from starlette.datastructures import UploadFile
from starlette.responses import Response

from .art_placement import ArtworkError, IMAGE_MIMES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS, open_original
from .cutout_executor import CutoutExecutorBusy
from .cutout_models import ModelError


LOG = logging.getLogger(__name__)
CUTOUT_PREFIX = "/api/cutout/v1"
FORM_OVERHEAD = 64 * 1024
MAX_RUN_BODY = MAX_SOURCE_BYTES + MAX_SOURCE_PIXELS + FORM_OVERHEAD
SIDE = 1024
CPU_PROVIDER = "CPUExecutionProvider"
NEUTRAL = (128, 128, 128)
HEX_DIGEST = re.compile(r"[0-9a-f]{64}")
CONTENT_ID = re.compile(r"sha256:[0-9a-f]{64}")
ATTEMPT_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")


def _http_error(status, code, message):
    return HTTPException(status, detail={"code": code, "message": message})


def local_loopback_authorities(client, server):
    """Allowed Host values for a direct connection between loopback sockets."""
    for address in (client, server):
        if (not isinstance(address, (tuple, list)) or len(address) != 2 or type(address[0]) is not str
                or type(address[1]) is not int or not 1 <= address[1] <= 65535):
            return set()
    try:
        if not all(ipaddress.ip_address(address[0]).is_loopback for address in (client, server)):
            return set()
    except ValueError:
        return set()
    port = server[1]
    authorities = {f"localhost:{port}", f"127.0.0.1:{port}", f"[::1]:{port}"}
    if port == 80:
        authorities.update(("localhost", "127.0.0.1", "[::1]"))
    return authorities


def _loopback_origin(scope):
    if scope.get("scheme") != "http" or scope.get("root_path"):
        return False
    authorities = local_loopback_authorities(scope.get("client"), scope.get("server"))
    headers = {}
    for name, value in scope.get("headers", ()):
        if name in (b"host", b"origin", b"sec-fetch-site"):
            if name in headers:
                return False
            headers[name] = value
    host = headers.get(b"host")
    if host not in {authority.encode("ascii") for authority in authorities}:
        return False
    origin = b"http://" + host
    return (headers.get(b"origin", origin) == origin
            and headers.get(b"sec-fetch-site", b"same-origin") == b"same-origin")


class CutoutLocalBoundary:
    """Apply the local first-party boundary before wildcard CORS handles requests."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if scope["type"] == "http" and (path == CUTOUT_PREFIX or path.startswith(CUTOUT_PREFIX + "/")):
            if scope["method"] == "OPTIONS" or not _loopback_origin(scope):
                await Response(status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)


@asynccontextmanager
async def read_cutout_form(request, *, max_body, max_files, max_meta=FORM_OVERHEAD):
    """Bound the multipart stream before parsing, even without Content-Length."""
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "multipart/form-data":
        raise _http_error(415, "multipart-required", "Expected a multipart CutOut request.")
    if formparsers.multipart is None:
        raise _http_error(503, "multipart-unavailable", "This local installation cannot read CutOut uploads.")
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            length = int(declared)
        except ValueError:
            raise _http_error(400, "invalid-upload", "Invalid upload length.") from None
        if length < 0:
            raise _http_error(400, "invalid-upload", "Invalid upload length.")
        if length > max_body:
            raise _http_error(413, "upload-too-large", "The CutOut upload exceeds its size limit.")

    size = 0

    async def limited_stream():
        nonlocal size
        async for chunk in request.stream():
            size += len(chunk)
            if size > max_body:
                raise formparsers.MultiPartException("CutOut upload exceeded its size limit.")
            yield chunk

    try:
        parser = formparsers.MultiPartParser(request.headers, limited_stream(), max_files=max_files, max_fields=1)
        parser.max_part_size = max_meta
        form = await parser.parse()
    except formparsers.MultiPartException:
        if size > max_body:
            raise _http_error(413, "upload-too-large", "The CutOut upload exceeds its size limit.") from None
        raise _http_error(400, "invalid-upload", "Invalid CutOut multipart upload.") from None
    try:
        yield form
    finally:
        await form.close()


async def read_cutout_part(upload, *, limit):
    if not isinstance(upload, UploadFile):
        raise _http_error(400, "invalid-upload", "Expected a CutOut file part.")
    if upload.size is not None and upload.size > limit:
        raise _http_error(413, "upload-too-large", "A CutOut file part exceeds its size limit.")
    data = await upload.read(limit + 1)
    if len(data) > limit:
        raise _http_error(413, "upload-too-large", "A CutOut file part exceeds its size limit.")
    return data


def _matches(value, pattern):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def parse_cutout_original(value):
    if (not isinstance(value, dict) or set(value) != {"attachmentId", "mime", "byteLength", "width", "height"}
            or not _matches(value["attachmentId"], CONTENT_ID) or value["mime"] not in IMAGE_MIMES
            or any(type(value[name]) is not int or value[name] < 1 for name in ("byteLength", "width", "height"))):
        raise _http_error(400, "invalid-original", "Invalid original artwork descriptor.")
    if value["byteLength"] > MAX_SOURCE_BYTES or value["width"] * value["height"] > MAX_SOURCE_PIXELS:
        raise _http_error(413, "original-too-large", "The original exceeds the supported artwork size.")
    return value


@dataclass(frozen=True)
class CutoutAttempt:
    attempt_id: str
    original: dict
    original_bytes: bytes
    region: dict
    coverage_bytes: bytes | None
    pin: dict


async def _read_attempt(request):
    async with read_cutout_form(request, max_body=MAX_RUN_BODY, max_files=2) as form:
        try:
            meta = json.loads(form.get("meta"))
        except (TypeError, ValueError, RecursionError):
            raise _http_error(400, "invalid-input", "Invalid CutOut request metadata.") from None
        if (not isinstance(meta, dict) or set(meta) != {"attemptId", "original", "region", "pin"}
                or not _matches(meta["attemptId"], ATTEMPT_ID)):
            raise _http_error(400, "invalid-input", "Invalid CutOut request metadata.")
        original = parse_cutout_original(meta["original"])
        pin, region = meta["pin"], meta["region"]
        if (not isinstance(pin, dict) or set(pin) != {"modelId", "weightDigest", "recipeVersion"}
                or not _matches(pin["modelId"], ATTEMPT_ID) or not _matches(pin["weightDigest"], HEX_DIGEST)
                or type(pin["recipeVersion"]) is not int or pin["recipeVersion"] < 1):
            raise _http_error(400, "invalid-pin", "Invalid cutout model pin.")
        coverage_bytes = None
        parts = {"meta", "original"}
        if region != {"kind": "whole"}:
            if (not isinstance(region, dict) or set(region) != {"kind", "maskId", "framing"}
                    or region["kind"] != "region" or not _matches(region["maskId"], CONTENT_ID)
                    or region["framing"] not in ("enlarge", "canvas")):
                raise _http_error(400, "invalid-region", "Invalid cutout region descriptor.")
            parts.add("coverage")
            pixels = original["width"] * original["height"]
            coverage_bytes = await read_cutout_part(form.get("coverage"), limit=pixels)
            if len(coverage_bytes) != pixels:
                raise _http_error(400, "invalid-region", "Region coverage must match the original dimensions.")
        if set(form.keys()) != parts or len(form.multi_items()) != len(parts):
            raise _http_error(400, "invalid-upload", "Unexpected CutOut request parts.")
        data = await read_cutout_part(form.get("original"), limit=original["byteLength"])
        if len(data) != original["byteLength"]:
            raise _http_error(400, "invalid-original", "Original artwork length does not match.")
        return CutoutAttempt(meta["attemptId"], original, data, region, coverage_bytes, pin)


@dataclass(frozen=True)
class PreparedRegion:
    rgb: Image.Image
    source_box: tuple[int, int, int, int]
    model_box: tuple[int, int, int, int]
    framing: str


def _neutralized(source, coverage):
    opacity = ImageChops.darker(coverage, source.getchannel("A"))
    return Image.composite(source.convert("RGB"), Image.new("RGB", source.size, NEUTRAL), opacity)


def prepare_region(source, coverage, framing):
    if framing == "canvas":
        box = (0, 0, source.width, source.height)
        return PreparedRegion(_neutralized(source, coverage), box, box, framing)

    left, top, right, bottom = coverage.getbbox()
    # Include a native neutral pixel even when the selection meets the source edge.
    source_box = (left - 1, top - 1, right + 1, bottom + 1)
    patch = _neutralized(source.crop(source_box), coverage.crop(source_box))
    reference_side = max(12, max(patch.size) * 1.25)
    width = max(1, round(patch.width * SIDE / reference_side))
    height = max(1, round(patch.height * SIDE / reference_side))
    x = (SIDE - width) // 2
    y = (SIDE - height) // 2
    model_box = (x, y, x + width, y + height)
    rgb = Image.new("RGB", (SIDE, SIDE), NEUTRAL)
    rgb.paste(patch.resize((width, height), Image.Resampling.BILINEAR), model_box)
    return PreparedRegion(rgb, source_box, model_box, framing)


def restore_region(prepared, mask, coverage):
    if prepared.framing == "canvas":
        return ImageChops.darker(mask, coverage)
    left, top, right, bottom = prepared.source_box
    patch = mask.crop(prepared.model_box).resize((right - left, bottom - top), Image.Resampling.BILINEAR)
    native = Image.new("L", coverage.size)
    native.paste(patch, (left, top))
    return ImageChops.darker(native, coverage)


def _load_libraries():
    try:
        import numpy as np
        import onnxruntime as ort
    except (ImportError, OSError):
        raise _http_error(503, "runtime-unavailable", "The optional CPU inference runtime is unavailable.") from None
    return np, ort


def _model_input(np, rgb):
    resized = rgb.resize((SIDE, SIDE), Image.Resampling.BILINEAR)
    pixels = np.asarray(resized, dtype=np.float32) / 255
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    normalized = (pixels - mean) / std
    return np.ascontiguousarray(normalized.transpose(2, 0, 1)[None], dtype=np.float32)


def _axis(np, length, start, stop):
    position = np.clip((np.arange(start, stop) + 0.5) * SIDE / length - 0.5, 0, SIDE - 1)
    lower = position.astype(int)
    upper = np.minimum(lower + 1, SIDE - 1)
    return lower, upper, (position - lower).astype(np.float32)


def _model_mask(np, output, size, activation):
    if output.shape != (1, 1, SIDE, SIDE) or output.dtype != np.float32 or not np.isfinite(output).all():
        raise ValueError("Invalid cutout graph output tensor.")
    probability = output[0, 0]
    if activation == "external_sigmoid":
        probability = np.exp(-np.logaddexp(0, -probability))
    elif activation != "graph_sigmoid" or probability.min() < 0 or probability.max() > 1:
        raise ValueError("Invalid cutout graph output probabilities.")

    # Preserve the study's half-pixel float32 interpolation and quantize once.
    # Tile the intermediates so a very wide original cannot expand the model grid unboundedly.
    width, height = size
    native = np.empty((height, width), dtype=np.uint8)
    for left in range(0, width, 2048):
        right = min(width, left + 2048)
        x, x1, dx = _axis(np, width, left, right)
        horizontal = probability[:, x] * (1 - dx) + probability[:, x1] * dx
        for top in range(0, height, 160):
            bottom = min(height, top + 160)
            y, y1, dy = _axis(np, height, top, bottom)
            weight = dy[:, None]
            values = horizontal[y] * (1 - weight) + horizontal[y1] * weight
            native[top:bottom, left:right] = np.rint(255 * np.clip(values, 0, 1))
    return Image.fromarray(native)


class AutomaticAdapter:
    def __init__(self, lease, thread_count):
        self.np, ort = _load_libraries()
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = thread_count
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.enable_mem_pattern = False
        options.enable_cpu_mem_arena = False
        options.log_severity_level = 3
        for kind in ("intra", "inter"):
            options.add_session_config_entry(f"session.{kind}_op.allow_spinning", "0")

        session = ort.InferenceSession(str(lease.path), sess_options=options, providers=[CPU_PROVIDER])
        input_node, = session.get_inputs()
        output_node, = session.get_outputs()
        for node, name, shape in (
            (input_node, lease.spec.input_name, (1, 3, SIDE, SIDE)),
            (output_node, lease.spec.output_name, (1, 1, SIDE, SIDE)),
        ):
            if node.type != "tensor(float)" or tuple(node.shape) != shape or (name and node.name != name):
                raise ValueError("Unexpected cutout graph signature.")
        if session.get_providers() != [CPU_PROVIDER]:
            raise ValueError("Unexpected cutout graph provider.")
        self.session = session
        self.input_name = input_node.name
        self.output_name = output_node.name
        self.activation = lease.spec.output_activation
        self.runtime = f"ONNX Runtime {ort.__version__} ({CPU_PROVIDER})"

    def infer(self, rgb):
        tensor = _model_input(self.np, rgb)
        output, = self.session.run((self.output_name,), {self.input_name: tensor})
        return _model_mask(self.np, output, rgb.size, self.activation)

    def close(self):
        self.session = None


def _coverage_of(attempt):
    if attempt.coverage_bytes is None:
        return None
    size = (attempt.original["width"], attempt.original["height"])
    digest = hashlib.sha256(struct.pack(">II", *size))
    digest.update(attempt.coverage_bytes)
    if "sha256:" + digest.hexdigest() != attempt.region["maskId"]:
        raise _http_error(400, "invalid-region", "Region coverage does not match its identity.")
    coverage = Image.frombytes("L", size, attempt.coverage_bytes)
    histogram = coverage.histogram()
    if not histogram[255] or sum(histogram[1:255]):
        raise _http_error(400, "invalid-region", "Region coverage must be nonempty and contain only 0 and 255.")
    return coverage


class InferenceWorker:
    """One executor slot owns one verified graph lease and loaded adapter."""

    def __init__(self, models, thread_count):
        self.models = models
        self.thread_count = thread_count
        self.lease = None
        self.adapter = None
        self.loop = None

    def _model_call(self, operation):
        # Model admission lives on the ASGI loop; session creation and disposal stay off it.
        return asyncio.run_coroutine_threadsafe(operation, self.loop).result()

    def _load(self, pin):
        spec = self.lease.spec if self.lease is not None else None
        if spec is not None and (spec.model_id, spec.weight_digest, spec.recipe_version) == (
            pin["modelId"], pin["weightDigest"], pin["recipeVersion"]
        ):
            return 0

        started = time.perf_counter()
        self.close()
        lease = self._model_call(self.models.acquire_ready(pin["modelId"], pin["weightDigest"]))
        try:
            if lease.spec.recipe_version != pin["recipeVersion"]:
                raise _http_error(409, "pin-mismatch", "The requested cutout recipe has changed.")
            self.adapter = AutomaticAdapter(lease, self.thread_count)
        except BaseException:
            self._model_call(lease.release())
            raise
        self.lease = lease
        return (time.perf_counter() - started) * 1000

    def run(self, attempt, loop):
        self.loop = loop
        started = time.perf_counter()
        info = attempt.original
        coverage = _coverage_of(attempt)
        with open_original(attempt.original_bytes, attachment_id=info["attachmentId"], mime=info["mime"],
                           width_px=info["width"], height_px=info["height"]) as source:
            prepared = prepare_region(source, coverage, attempt.region["framing"]) if coverage is not None else None
            rgb = prepared.rgb if prepared is not None else source.convert("RGB")
            load_ms = self._load(attempt.pin)
            with rgb:
                mask = self.adapter.infer(rgb)
            alignment = None
            if prepared is not None:
                mask = restore_region(prepared, mask, coverage)
                alignment = {"sourceBox": prepared.source_box, "modelBox": prepared.model_box,
                             "framing": prepared.framing}
            native = mask.tobytes()
        run_ms = (time.perf_counter() - started) * 1000 - load_ms
        return native, {
            "attemptId": attempt.attempt_id, "width": info["width"], "height": info["height"],
            "recipeVersion": attempt.pin["recipeVersion"],
            "provenance": {"runtime": self.adapter.runtime, "effectiveThreads": self.thread_count,
                           "alignment": alignment},
            "timing": {"loadMs": round(load_ms, 2), "runMs": round(run_ms, 2)},
        }

    def close(self):
        if self.adapter is not None:
            self.adapter.close()
            self.adapter = None
        if self.lease is not None:
            self._model_call(self.lease.release())
            self.lease = None


def create_inference_router(models, executor):
    router = APIRouter()

    @router.get("/capabilities")
    async def capabilities(response: Response):
        response.headers["Cache-Control"] = "no-store"
        return {"version": 1, "runtime": models.runtime_status(), "capacity": executor.capacity()}

    @router.put("/capacity")
    async def set_capacity(settings: dict):
        if set(settings) != {"slots", "inferenceThreads"}:
            raise _http_error(400, "invalid-capacity", "Expected slots and inferenceThreads.")
        try:
            return await executor.configure(slots=settings["slots"], inference_threads=settings["inferenceThreads"])
        except ValueError as error:
            raise _http_error(400, "invalid-capacity", str(error)) from None
        except CutoutExecutorBusy as error:
            raise _http_error(409, "busy", str(error)) from None

    @router.post("/run")
    async def run(request: Request):
        attempt = await _read_attempt(request)
        try:
            data, result = await executor.run(attempt, asyncio.get_running_loop())
        except CutoutExecutorBusy as error:
            raise _http_error(409, "busy", str(error)) from None
        except ModelError as error:
            raise _http_error(error.status_code, error.code, error.message) from None
        except ArtworkError:
            raise _http_error(400, "invalid-original", "Original artwork failed its identity or decode checks.") from None
        except HTTPException:
            raise
        except Exception:
            LOG.exception("CutOut inference failed")
            raise _http_error(500, "inference-failed", "The local cutout model could not finish this image.") from None
        header = json.dumps(result, separators=(",", ":"), ensure_ascii=True)
        return Response(data, media_type="application/octet-stream", headers={"X-Cutout-Result": header})

    return router
