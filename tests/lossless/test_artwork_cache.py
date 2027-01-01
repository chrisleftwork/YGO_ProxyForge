"""Local artwork cache path selection and failures without live providers."""
from __future__ import annotations

import base64
import errno
import hashlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from textwrap import dedent
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from _support import REPO, fixture_models
from server import config, main, renderer


class ArtworkCacheConfigTest(unittest.TestCase):
    def test_macos_and_linux_use_the_user_cache(self):
        home = Path(tempfile.gettempdir()) / "Example Home"
        xdg = home / "xdg"
        for platform, env, expected in [
            ("darwin", {"XDG_CACHE_HOME": str(xdg)}, home / "Library/Caches/ProxyForge/artworks"),
            ("linux", {"XDG_CACHE_HOME": str(xdg), "HOME": ""}, xdg / "ProxyForge/artworks"),
            ("linux", {"XDG_CACHE_HOME": "relative"}, home / ".cache/ProxyForge/artworks"),
            ("linux", {}, home / ".cache/ProxyForge/artworks"),
        ]:
            with self.subTest(platform=platform, env=env), patch.object(config.sys, "platform", platform), \
                    patch.dict(os.environ, env, clear=True), patch.object(Path, "home", return_value=home):
                self.assertEqual(config._artwork_cache_dir(), expected)

    def test_windows_uses_only_absolute_localappdata(self):
        local = r"C:\Users\Example User\AppData\Local"
        expected = PureWindowsPath(local, "ProxyForge", "Cache", "artworks")
        with patch.object(config.sys, "platform", "win32"), patch.object(config, "Path", PureWindowsPath):
            for value in (local, r"C:relative", r"\rooted-without-drive", "", None):
                with self.subTest(value=value), patch.dict(os.environ, {}, clear=True):
                    if value is not None:
                        os.environ["LOCALAPPDATA"] = value
                    self.assertEqual(config._artwork_cache_dir(), expected if value == local else None)

    def test_override_takes_precedence_and_invalid_override_disables_cache(self):
        absolute = Path(tempfile.gettempdir()) / "External Drive" / "Cache"
        for value in (str(absolute), "relative", "~/cache", ""):
            with self.subTest(value=value), patch.dict(os.environ, {"PROXYFORGE_CACHE_DIR": value}, clear=True), \
                    patch.object(Path, "home", side_effect=AssertionError("override must take precedence")):
                self.assertEqual(config._artwork_cache_dir(), absolute / "artworks" if value == str(absolute) else None)

    def test_missing_home_disables_cache(self):
        with patch.object(config.sys, "platform", "linux"), patch.dict(os.environ, {}, clear=True), \
                patch.object(Path, "home", side_effect=RuntimeError("home unavailable")):
            self.assertIsNone(config._artwork_cache_dir())

    def test_empty_or_root_home_disables_cache(self):
        home = Path(tempfile.gettempdir()) / "Example Home"
        root = Path(home.anchor)
        for platform in ("darwin", "linux"):
            for configured, resolved in [("", home), (str(root), root)]:
                with self.subTest(platform=platform, home=configured), \
                        patch.object(config.sys, "platform", platform), \
                        patch.dict(os.environ, {"HOME": configured}, clear=True), \
                        patch.object(Path, "home", return_value=resolved):
                    self.assertIsNone(config._artwork_cache_dir())

    def test_frozen_server_loads_when_no_directory_can_be_created(self):
        with tempfile.TemporaryDirectory() as root:
            probe = dedent("""\
                import errno
                import os
                import sys
                from pathlib import Path
                from unittest.mock import patch

                sys.frozen = True
                sys._MEIPASS = sys.argv[1]
                sys.executable = str(Path(sys.argv[1]) / 'ProxyForge')
                denied = PermissionError(errno.EACCES, 'read-only')
                user_cache = str(Path(sys.argv[1]) / 'user')
                storage_env = dict(HOME=user_cache, LOCALAPPDATA=user_cache, XDG_CACHE_HOME=user_cache)
                with patch.dict(os.environ, storage_env), patch.object(Path, 'mkdir', side_effect=denied) as mkdir:
                    os.environ.pop('PROXYFORGE_CACHE_DIR', None)
                    from run_local import app
                    from server import config
                    assert config.CLIENT_DIR == Path(sys._MEIPASS)
                    assert config.ASSETS_DIR == config.CLIENT_DIR / 'assets'
                    assert config.ARTWORK_CACHE_DIR.is_relative_to(user_cache)
                    health = next(route.endpoint for route in app.routes if route.path == '/api/health')
                    assert health()['status'] == 'ok'
                    mkdir.assert_not_called()
                """)
            result = subprocess.run([sys.executable, "-c", probe, root], cwd=REPO, capture_output=True,
                                    text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)


