"""The regular CutOut app exposes the CPU budget without opening a trial slot."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from _support import REPO, Server


CUTOUT_API = "/api/cutout/v1"


class CutoutReleaseCapacityTest(unittest.TestCase):
    def test_thread_budget_can_scale_while_release_stays_serial(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        shutil.copytree(REPO / "server", root / "server", ignore=shutil.ignore_patterns("__pycache__"))
        with patch.dict(os.environ, {
            "PROXYFORGE_CACHE_DIR": str(root / "cache"),
            "PROXYFORGE_MODELS_DIR": str(root / "models"),
        }):
            server = Server(root)
        self.addCleanup(server.stop)

        capabilities = self._capacity(server)
        visible_cpus = capabilities["visibleLogicalCPUs"]
        self.assertGreaterEqual(visible_cpus, 1)
        self.assertEqual(capabilities["maxSlots"], 1)
        self.assertEqual(capabilities["slots"], 1)
        self.assertGreaterEqual(capabilities["inferenceThreads"], 1)
        self.assertLessEqual(capabilities["inferenceThreads"], min(4, max(1, visible_cpus - 1)))

        status, adjusted = self._configure(server, slots=1, threads=visible_cpus)
        self.assertEqual(status, 200, adjusted)
        self.assertEqual(adjusted, {
            "visibleLogicalCPUs": visible_cpus,
            "maxSlots": 1,
            "slots": 1,
            "inferenceThreads": visible_cpus,
            "threadsPerSlot": visible_cpus,
        })

        status, refused = self._configure(server, slots=2, threads=visible_cpus)
        self.assertEqual(status, 400, refused)
        self.assertEqual(refused["detail"]["code"], "invalid-capacity")
        self.assertEqual(self._capacity(server), adjusted)

    def _capacity(self, server):
        reply = server.get(f"{CUTOUT_API}/capabilities")
        self.assertEqual(reply["version"], 1)
        return reply["capacity"]

    @staticmethod
    def _configure(server, *, slots, threads):
        request = urllib.request.Request(
            f"{server.base}{CUTOUT_API}/capacity",
            method="PUT",
            data=json.dumps({"slots": slots, "inferenceThreads": threads}).encode(),
            headers={"Content-Type": "application/json", "Origin": server.base},
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as response:
            with response:
                return response.code, json.load(response)
