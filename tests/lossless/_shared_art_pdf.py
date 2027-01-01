"""Serve the native app offline and inspect the JPEG fronts drawn by the two PDF writers."""
from __future__ import annotations

import base64
import io
import json
import re
import socket
import sys
import zlib
from pathlib import Path
from unittest.mock import patch

import requests
import uvicorn
from PIL import Image


def serve():
    from run_local import _BoundedHttpProtocol, _OwnedLocalServer, app

    def deny_provider(*_args, **_kwargs):
        message = "The offline native app tried to contact a provider"
        print(message, file=sys.stderr, flush=True)
        raise AssertionError(message)

    with socket.socket() as listener, patch.object(requests.Session, "request", deny_provider):
        listener.bind(("127.0.0.1", 0))
        host, port = listener.getsockname()
        config = uvicorn.Config(app, host=host, port=port, http=_BoundedHttpProtocol,
                                ws="none", log_level="warning")
        print(f"http://{host}:{port}/", flush=True)
        _OwnedLocalServer(config).run(sockets=[listener])


def stream(objects, number):
    dictionary, body = re.split(rb"\r?\nstream\r?\n", objects[number], maxsplit=1)
    length = int(re.search(rb"/Length\s+(\d+)", dictionary)[1])
    data = body[:length]
    if b"/ASCII85Decode" in dictionary:
        data = base64.a85decode(data.strip(), adobe=True)
    if b"/FlateDecode" in dictionary:
        data = zlib.decompress(data)
    return dictionary, data


def inspect_pdf(path):
    # Read these writers' simple indirect objects. Follow the page's actual Do operators in paint
    # order, so an unused or swapped image in the PDF cannot satisfy the assertion.
    pdf = path.read_bytes()
    assert pdf.startswith(b"%PDF-") and pdf.rstrip().endswith(b"%%EOF")
    objects = dict(re.findall(rb"(?ms)^(\d+) 0 obj\r?\n(.*?)\r?\nendobj\b", pdf))
    page, = [obj for obj in objects.values() if re.search(rb"/Type\s*/Page\b", obj)]
    contents = re.search(rb"/Contents\s+(\d+) 0 R", page)[1]
    resources = re.search(rb"/XObject\s*<<(.*?)>>", page, re.S)[1]
    xobjects = dict(re.findall(rb"/(\S+)\s+(\d+) 0 R", resources))
    _, operators = stream(objects, contents)
    draws = re.findall(rb"/(\S+)\s+Do\b", operators)
    assert len(draws) == 2, draws
    fronts = []
    for name in draws:
        dictionary, jpeg = stream(objects, xobjects[name])
        assert b"/Subtype /Image" in dictionary and b"/DCTDecode" in dictionary
        with Image.open(io.BytesIO(jpeg)) as image:
            assert image.size == (813, 1185), image.size
            # Three samples well inside the ordinary artwork window, clear of the frame.
            rgb = image.convert("RGB")
            fronts.append([rgb.getpixel(point) for point in ((250, 400), (406, 525), (565, 665))])
    print(json.dumps(fronts))


if __name__ == "__main__":
    if sys.argv[1] == "serve":
        serve()
    else:
        inspect_pdf(Path(sys.argv[1]))
