"""A stalled inference must leave HTTP responsive and retain its slot across request cancellation."""

import asyncio
import hashlib
import io
import json
import threading
import unittest
from unittest.mock import patch

import requests
from PIL import Image

from test_cutout_http_integration import ORIGIN, PREFIX, request
from server.main import app, _cutout_executor


def run_request(attempt):
    image = io.BytesIO()
    Image.new("RGB", (2, 2), "red").save(image, "PNG")
    original = image.getvalue()
    meta = {
        "attemptId": attempt,
        "original": {"attachmentId": "sha256:" + hashlib.sha256(original).hexdigest(),
                     "width": 2, "height": 2, "mime": "image/png", "byteLength": len(original)},
        "region": {"kind": "whole"},
        "pin": {"modelId": "birefnet-lite-fp32", "recipeVersion": 1,
                "weightDigest": "76ab71c2558d9cc77f53b63724edcd2bf7a42da8eeda48abc41b3332d42e8a52"},
    }
    form = requests.Request("POST", ORIGIN + PREFIX + "/run", data={"meta": json.dumps(meta)},
                            files={"original": ("fixture.png", original, "image/png")}).prepare()
    return request(app, PREFIX + "/run", method="POST", content_type=form.headers["Content-Type"], body=form.body)


class CutoutResponsivenessTest(unittest.IsolatedAsyncioTestCase):
    async def test_health_and_admission_while_native_attempt_drains(self):
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        release = threading.Event()

        def block(attempt, _loop):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(8):
                raise AssertionError("Worker was never released")
            return bytes(4), {"attemptId": attempt.attempt_id}

        run = self.enterContext(patch("server.cutout_inference.InferenceWorker.run", side_effect=block))
        active = asyncio.create_task(run_request("first"))
        try:
            await asyncio.wait_for(started.wait(), 3)
            status, _, response = await request(app, "/api/health")
            self.assertEqual(status, 200, response)
            self.assertEqual(json.loads(response)["status"], "ok")
            self.assertFalse(active.done())
            active.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await active
            status, _, response = await run_request("second")
            self.assertEqual(status, 409, response)
            self.assertEqual(json.loads(response)["detail"]["code"], "busy")
            run.assert_called_once()
        finally:
            release.set()
            await asyncio.gather(active, return_exceptions=True)
            # The cancelled ASGI task no longer awaits its worker. Finish on this test's loop.
            await _cutout_executor._drain()
            await _cutout_executor.close_idle()
