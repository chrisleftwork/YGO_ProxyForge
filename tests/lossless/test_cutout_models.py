"""Local model lifecycle using synthetic bytes and an isolated model store."""

import asyncio
import hashlib
import json
import os
import sys
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI

from server.cutout_models import MODEL_SPECS, ModelError, ModelStore, create_model_router


class _FixtureResponse:
    def __init__(self, chunks):
        self.chunks = chunks

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def raise_for_status(self):
        pass

    def iter_content(self, *, chunk_size):
        return iter(self.chunks)


async def _request(app, method, path, body=None):
    events = []

    async def receive():
        return {"type": "http.request", "body": json.dumps(body).encode() if body is not None else b""}

    async def send(event):
        events.append(event)

    await app({
        "type": "http", "http_version": "1.1", "method": method, "scheme": "http",
        "path": path, "raw_path": path.encode(), "root_path": "", "query_string": b"",
        "client": ("127.0.0.1", 53300), "server": ("127.0.0.1", 8000),
        "headers": [(b"content-type", b"application/json")],
    }, receive, send)
    data = b"".join(event.get("body", b"") for event in events)
    return events[0]["status"], json.loads(data) if data else None


class CutoutModelPinsTest(unittest.TestCase):
    def test_complete_bundle_has_exact_raw_size(self):
        self.assertEqual(tuple(MODEL_SPECS), (
            "birefnet-full-fp16", "birefnet-lite-fp32", "toonout-fp16", "toonout-fp32",
        ))
        self.assertEqual(sum(spec.byte_length for spec in MODEL_SPECS.values()), 2_236_724_071)
        for spec in MODEL_SPECS.values():
            self.assertEqual(spec.recipe_version, 1)
            self.assertRegex(spec.weight_digest, r"^[\da-f]{64}$")
            self.assertIn(f"/resolve/{spec.revision}/", spec.download_url)


class CutoutModelStoreTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.full = MODEL_SPECS["birefnet-full-fp16"]
        self.toon = MODEL_SPECS["toonout-fp16"]
        self.full_bytes = b"full-fixture-graph"
        self.toon_bytes = b"toon-fixture-graph"
        self.specs = {
            spec.model_id: replace(spec, byte_length=len(data), weight_digest=hashlib.sha256(data).hexdigest())
            for spec, data in ((self.full, self.full_bytes), (self.toon, self.toon_bytes))
        }
        self.full = self.specs[self.full.model_id]
        self.toon = self.specs[self.toon.model_id]
        pins = patch("server.cutout_models.MODEL_SPECS", self.specs)
        pins.start()
        self.addCleanup(pins.stop)
        self.store = ModelStore(root=self.root)
        self.addAsyncCleanup(self.store.close)

    async def test_shared_install_and_digest_failure_through_http(self):
        async def unrelated_slot_is_busy(_model_id):
            self.fail("Removing a model without any lease must leave the inference slot alone")

        app = FastAPI()
        app.include_router(create_model_router(self.store, unload_idle=unrelated_slot_is_busy), prefix="/api/cutout/v1")
        models = "/api/cutout/v1/models"
        install = f"{models}/install"
        pair = [self.full.model_id, self.toon.model_id]
        with patch("server.cutout_models.requests.get", side_effect=(
            _FixtureResponse([self.full_bytes]), _FixtureResponse([b"x" * self.toon.byte_length]),
            _FixtureResponse([self.toon_bytes]),
        )) as download:
            status, body = await _request(app, "POST", install, {"modelIds": [pair[0]]})
            self.assertEqual(status, 202)
            await self.store._install.task
            _, finished = await _request(app, "GET", f"{install}/{body['id']}")
            self.assertEqual(finished["state"], "complete")
            self.assertEqual(len(finished["graphs"]), 1)

            status, body = await _request(app, "POST", install, {"modelIds": pair})
            self.assertEqual(status, 202)
            await self.store._install.task
            _, failed = await _request(app, "GET", f"{install}/{body['id']}")
            self.assertEqual(failed["error"]["code"], "model-digest")
            self.assertEqual([graph["state"] for graph in failed["graphs"]], ["ready", "missing"])
            self.assertEqual([path.name for path in self.root.iterdir()], [f"{pair[0]}.onnx"])

            await _request(app, "POST", install, {"modelIds": pair})
            await self.store._install.task
            _, inventory = await _request(app, "GET", models)
            self.assertEqual([graph["state"] for graph in inventory["graphs"]], ["ready", "ready"])
            self.assertEqual([call.args[0] for call in download.call_args_list], [
                self.full.download_url, self.toon.download_url, self.toon.download_url,
            ])
            self.assertEqual(await _request(app, "DELETE", f"{models}/{pair[0]}"), (204, None))
            self.assertEqual([path.name for path in self.root.iterdir()], [f"{pair[1]}.onnx"])

    async def test_cancel_during_transfer_removes_staging_file(self):
        paused = threading.Event()
        proceed = threading.Event()

        def chunks():
            yield self.full_bytes[:1]
            paused.set()
            if not proceed.wait(timeout=3):
                raise RuntimeError("Test did not release the transfer")
            yield self.full_bytes[1:]

        with patch("server.cutout_models.requests.get", return_value=_FixtureResponse(chunks())):
            install_id = self.store.start_install([self.full.model_id])
            try:
                self.assertTrue(await asyncio.to_thread(paused.wait, 2))
                opened = await self.store.install_progress(install_id, cancel=True)
                self.assertEqual(opened["state"], "cancelling")
                self.assertEqual(opened["graphs"][0]["bytesReceived"], 1)
            finally:
                proceed.set()
            await self.store._install.task
        stopped = await self.store.install_progress(install_id)
        self.assertEqual(stopped["state"], "cancelled")
        self.assertEqual(stopped["graphs"][0]["state"], "missing")
        self.assertEqual(list(self.root.iterdir()), [])

    async def test_install_removes_abandoned_stages_and_keeps_active_or_unrelated_paths(self):
        previous = await asyncio.create_subprocess_exec(sys.executable, "-c", "pass")
        self.assertEqual(await previous.wait(), 0)
        abandoned = self.root / f".cutout-{previous.pid}-{'a' * 32}.part"
        active = self.root / f".cutout-{os.getpid()}-{'b' * 32}.part"
        unrelated = self.root / f".cutout-{previous.pid}-not-a-stage.part"
        for path in (abandoned, active, unrelated):
            path.write_bytes(b"unfinished")
        directory = self.root / f".cutout-{previous.pid}-{'c' * 32}.part"
        directory.mkdir()

        with patch("server.cutout_models.requests.get", return_value=_FixtureResponse([self.full_bytes])) as download:
            install_id = self.store.start_install([self.full.model_id])
            await self.store._install.task
        self.assertEqual(download.call_args.kwargs["timeout"], (5, 30))
        self.assertEqual((await self.store.install_progress(install_id))["state"], "complete")
        self.assertFalse(abandoned.exists())
        self.assertTrue(active.is_file())
        self.assertTrue(unrelated.is_file())
        self.assertTrue(directory.is_dir())

    async def test_removal_excludes_new_leases_and_checks_changed_files(self):
        path = self.root / f"{self.full.model_id}.onnx"
        path.write_bytes(self.full_bytes)
        lease = await self.store.acquire_ready(self.full.model_id, self.full.weight_digest)
        self.assertEqual(lease.path, path)
        with self.assertRaisesRegex(ModelError, "in use"):
            await self.store.remove(self.full.model_id)

        unloading = asyncio.Event()
        proceed = asyncio.Event()

        async def unload_idle(model_id):
            self.assertEqual(model_id, self.full.model_id)
            unloading.set()
            await proceed.wait()
            await lease.release()
            return True

        removal = asyncio.create_task(self.store.remove(self.full.model_id, unload_idle))
        try:
            await asyncio.wait_for(unloading.wait(), timeout=2)
            with self.assertRaisesRegex(ModelError, "repair"):
                await self.store.acquire_ready(self.full.model_id, self.full.weight_digest)
        finally:
            proceed.set()
            await removal
        self.assertFalse(path.exists())

        path.write_bytes(self.full_bytes)
        inventory = await self.store.inventory()
        self.assertEqual(inventory["graphs"][0]["state"], "ready")
        wrong = self.root / "wrong"
        wrong.write_bytes(b"x" * self.full.byte_length)
        wrong.replace(path)
        with self.assertRaisesRegex(ModelError, "repair"):
            await self.store.acquire_ready(self.full.model_id, self.full.weight_digest)
        inventory = await self.store.inventory()
        self.assertEqual(inventory["graphs"][0]["state"], "unusable")
