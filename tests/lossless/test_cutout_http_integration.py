"""Exercise the local CutOut routers together without models or an external network."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from PIL import Image

ORIGIN = "http://127.0.0.1:8765"
PREFIX = "/api/cutout/v1"
SIZE = (3, 2)
PIXELS = [(223, 42, 91, 0), (10, 70, 211, 129), (50, 88, 201, 255),
          (248, 19, 8, 255), (9, 11, 23, 128), (11, 186, 93, 1)]
GRAPHS = {"birefnet-full-fp16", "birefnet-lite-fp32", "toonout-fp16", "toonout-fp32"}


async def request(app, path, *, method="GET", origin=ORIGIN, content_type=None, body=b"", extra=()):
    # Send through the entire ASGI app, including the origin middleware and router order.
    headers = [(b"host", b"127.0.0.1:8765"), (b"origin", origin.encode()),
               (b"sec-fetch-site", b"same-origin" if origin == ORIGIN else b"cross-site")]
    if content_type:
        headers += [(b"content-type", content_type.encode()), (b"content-length", str(len(body)).encode())]
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1", "method": method, "scheme": "http", "path": path,
        "raw_path": path.encode(), "root_path": "", "query_string": b"", "headers": [*headers, *extra],
        "client": ("127.0.0.1", 52025), "server": ("127.0.0.1", 8765),
    }
    messages = []
    delivered = False

    async def receive():
        nonlocal delivered
        if delivered:
            return await asyncio.Future()
        delivered = True
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message):
        messages.append(message)

    await asyncio.wait_for(app(scope, receive, send), 5)
    head, *writes = messages
    return head["status"], dict(head["headers"]), b"".join(write.get("body", b"") for write in writes)


def png_request(planes):
    with Image.new("RGBA", SIZE) as image, io.BytesIO() as output:
        image.putdata(PIXELS)
        image.save(output, format="PNG")
        original = output.getvalue()
    meta = {
        "original": {"attachmentId": "sha256:" + hashlib.sha256(original).hexdigest(),
                     "mime": "image/png", "byteLength": len(original), "width": SIZE[0], "height": SIZE[1]},
        "items": [{"name": "first", "roles": ["foreground", "background", "mask"]},
                  {"name": "second", "roles": ["mask"]}],
        "container": "zip",
    }
    boundary = b"pf-cutout-http-integration"
    parts = [(b'name="meta"', None, json.dumps(meta).encode()),
             (b'name="original"; filename="source.png"', b"image/png", original)]
    parts += [(b'name="mask"; filename="plane.l8"', b"application/octet-stream", plane) for plane in planes]
    body = []
    for label, mime, contents in parts:
        body.extend((b"--" + boundary, b"Content-Disposition: form-data; " + label))
        if mime:
            body.append(b"Content-Type: " + mime)
        body.extend((b"", contents))
    body.extend((b"--" + boundary + b"--", b""))
    return "multipart/form-data; boundary=" + boundary.decode(), b"\r\n".join(body)


class CutoutHttpIntegrationTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory(prefix="pf-cutout-http-"))
        from server import main
        self.enterContext(patch.object(main._cutout_models, "root", Path(root) / "models"))
        self.enterContext(patch.object(main._cutout_models, "_checks", {}))
        self.enterContext(patch.object(main._cutout_models, "runtime_status", return_value={
            "available": False, "reason": "The optional CutOut CPU runtime is not installed.",
        }))
        self.app = main.app

    async def test_empty_model_inventory_and_png_route_coexist(self):
        status, _, body = await request(self.app, PREFIX + "/capabilities")
        self.assertEqual(status, 200, body[:200])
        capabilities = json.loads(body)
        self.assertEqual(capabilities["version"], 1)
        self.assertIs(capabilities["runtime"]["available"], False)
        self.assertEqual(capabilities["capacity"]["slots"], 1)

        status, _, body = await request(self.app, PREFIX + "/models")
        self.assertEqual(status, 200, body[:200])
        graphs = json.loads(body)["graphs"]
        self.assertEqual({graph["pin"]["modelId"] for graph in graphs}, GRAPHS)
        self.assertEqual(len(graphs), 4)
        self.assertEqual({graph["state"] for graph in graphs}, {"missing"})

        first = bytes([255, 128, 128, 0, 1, 255])
        second = bytes([0, 2, 0, 100, 254, 0])
        content_type, form = png_request([first, second])
        status, headers, body = await request(self.app, PREFIX + "/png", method="POST",
                                              content_type=content_type, body=form)
        self.assertEqual(status, 200, body[:200])
        self.assertEqual(headers[b"content-type"], b"application/zip")
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            self.assertEqual(archive.namelist(), ["first-foreground.png", "first-background.png",
                                                 "first-mask.png", "second-mask.png"])
            selected_alpha = [(rgba[3] * mask + 127) // 255 for rgba, mask in zip(PIXELS, first)]
            for role in ("foreground", "background"):
                with Image.open(io.BytesIO(archive.read(f"first-{role}.png"))) as image:
                    self.assertEqual((image.mode, image.size), ("RGBA", SIZE))
                    expected_pixels = [(*rgba[:3], alpha if role == "foreground" else rgba[3] - alpha)
                                       for rgba, alpha in zip(PIXELS, selected_alpha)]
                    self.assertEqual(image.tobytes(), bytes(channel for pixel in expected_pixels for channel in pixel))
            for name, plane in (("first", first), ("second", second)):
                with Image.open(io.BytesIO(archive.read(f"{name}-mask.png"))) as image:
                    self.assertEqual((image.mode, image.size), ("L", SIZE))
                    self.assertEqual(image.tobytes(), plane)

    async def test_foreign_origin_cannot_export_or_get_cors_permission(self):
        content_type, form = png_request([bytes(6), bytes(6)])
        foreign = "https://example.invalid"
        path = PREFIX + "/png"
        status, _, body = await request(self.app, path, method="POST", origin=foreign,
                                        content_type=content_type, body=form)
        self.assertEqual(status, 403, body[:200])
        _, headers, _ = await request(self.app, path, method="OPTIONS", origin=foreign,
                                      extra=[(b"access-control-request-method", b"POST")])
        self.assertNotIn(b"access-control-allow-origin", headers)
