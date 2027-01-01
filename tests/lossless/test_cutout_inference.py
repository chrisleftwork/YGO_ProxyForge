"""Verify native cutout geometry and adapter lifetime without a model download."""

import asyncio
import hashlib
import importlib.util
import io
import struct
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException, Request
from PIL import Image

from server.cutout_executor import CutoutExecutor
from server.cutout_inference import CutoutAttempt, InferenceWorker, _model_mask, read_cutout_form


SIZE = (4, 3)
PIN = {"modelId": "fake", "weightDigest": "0" * 64, "recipeVersion": 1}
SELECTED = bytes([255, 255, 0, 0] + [0] * 8)


def make_attempt(framing=None, *, fill=(80, 90, 100, 255), coverage=SELECTED):
    with Image.new("RGBA", SIZE, fill) as image, io.BytesIO() as output:
        image.putpixel((0, 0), (20, 100, 180, 0))
        image.putpixel((1, 0), (10, 200, 90, 128))
        image.save(output, "PNG")
        data = output.getvalue()
    original = {"attachmentId": "sha256:" + hashlib.sha256(data).hexdigest(), "mime": "image/png",
                "byteLength": len(data), "width": SIZE[0], "height": SIZE[1]}
    if framing is None:
        return CutoutAttempt("test", original, data, {"kind": "whole"}, None, PIN)
    mask_id = "sha256:" + hashlib.sha256(struct.pack(">II", *SIZE) + coverage).hexdigest()
    return CutoutAttempt("test", original, data, {"kind": "region", "maskId": mask_id, "framing": framing},
                         coverage, PIN)


class InferenceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.feeds = []
        self.events = []
        self.loop = asyncio.get_running_loop()
        events, feeds = self.events, self.feeds

        class FakeAdapter:
            runtime = "fake runtime"

            def __init__(self, lease, threads):
                events.append(("load", threads))

            def infer(self, rgb):
                feeds.append((rgb.size, rgb.getpixel((0, 0)), hashlib.sha256(rgb.tobytes()).hexdigest()))
                return Image.new("L", rgb.size, 173)

            def close(self):
                events.append("close")

        async def release():
            events.append("release")

        async def acquire_ready(model_id, digest):
            events.append("acquire")
            spec = SimpleNamespace(model_id=model_id, weight_digest=digest, recipe_version=1)
            return SimpleNamespace(spec=spec, release=release)

        self.enterContext(patch("server.cutout_inference.AutomaticAdapter", FakeAdapter))
        models = SimpleNamespace(acquire_ready=acquire_ready)
        self.executor = CutoutExecutor(lambda threads: InferenceWorker(models, threads), visible_logical_cpus=4)
        self.addAsyncCleanup(self.executor.shutdown)

    async def test_whole_image_preserves_hidden_rgb_and_reuses_one_session(self):
        first, cold = await self.executor.run(make_attempt(), self.loop)
        second, warm = await self.executor.run(make_attempt(), self.loop)
        self.assertEqual(first, bytes([173] * 12))
        self.assertEqual(second, first)
        self.assertEqual(self.feeds[0][:2], (SIZE, (20, 100, 180)))
        self.assertEqual(cold["provenance"], {"runtime": "fake runtime", "effectiveThreads": 3, "alignment": None})
        self.assertGreater(cold["timing"]["loadMs"], 0)
        self.assertEqual(warm["timing"]["loadMs"], 0)
        self.assertEqual(self.events, ["acquire", ("load", 3)])
        await self.executor.close_idle()
        self.assertEqual(self.events, ["acquire", ("load", 3), "close", "release"])

    async def test_regional_pixels_are_neutralized_before_framing_and_clipped_after_restore(self):
        for framing in ("canvas", "enlarge"):
            with self.subTest(framing=framing):
                first, result = await self.executor.run(make_attempt(framing), self.loop)
                second, _ = await self.executor.run(make_attempt(framing, fill=(230, 210, 190, 33)), self.loop)
                self.assertEqual(self.feeds[-2], self.feeds[-1])
                self.assertEqual(self.feeds[-1][1], (128, 128, 128))
                self.assertEqual(first, bytes([173, 173] + [0] * 10))
                self.assertEqual(second, first)
                alignment = result["provenance"]["alignment"]
                self.assertEqual(alignment["framing"], framing)
                self.assertEqual(alignment["sourceBox"], (0, 0, 4, 3) if framing == "canvas" else (-1, -1, 3, 2))

    async def test_soft_region_is_rejected_before_model_load(self):
        attempt = make_attempt("canvas", coverage=bytes([128, 255] + [0] * 10))
        with self.assertRaises(HTTPException) as refused:
            await self.executor.run(attempt, self.loop)
        self.assertEqual(refused.exception.detail["code"], "invalid-region")
        self.assertEqual(self.events, [])

    async def test_multipart_limit_applies_to_chunked_upload(self):
        chunks = iter([b'--limit\r\nContent-Disposition: form-data; name="meta"\r\n\r\n', b"x" * 200])

        async def receive():
            return {"type": "http.request", "body": next(chunks), "more_body": True}

        request = Request({"type": "http", "headers": [(b"content-type", b"multipart/form-data; boundary=limit")]},
                          receive)
        with self.assertRaises(HTTPException) as refused:
            async with read_cutout_form(request, max_body=128, max_files=2):
                self.fail("Oversized chunked upload was accepted")
        self.assertEqual(refused.exception.status_code, 413)


@unittest.skipUnless(importlib.util.find_spec("numpy"), "optional CutOut runtime not installed")
class NativeMaskMathTest(unittest.TestCase):
    def test_quantization_and_horizontal_strip_boundary_match_half_pixel_resampling(self):
        import numpy as np

        columns = np.linspace(0.0, 1.0, 1024, dtype=np.float32)
        output = np.broadcast_to(columns, (1, 1, 1024, 1024))
        width = 2053
        with _model_mask(np, output, (width, 3), "graph_sigmoid") as mask:
            expected = bytes(round(255 * min(1023, max(0, (x + 0.5) * 1024 / width - 0.5)) / 1023)
                             for x in range(width))
            self.assertEqual(mask.tobytes(), expected * 3)
        with _model_mask(np, np.zeros_like(output), (2, 2), "external_sigmoid") as mask:
            self.assertEqual(mask.tobytes(), bytes([128] * 4))
