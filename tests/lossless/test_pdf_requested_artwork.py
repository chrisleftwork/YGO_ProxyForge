"""The retained native PDF route must not silently print missing requested artwork."""
from __future__ import annotations

import base64
import io
import re
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

from _support import fixture_models
from server import main, renderer


class PdfRequestedArtworkTest(unittest.TestCase):
    def setUp(self):
        self.cache = tempfile.TemporaryDirectory()
        self.addCleanup(self.cache.cleanup)
        self.enterContext(patch.object(renderer, "ARTWORK_CACHE_DIR", Path(self.cache.name)))
        image = Image.new("RGB", (64, 64), (20, 180, 95))
        data = io.BytesIO()
        image.save(data, format="PNG")
        self.art = data.getvalue()
        self.model = {**fixture_models()[0], "artworkUrl": "", "artworkFallbackUrl": ""}

    def payload(self, model, job=False):
        item = {"model": model, "qty": 2}
        payload = {"items": [item], "options": {"bleed": False}}
        if job:
            item["copyIds"] = ["A", "B"]
            payload["job"] = {"v": 1, "jobId": "job1", "attempt": 3}
        return payload

    def export(self, model, sources, job=False):
        class Reply:
            def __init__(self, content):
                self.content = content
            def raise_for_status(self):
                pass

        def get(url, timeout):
            if url not in sources:
                raise OSError("offline")
            return Reply(sources[url])

        with patch.object(renderer._HTTP_SESSION, "get", side_effect=get) as fetch:
            response = main.api_export_pdf(self.payload(model, job))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.media_type, "application/pdf")
            # Compare the actual full-size JPEG embedded in the delivered PDF.
            match = re.search(rb"/Filter \[ /ASCII85Decode /DCTDecode \].*?/Subtype /Image.*?stream\n(.*?)endstream", response.body, re.S)
            self.assertIsNotNone(match)
            jpeg = base64.a85decode(match.group(1).strip(), adobe=True)
            with Image.open(io.BytesIO(jpeg)) as image:
                pixels = image.convert("RGB").tobytes()
            return pixels, [call.args[0] for call in fetch.call_args_list]

    def test_primary_fallback_embedded_and_intentional_blank_in_delivered_pdf(self):
        primary = "https://example.invalid/primary?token=private"
        fallback = "https://example.invalid/fallback"
        model = {**self.model, "artworkUrl": primary, "artworkFallbackUrl": fallback}
        good, calls = self.export(model, {primary: self.art})
        self.assertEqual(calls, [primary])
        # Avoid the cache: this attempt must exercise failed primary then fallback.
        for path in Path(self.cache.name).iterdir():
            path.unlink()
        recovered, calls = self.export(model, {fallback: self.art})
        self.assertEqual(calls, [primary, fallback])
        embedded = "data:image/png;base64," + base64.b64encode(self.art).decode()
        local, calls = self.export({**self.model, "artworkUrl": embedded}, {}, job=True)
        blank, calls_blank = self.export(self.model, {})
        self.assertEqual(calls, [])
        self.assertEqual(calls_blank, [])
        self.assertEqual(good, recovered)
        self.assertEqual(good, local)
        self.assertNotEqual(good, blank)

    def test_failed_sources_report_named_items_and_no_pdf_then_retry(self):
        primary = "https://example.invalid/primary?token=private"
        fallback = "https://example.invalid/fallback?token=private"
        model = {**self.model, "artworkUrl": primary, "artworkFallbackUrl": fallback}
        with patch.object(renderer._HTTP_SESSION, "get", side_effect=OSError("offline")) as fetch:
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(self.payload(model, job=True))
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.detail, {
            "code": "artwork_unavailable",
            "message": "Requested artwork could not be loaded for one or more cards.",
            "issues": [{"itemIndex": 0, "name": "Effect Monster", "quantity": 2,
                        "reason": "unavailable", "copyIds": ["A", "B"]}],
            "jobId": "job1", "attempt": 3,
        })
        self.assertNotIn("token=private", str(caught.exception.detail))
        recovered, calls = self.export(model, {fallback: self.art}, job=True)
        self.assertEqual(calls, [primary, fallback])
        blank, _ = self.export(self.model, {})
        self.assertNotEqual(recovered, blank)

    def test_missing_entries_are_all_reported_and_identical_sources_checked_once(self):
        bad = {**self.model, "artworkUrl": "https://example.invalid/a", "artworkFallbackUrl": "https://example.invalid/b"}
        payload = {"items": [{"qty": 2, "model": bad},
                             {"qty": 1, "model": {**bad, "name": "Another card"}},
                             {"qty": 1, "model": self.model}], "options": {}}
        with patch.object(renderer._HTTP_SESSION, "get", side_effect=OSError("offline")) as fetch:
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(payload)
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.detail["issues"], [
            {"itemIndex": 0, "name": "Effect Monster", "quantity": 2, "reason": "unavailable"},
            {"itemIndex": 1, "name": "Another card", "quantity": 1, "reason": "unavailable"},
        ])

    def test_fallback_only_is_requested_artwork(self):
        fallback = "https://example.invalid/fallback"
        model = {**self.model, "artworkFallbackUrl": fallback}
        recovered, calls = self.export(model, {fallback: self.art})
        self.assertEqual(calls, [fallback])
        blank, _ = self.export(self.model, {})
        self.assertNotEqual(recovered, blank)
        for path in Path(self.cache.name).iterdir():
            path.unlink()
        with patch.object(renderer._HTTP_SESSION, "get", side_effect=OSError("offline")):
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(self.payload(model))
        self.assertEqual(caught.exception.detail["code"], "artwork_unavailable")

    def test_selected_embedded_fallback_uses_job_photo_validation(self):
        encoded = base64.b64encode(self.art).decode()
        mislabeled = "data:image/jpeg;base64," + encoded
        model = {**self.model, "artworkFallbackUrl": mislabeled}
        with patch.object(renderer._HTTP_SESSION, "get") as fetch:
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(self.payload(model, job=True))
        self.assertEqual(caught.exception.status_code, 400)
        self.assertEqual(caught.exception.detail, "The photo of a card could not be read.")
        fetch.assert_not_called()

        primary = "https://example.invalid/unavailable"
        embedded = "data:image/png;base64," + encoded
        model = {**self.model, "artworkUrl": primary, "artworkFallbackUrl": embedded}
        recovered, calls = self.export(model, {}, job=True)
        direct, direct_calls = self.export({**self.model, "artworkUrl": embedded}, {}, job=True)
        self.assertEqual(calls, [primary])
        self.assertEqual(direct_calls, [])
        self.assertEqual(recovered, direct)

    def test_unused_invalid_fallback_and_blob_selection(self):
        primary = "https://example.invalid/good"
        invalid = "data:image/jpeg;base64," + base64.b64encode(self.art).decode()
        good, calls = self.export({**self.model, "artworkUrl": primary, "artworkFallbackUrl": invalid},
                                  {primary: self.art}, job=True)
        self.assertEqual(calls, [primary])
        direct, _ = self.export({**self.model, "artworkUrl": primary}, {primary: self.art}, job=True)
        self.assertEqual(good, direct)
        model = {**self.model, "artworkFallbackUrl": "blob:unavailable"}
        with patch.object(renderer._HTTP_SESSION, "get") as fetch:
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(self.payload(model, job=True))
            self.assertEqual(caught.exception.status_code, 400)
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(self.payload(model))
            self.assertEqual(caught.exception.detail["code"], "artwork_unavailable")
        fetch.assert_not_called()

    def test_distinct_failed_sources_use_at_most_six_workers_and_keep_item_order(self):
        barrier = threading.Barrier(6)
        lock = threading.Lock()
        state = {"started": 0, "active": 0, "peak": 0}

        def fail(url, timeout):
            with lock:
                state["started"] += 1
                ordinal = state["started"]
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
            try:
                if ordinal <= 6:
                    barrier.wait(timeout=5)
                raise OSError("offline")
            finally:
                with lock:
                    state["active"] -= 1

        payload = {"items": [{"qty": 1, "model": {**self.model, "artworkUrl": f"https://example.invalid/{i}"}}
                             for i in range(8)], "options": {}}
        with patch.object(renderer._HTTP_SESSION, "get", side_effect=fail):
            with self.assertRaises(HTTPException) as caught:
                main.api_export_pdf(payload)
        self.assertEqual((state["started"], state["peak"]), (8, 6))
        self.assertEqual([issue["itemIndex"] for issue in caught.exception.detail["issues"]], list(range(8)))


if __name__ == "__main__":
    unittest.main()