class ArtworkCacheRenderTest(unittest.TestCase):
    primary = "https://example.invalid/selected?token=private"
    fallback = "https://example.invalid/fallback"

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = root / "artworks"
        self.enterContext(patch.object(renderer, "ARTWORK_CACHE_DIR", self.cache))
        self.enterContext(patch.object(renderer, "_artwork_cache_warned", False))
        self.model = fixture_models()[0]
        self.raw = base64.b64decode(self.model["artworkUrl"].split(",", 1)[1])
        self.fetch = self.enterContext(patch.object(renderer._HTTP_SESSION, "get"))
        self.fetch.return_value.content = self.raw

    def cache_entry(self, url):
        return self.cache / (hashlib.sha256(url.encode()).hexdigest() + ".img")

    def test_embedded_artwork_creates_no_cache(self):
        with renderer.load_artwork_image(self.model["artworkUrl"]) as image:
            self.assertEqual(image.mode, "RGBA")
        self.assertFalse(self.cache.exists())
        self.fetch.assert_not_called()

    def test_invalid_download_creates_no_cache(self):
        self.fetch.return_value.content = b"not an image"
        self.assertIsNone(renderer.load_artwork_image(self.primary))
        self.assertFalse(self.cache.exists())

    def test_valid_download_is_atomically_published_and_reused_offline(self):
        cache_entry = self.cache_entry(self.primary)
        replace = Path.replace

        def replace_complete_image(temporary, destination):
            self.assertEqual(destination, cache_entry)
            self.assertEqual(temporary.parent, destination.parent)
            self.assertFalse(destination.exists())
            self.assertEqual(temporary.read_bytes(), self.raw)
            return replace(temporary, destination)

        self.assertFalse(self.cache.exists())
        with patch.object(Path, "replace", replace_complete_image):
            with renderer.load_artwork_image(self.primary) as downloaded:
                first = downloaded.tobytes()
        self.assertEqual(list(self.cache.iterdir()), [cache_entry])
        self.fetch.reset_mock(side_effect=True)
        self.fetch.side_effect = OSError("offline")
        with renderer.load_artwork_image(self.primary) as cached:
            self.assertEqual(cached.tobytes(), first)
        self.fetch.assert_not_called()

    def test_corrupt_cache_can_recover_and_invalid_download_is_never_written(self):
        self.cache.mkdir()
        primary_entry = self.cache_entry(self.primary)
        primary_entry.write_bytes(b"corrupt entry")

        def get(url, timeout):
            raw = b"not an image" if url == self.primary else self.raw
            return SimpleNamespace(content=raw, raise_for_status=lambda: None)

        self.fetch.side_effect = get
        with renderer.load_artwork_image(self.primary, self.fallback) as image:
            self.assertEqual(image.mode, "RGBA")
        self.assertEqual(primary_entry.read_bytes(), b"corrupt entry")
        self.assertEqual(self.cache_entry(self.fallback).read_bytes(), self.raw)
        self.fetch.side_effect = None
        with renderer.load_artwork_image(self.primary) as image:
            self.assertEqual(image.mode, "RGBA")
        self.assertEqual(primary_entry.read_bytes(), self.raw)

    def test_read_and_write_denials_render_same_card_and_warn_once(self):
        reference = main.api_render_card({"model": self.model})
        payload = {"model": {**self.model, "artworkUrl": self.primary, "artworkFallbackUrl": self.fallback}}
        error = PermissionError(errno.EACCES, "denied", self.primary)
        read_bytes, mkdir = Path.read_bytes, Path.mkdir

        def deny_cache_read(path):
            if path.parent == self.cache:
                raise error
            return read_bytes(path)

        def deny_cache_write(path, *args, **kwargs):
            if path == self.cache:
                raise error
            return mkdir(path, *args, **kwargs)

        with patch.object(Path, "read_bytes", deny_cache_read), patch.object(Path, "mkdir", deny_cache_write), \
                self.assertLogs(renderer._LOG, "WARNING") as log:
            for _ in range(2):
                result = main.api_render_card(payload)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.body, reference.body)
        self.assertEqual([call.args[0] for call in self.fetch.call_args_list], [self.primary, self.primary])
        self.assertEqual(len(log.output), 1)
        self.assertIn("PROXYFORGE_CACHE_DIR", log.output[0])
        self.assertNotIn("token=private", log.output[0])

    def test_full_disk_cleans_partial_file_and_keeps_decoded_artwork(self):
        make_temporary = tempfile.NamedTemporaryFile

        @contextmanager
        def fail_after_partial_write(**options):
            with make_temporary(**options) as temporary:
                def write(raw):
                    temporary.write(raw[:8])
                    raise OSError(errno.ENOSPC, "disk is full")

                yield SimpleNamespace(name=temporary.name, write=write)

        with patch.object(tempfile, "NamedTemporaryFile", fail_after_partial_write), \
                self.assertLogs(renderer._LOG, "WARNING"):
            with renderer.load_artwork_image(self.primary, self.fallback) as image:
                self.assertEqual(image.mode, "RGBA")
        self.fetch.assert_called_once_with(self.primary, timeout=15)
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_failed_replace_preserves_old_entry_and_cleans_temporary(self):
        self.cache.mkdir()
        old_entry = self.cache_entry(self.primary)
        old_entry.write_bytes(b"corrupt entry")
        with patch.object(Path, "replace", side_effect=PermissionError(errno.EACCES, "denied")), \
                self.assertLogs(renderer._LOG, "WARNING"):
            with renderer.load_artwork_image(self.primary) as image:
                self.assertEqual(image.mode, "RGBA")
        self.assertEqual(list(self.cache.iterdir()), [old_entry])
        self.assertEqual(old_entry.read_bytes(), b"corrupt entry")

    def test_unusable_absolute_override_does_not_use_default(self):
        base = self.cache.with_name("file-instead-of-directory")
        base.touch()
        env = {"PROXYFORGE_CACHE_DIR": str(base), "XDG_CACHE_HOME": str(self.cache)}
        with patch.dict(os.environ, env, clear=True):
            cache_dir = config._artwork_cache_dir()
        with patch.object(renderer, "ARTWORK_CACHE_DIR", cache_dir), self.assertLogs(renderer._LOG, "WARNING"):
            with renderer.load_artwork_image(self.primary, self.fallback) as image:
                self.assertEqual(image.mode, "RGBA")
        self.fetch.assert_called_once_with(self.primary, timeout=15)
        self.assertFalse(self.cache.exists())

    def test_disabled_cache_fetches_without_touching_disk(self):
        with patch.object(renderer, "ARTWORK_CACHE_DIR", None), patch.object(Path, "read_bytes") as read, \
                patch.object(Path, "mkdir") as mkdir, self.assertLogs(renderer._LOG, "WARNING"):
            with renderer.load_artwork_image(self.primary, self.fallback) as image:
                self.assertEqual(image.mode, "RGBA")
        read.assert_not_called()
        mkdir.assert_not_called()
        self.fetch.assert_called_once_with(self.primary, timeout=15)
