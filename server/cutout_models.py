"""Pinned CPU graphs and the local CutOut model inventory."""

from __future__ import annotations

import asyncio
import errno
import hashlib
import importlib.util
import os
import re
import shutil
import stat
import sys
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType

import requests
from fastapi import APIRouter, HTTPException, Response


@dataclass(frozen=True)
class ModelSpec:
    model_id: str
    repository: str
    revision: str
    filename: str
    byte_length: int
    weight_digest: str
    license: str
    license_file: str
    output_activation: str
    input_name: str | None = None
    output_name: str | None = None
    recipe_version: int = 1

    @property
    def download_url(self):
        return f"https://huggingface.co/{self.repository}/resolve/{self.revision}/{self.filename}"

    @property
    def license_url(self):
        return f"https://huggingface.co/{self.repository}/blob/{self.revision}/{self.license_file}"


_BIREFNET_LICENSE = "MIT and DINOv3 (pinned model card)"
_TOONOUT_LICENSE = "MIT (pinned export model card)"
_TOONOUT_REPOSITORY = "sprited/birefnet-toonout-onnx"
_TOONOUT_REVISION = "2ded6fe6063fe146b7b30d8b4cfc5636df322525"
MODEL_SPECS = MappingProxyType({spec.model_id: spec for spec in (
    ModelSpec("birefnet-full-fp16", "ZhengPeng7/BiRefNet-V2-DIS5K",
              "aac41a2f9b42a1a43b6b386f938c8dfbad41e91f", "onnx/model_fp16.onnx",
              626_080_395, "fd5a91da7526e6ddd9c4eaad95a95a615ef7aab694d6348f5f0fae47e9092b2b",
              _BIREFNET_LICENSE, "LICENSE-DINOv3.md", "external_sigmoid"),
    ModelSpec("birefnet-lite-fp32", "ZhengPeng7/BiRefNet-V2_lite-DIS5K",
              "d7cd1a5619e74af544957590039dcc3268f68eab", "onnx/model.onnx",
              143_916_968, "76ab71c2558d9cc77f53b63724edcd2bf7a42da8eeda48abc41b3332d42e8a52",
              _BIREFNET_LICENSE, "LICENSE-DINOv3.md", "external_sigmoid"),
    ModelSpec("toonout-fp16", _TOONOUT_REPOSITORY, _TOONOUT_REVISION, "birefnet-toonout-fp16.onnx",
              492_381_880, "213a8a98ee426ef8f02d247eb5a5a9889359e37c2e1e7e31e282d61034d08a83",
              _TOONOUT_LICENSE, "README.md", "graph_sigmoid", "image", "mask"),
    ModelSpec("toonout-fp32", _TOONOUT_REPOSITORY, _TOONOUT_REVISION, "birefnet-toonout.onnx",
              974_344_828, "7bf241633f4e74ce1e776933539cee85efb1c9ea7a50148a240d9cb9fc22506c",
              _TOONOUT_LICENSE, "README.md", "graph_sigmoid", "image", "mask"),
)})

_CHUNK_SIZE = 1024 * 1024
_TRANSFER_TIMEOUT = (5, 30)
_INSTALL_ACTIVE = {"running", "cancelling"}
_STAGED_NAME = re.compile(r"\.cutout-([1-9][0-9]{0,9})-[0-9a-f]{32}\.part")


class ModelError(RuntimeError):
    def __init__(self, status_code, code, message):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message

    def detail(self):
        return {"code": self.code, "message": self.message}


class _InstallCancelled(Exception):
    pass


@dataclass
class _Install:
    model_ids: tuple[str, ...]
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    cancel: threading.Event = field(default_factory=threading.Event)
    state: str = "running"
    current_id: str | None = None
    current_graph: tuple[str, int] = ("downloading", 0)
    error: ModelError | None = None
    task: asyncio.Task | None = None


def _model_directory():
    override = Path(os.environ.get("PROXYFORGE_MODELS_DIR", ""))
    if override.is_absolute():
        return override
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", ""))
        if not base.is_absolute():
            base = Path.home() / "AppData" / "Local"
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", ""))
        if not base.is_absolute():
            base = Path.home() / ".local" / "share"
    return base / "ProxyForge" / "models"


