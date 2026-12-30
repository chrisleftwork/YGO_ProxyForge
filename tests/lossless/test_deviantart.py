"""Exercise the registered artwork lookup without contacting DeviantArt."""

import asyncio
import gzip
import io
import json
import unittest
from email.message import Message
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from server.deviantart import MAX_METADATA, MAX_REQUEST, PATH, UPSTREAM_HOST
from server.main import app


PAGE = "https://www.deviantart.com/chrisclausolas/art/Dark-Magician-%7C-Render-701617703"
MEDIA = "https://images-wixmp-abcd.wixmp.com/path/image.png?token=fixture"
PHOTO = {"type": "photo", "url": MEDIA, "width": 1, "height": 1}
ADDRESS = "127.0.0.1"
HOST = f"{ADDRESS}:8000"
HEADERS = {
    "host": HOST,
    "origin": f"http://{HOST}",
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "same-origin",
    "sec-fetch-dest": "empty",
    "content-type": "application/json",
}


class ProviderReply(io.BytesIO):
    def __init__(self, body, status=200, content_type="application/json", length=None, encoding=None):
        super().__init__(body)
        self.status = status
        self.length = length
        self.headers = Message()
        self.headers["Content-Type"] = content_type
        if encoding:
            self.headers["Content-Encoding"] = encoding


async def post(body, headers=None, query=b""):
    scope = {
        "type": "http", "method": "POST", "scheme": "http", "http_version": "1.1",
        "path": PATH, "raw_path": PATH.encode(), "query_string": query, "root_path": "",
        "client": (ADDRESS, 55000), "server": (ADDRESS, 8000),
        "headers": [(key.encode(), value.encode()) for key, value in (headers or HEADERS).items()],
    }
    events = []

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(event):
        events.append(event)

    await app(scope, receive, send)
    status = events[0]["status"]
    response = b"".join(event["body"] for event in events if event["type"] == "http.response.body")
    return status, json.loads(response)


class DeviantArtTest(unittest.TestCase):
    def test_registered_route_returns_only_validated_metadata(self):
        with patch("server.deviantart.HTTPSConnection") as upstream:
            connection = upstream.return_value
            body = gzip.compress(json.dumps({
                **PHOTO, "thumbnail_url": "https://example.invalid/thumbnail.png", "author_name": "Artist",
            }).encode())
            connection.getresponse.return_value = ProviderReply(body, length=len(body), encoding="gzip")
            status, response = asyncio.run(post(json.dumps({"url": PAGE}).encode()))
            self.assertEqual((status, response), (200, PHOTO))
            upstream.assert_called_once()
            self.assertEqual(upstream.call_args.args, (UPSTREAM_HOST,))
            self.assertTrue(upstream.call_args.kwargs["context"].check_hostname)
            connection.request.assert_called_once()
            method, target = connection.request.call_args.args
            self.assertEqual(method, "GET")
            self.assertEqual(urlsplit(target).path, "/oembed")
            self.assertEqual(parse_qs(urlsplit(target).query), {"url": [PAGE], "format": ["json"]})
            self.assertEqual(connection.request.call_args.kwargs["headers"], {
                "Accept": "application/json", "Accept-Encoding": "gzip", "User-Agent": "YGO-ProxyForge-Local/1.0",
            })
            connection.close.assert_called_once()

    def test_rejected_origins_and_requests_never_contact_upstream(self):
        valid = json.dumps({"url": PAGE}).encode()
        cases = [
            (valid, {**HEADERS, "origin": "https://example.invalid", "sec-fetch-site": "cross-site"}, b"", 403),
            (valid, {**HEADERS, "host": "example.invalid", "origin": "http://example.invalid"}, b"", 403),
            (valid, {**HEADERS, "origin": "null"}, b"", 403),
            (valid, HEADERS, b"callback=fixture", 403),
            (b"x" * (MAX_REQUEST + 1), HEADERS, b"", 413),
            (b'{"url":"a","url":"b"}', HEADERS, b"", 400),
        ]
        cases += [
            (json.dumps({"url": page}).encode(), HEADERS, b"", 400)
            for page in (
                "https://not-deviantart.com/Example/art/Work-1",
                "https://www.deviantart.com.evil.invalid/Example/art/Work-1",
                "https://www.deviantart.com@evil.invalid/Example/art/Work-1",
                "https://backend.deviantart.com/art/Work-1",
                "https://www.deviantart.com/Example/gallery",
                "https://www.deviantart.com/Example/art/Work-%2f-1",
                "https://www.deviantart.com/Example/art/Work-%5C-1",
                "https://www.deviantart.com/Example/art/Work-%252f-1",
                "https://www.deviantart.com/Example/art/Work-%00-1",
                "https://www.deviantart.com/Example/art/Work-%ff-1",
                "https://www.deviantart.com/Example/art/%2e%2e/Work-1",
                "https://fav.me/a1",
                PAGE + "?token=fixture",
            )
        ]
        with patch("server.deviantart.HTTPSConnection") as upstream:
            for body, headers, query, expected in cases:
                with self.subTest(body=body[:110], headers=headers, query=query):
                    status, response = asyncio.run(post(body, headers, query))
                    self.assertEqual(status, expected)
                    self.assertIn(response["detail"]["reason"], {"page", "unknown"})
                    self.assertNotIn("token", str(response))
            upstream.assert_not_called()

    def test_upstream_failures_are_sanitized(self):
        cases = [
            (ProviderReply(b"", status=302), 422, "redirect"),
            (ProviderReply(b"fixture", status=429), 429, "rate"),
            (ProviderReply(b"fixture", status=404), 404, "not-found"),
            (ProviderReply(b"fixture", status=403), 403, "refused"),
            (ProviderReply(b"fixture", status=500), 502, "server"),
            (ProviderReply(b"fixture", content_type="text/html"), 422, "no-image"),
            (ProviderReply(b"x" * (MAX_METADATA + 1)), 422, "no-image"),
            (ProviderReply(gzip.compress(b"x" * (MAX_METADATA + 1)), encoding="gzip"), 422, "no-image"),
            (ProviderReply(gzip.compress(json.dumps(PHOTO).encode())[:-1], encoding="gzip"), 422, "no-image"),
            (ProviderReply(json.dumps(PHOTO).encode(), encoding="br"), 422, "no-image"),
            (ProviderReply(b"", length=MAX_METADATA + 1), 422, "no-image"),
            (ProviderReply(json.dumps({**PHOTO, "url": "https://example.invalid/fixture"}).encode()), 422, "no-image"),
            (ProviderReply(json.dumps({**PHOTO, "width": True}).encode()), 422, "no-image"),
        ]
        for reply, status, reason in cases:
            with self.subTest(status=status, reason=reason), patch("server.deviantart.HTTPSConnection") as upstream:
                upstream.return_value.getresponse.return_value = reply
                actual = asyncio.run(post(json.dumps({"url": PAGE}).encode()))
                self.assertEqual(actual, (status, {"detail": {"reason": reason}}))
                upstream.return_value.request.assert_called_once()
                upstream.return_value.close.assert_called_once()