def _file_identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _check_graph(path, spec, prior):
    try:
        info = path.lstat()
        identity = _file_identity(info)
        if not stat.S_ISREG(info.st_mode) or info.st_size != spec.byte_length:
            return identity, "unusable"
        if prior is not None and prior[0] == identity:
            return prior
        digest = hashlib.sha256()
        with path.open("rb") as source:
            if _file_identity(os.fstat(source.fileno())) != identity:
                return None, "unusable"
            for chunk in iter(lambda: source.read(_CHUNK_SIZE), b""):
                digest.update(chunk)
        if _file_identity(path.lstat()) != identity:
            return None, "unusable"
        return identity, "ready" if digest.hexdigest() == spec.weight_digest else "unusable"
    except FileNotFoundError:
        return None, "missing"
    except OSError:
        return None, "unusable"


def _disk_error(exc):
    if exc.errno == errno.ENOSPC:
        return ModelError(507, "disk-space", "Free some space in the model directory, then retry.")
    return ModelError(500, "model-storage", "ProxyForge could not write to its local model directory.")


def _check_cancel(install):
    if install.cancel.is_set():
        raise _InstallCancelled


def _staging_owner_exited(pid):
    if pid == os.getpid() or pid > 2_147_483_647:
        return False
    if sys.platform == "win32":
        from ctypes import WinDLL, get_last_error
        from ctypes.wintypes import BOOL, DWORD, HANDLE

        api = WinDLL("kernel32", use_last_error=True)
        api.OpenProcess.argtypes = DWORD, BOOL, DWORD
        api.OpenProcess.restype = HANDLE
        api.WaitForSingleObject.argtypes = HANDLE, DWORD
        api.WaitForSingleObject.restype = DWORD
        api.CloseHandle.argtypes = (HANDLE,)
        handle = api.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return get_last_error() == 87  # ERROR_INVALID_PARAMETER: no matching process
        try:
            return api.WaitForSingleObject(handle, 0) == 0  # WAIT_OBJECT_0: exited
        finally:
            api.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except OSError:
        pass
    return False


def _prepare_install(root):
    try:
        root.mkdir(parents=True, exist_ok=True)
        for path in root.iterdir():
            matched = _STAGED_NAME.fullmatch(path.name)
            if matched is None or not _staging_owner_exited(int(matched[1])):
                continue
            try:
                info = path.lstat()
                if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    path.unlink()
            except (FileNotFoundError, PermissionError):
                continue
    except OSError as exc:
        raise _disk_error(exc) from None


def _download_graph(path, spec, install):
    staged = None
    try:
        _check_cancel(install)
        if shutil.disk_usage(path.parent).free < spec.byte_length:
            raise ModelError(507, "disk-space", "Free some space in the model directory, then retry.")
        with requests.get(spec.download_url, stream=True, timeout=_TRANSFER_TIMEOUT,
                          headers={"Accept-Encoding": "identity"}) as response:
            response.raise_for_status()
            _check_cancel(install)
            digest = hashlib.sha256()
            received = 0
            candidate = path.parent / f".cutout-{os.getpid()}-{uuid.uuid4().hex}.part"
            with candidate.open("xb") as target:
                staged = candidate
                for chunk in response.iter_content(chunk_size=_CHUNK_SIZE):
                    _check_cancel(install)
                    received += len(chunk)
                    if received > spec.byte_length:
                        raise ModelError(422, "model-length", "The download exceeded the expected model size.")
                    target.write(chunk)
                    digest.update(chunk)
                    install.current_graph = "downloading", received
                install.current_graph = "verifying", received
                if received != spec.byte_length:
                    raise ModelError(422, "model-length", "The download ended before the expected model size.")
                if digest.hexdigest() != spec.weight_digest:
                    raise ModelError(422, "model-digest", "The download did not match the pinned model checksum.")
        _check_cancel(install)
        staged_identity = _file_identity(staged.lstat())
        os.replace(staged, path)
        identity = _file_identity(path.lstat())
        if staged_identity[:4] != identity[:4]:
            identity, state = _check_graph(path, spec, None)
            if state != "ready":
                raise ModelError(409, "model-changed", "The model file changed during installation. Retry the install.")
        return identity, "ready"
    except requests.HTTPError:
        raise ModelError(502, "upstream", "The model publisher did not provide the requested file.") from None
    except requests.RequestException:
        raise ModelError(503, "offline", "Could not reach the model publisher. Check your connection and retry.") from None
    except OSError as exc:
        raise _disk_error(exc) from None
    finally:
        if staged is not None:
            try:
                staged.unlink(missing_ok=True)
            except OSError as exc:
                raise _disk_error(exc) from None


class VerifiedModel:
    def __init__(self, store, spec, path):
        self.spec = spec
        self.path = path
        self._store = store

    async def release(self):
        if self._store is not None:
            self._store._leases[self.spec.model_id] -= 1
            self._store = None


class ModelStore:
    """Inventory and leases are owned by the local server's event loop."""

    def __init__(self, root: Path | None = None):
        self.root = Path(root) if root is not None else _model_directory()
        self._checks = {}
        self._locks = {model_id: asyncio.Lock() for model_id in MODEL_SPECS}
        self._leases = dict.fromkeys(MODEL_SPECS, 0)
        self._removing = set()
        self._install = None

    @staticmethod
    def runtime_status():
        if all(importlib.util.find_spec(name) is not None for name in ("numpy", "onnxruntime")):
            return {"available": True}
        return {"available": False, "reason": "The optional CutOut CPU runtime is not installed."}

    @staticmethod
    def _spec(model_id):
        spec = MODEL_SPECS.get(model_id)
        if spec is None:
            raise ModelError(404, "unknown-model", "Choose a model from the CutOut inventory.")
        return spec

    def _path(self, spec):
        return self.root / f"{spec.model_id}.onnx"

    async def _state(self, spec):
        check = await asyncio.to_thread(_check_graph, self._path(spec), spec, self._checks.get(spec.model_id))
        self._checks[spec.model_id] = check
        return check[1]

    def _graph(self, model_id):
        spec = MODEL_SPECS[model_id]
        received = None
        install = self._install
        if install is not None and install.current_id == model_id:
            state, received = install.current_graph
        else:
            _, state = self._checks.get(model_id, (None, "missing"))
        graph = {
            "pin": {"modelId": model_id, "weightDigest": spec.weight_digest,
                    "recipeVersion": spec.recipe_version},
            "state": state, "byteLength": spec.byte_length,
            "sourceUrl": spec.download_url, "license": spec.license, "licenseUrl": spec.license_url,
        }
        if received is not None:
            graph["bytesReceived"] = received
        return graph

    async def _graphs(self, model_ids):
        for model_id in model_ids:
            async with self._locks[model_id]:
                if self._install is None or self._install.current_id != model_id:
                    await self._state(MODEL_SPECS[model_id])
        return [self._graph(model_id) for model_id in model_ids]

    @staticmethod
    def _progress(install, graphs):
        result = {"id": install.id, "state": install.state, "graphs": graphs}
        if install.error is not None:
            result["error"] = install.error.detail()
        return result

    async def inventory(self):
        graphs = await self._graphs(MODEL_SPECS)
        install = self._install
        return {"runtime": self.runtime_status(), "graphs": graphs, "install": (
            self._progress(install, [graph for graph in graphs if graph["pin"]["modelId"] in install.model_ids])
            if install is not None else None
        )}

    def start_install(self, model_ids):
        if (not isinstance(model_ids, list) or not 1 <= len(model_ids) <= len(MODEL_SPECS)
                or any(not isinstance(model_id, str) or model_id not in MODEL_SPECS for model_id in model_ids)
                or len(set(model_ids)) != len(model_ids)):
            raise ModelError(400, "model-selection", "Select one or more distinct CutOut models.")
        if self._install is not None and self._install.state in _INSTALL_ACTIVE:
            raise ModelError(409, "install-running", "Finish or cancel the current model install first.")
        if self._removing.intersection(model_ids):
            raise ModelError(409, "model-busy", "A selected model is being removed. Try again shortly.")
        install = self._install = _Install(tuple(model_ids))
        install.task = asyncio.create_task(self._install_models(install))
        return install.id

    async def _install_models(self, install):
        try:
            await asyncio.to_thread(_prepare_install, self.root)
            for model_id in install.model_ids:
                _check_cancel(install)
                spec = MODEL_SPECS[model_id]
                async with self._locks[model_id]:
                    if await self._state(spec) == "ready":
                        continue
                    if self._leases[model_id]:
                        raise ModelError(409, "model-busy", "This model is in use. Finish or cancel its jobs first.")
                    install.current_graph = "downloading", 0
                    install.current_id = model_id
                self._checks[model_id] = await asyncio.to_thread(_download_graph, self._path(spec), spec, install)
                install.current_id = None
            _check_cancel(install)
            install.state = "complete"
        except _InstallCancelled:
            install.state = "cancelled"
        except ModelError as exc:
            if install.cancel.is_set():
                install.state = "cancelled"
            else:
                install.error = exc
                install.state = "failed"
        finally:
            install.current_id = None

    async def install_progress(self, install_id, *, cancel=False):
        install = self._install
        if install is None or install.id != install_id:
            raise ModelError(404, "unknown-install", "This model installation is no longer current.")
        if cancel and install.state == "running":
            install.state = "cancelling"
            install.cancel.set()
        graphs = await self._graphs(install.model_ids)
        if self._install is not install:
            raise ModelError(404, "unknown-install", "This model installation is no longer current.")
        return self._progress(install, graphs)

    async def acquire_ready(self, model_id, digest):
        spec = self._spec(model_id)
        if digest != spec.weight_digest:
            raise ModelError(409, "model-pin", "The requested model version is unavailable.")
        async with self._locks[model_id]:
            if (model_id in self._removing or (self._install is not None and self._install.current_id == model_id)
                    or await self._state(spec) != "ready"):
                raise ModelError(409, "model-unavailable", "Install or repair this CutOut model first.")
            self._leases[model_id] += 1
            return VerifiedModel(self, spec, self._path(spec))

    async def remove(self, model_id, unload_idle=None):
        spec = self._spec(model_id)
        async with self._locks[model_id]:
            install = self._install
            if (model_id in self._removing or (install is not None and install.state in _INSTALL_ACTIVE
                                               and model_id in install.model_ids)):
                raise ModelError(409, "model-busy", "Finish or cancel the current model operation first.")
            self._removing.add(model_id)
        try:
            if self._leases[model_id] and (unload_idle is None or not await unload_idle(model_id)
                                           or self._leases[model_id]):
                raise ModelError(409, "model-busy", "This model is in use. Finish or cancel its jobs first.")
            await asyncio.to_thread(self._path(spec).unlink, missing_ok=True)
            self._checks.pop(model_id, None)
        except PermissionError:
            raise ModelError(409, "model-busy", "Could not remove a model file that may be in use.") from None
        except OSError as exc:
            raise _disk_error(exc) from None
        finally:
            self._removing.discard(model_id)

    async def close(self):
        install = self._install
        if install is not None and install.state in _INSTALL_ACTIVE:
            install.cancel.set()
            await asyncio.shield(install.task)


def create_model_router(store, *, unload_idle=None):
    router = APIRouter()

    def reject(exc):
        return HTTPException(exc.status_code, detail=exc.detail(), headers={"Cache-Control": "no-store"})

    @router.get("/models")
    async def models(response: Response):
        response.headers["Cache-Control"] = "no-store"
        return await store.inventory()

    @router.post("/models/install", status_code=202)
    async def install(body: dict, response: Response):
        try:
            response.headers["Cache-Control"] = "no-store"
            return await store.install_progress(store.start_install(body.get("modelIds")))
        except ModelError as exc:
            raise reject(exc) from None

    @router.get("/models/install/{install_id}")
    async def progress(install_id: str, response: Response):
        try:
            response.headers["Cache-Control"] = "no-store"
            return await store.install_progress(install_id)
        except ModelError as exc:
            raise reject(exc) from None

    @router.delete("/models/install/{install_id}")
    async def cancel(install_id: str, response: Response):
        try:
            response.headers["Cache-Control"] = "no-store"
            return await store.install_progress(install_id, cancel=True)
        except ModelError as exc:
            raise reject(exc) from None

    @router.delete("/models/{model_id}", status_code=204)
    async def remove(model_id: str):
        try:
            await store.remove(model_id, unload_idle)
            return Response(status_code=204, headers={"Cache-Control": "no-store"})
        except ModelError as exc:
            raise reject(exc) from None

    return router
