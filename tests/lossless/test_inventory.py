"""The Python lossless inventory, path rule and availability check (server/config.py).

    .venv/bin/python -m unittest discover -s tests/lossless
"""
from __future__ import annotations

import os
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from _support import REPO, git, symlink_or_skip, tracked_lossless_paths

from server import config
from server.config import (
    ASSET_MODES,
    BACK_FILES,
    AssetModeError,
    lossless_asset_paths,
    lossless_assets_available,
    normalize_asset_mode,
    resolve_asset_path,
)


LOSSLESS_PATH_COUNT = 401


class InventoryTest(unittest.TestCase):
    def test_equals_tracked_set(self):
        paths = lossless_asset_paths()
        self.assertEqual(len(paths), LOSSLESS_PATH_COUNT)
        self.assertEqual(len(set(paths)), LOSSLESS_PATH_COUNT, "no path twice")
        self.assertEqual(set(paths), tracked_lossless_paths())
        for path in paths:
            self.assertTrue((REPO / "assets" / path).is_file(), path)

    def test_equals_present_lossless_files(self):
        listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "assets/lossless *")
        present = [
            path.removeprefix("assets/")
            for path in listed.split("\0")
            if path and (REPO / path).is_file()
        ]
        self.assertCountEqual(lossless_asset_paths(), present)

    def test_counts_by_kind(self):
        paths = lossless_asset_paths()
        link = [p for p in paths if p.startswith("lossless frames/link frames/")]
        self.assertEqual(len(link), 257)
        base = "lossless frames/link frames/Card-link-base.webp"
        protected_base = "lossless frames/link frames/Card-link-protected-base.webp"
        self.assertIn(base, link)
        self.assertIn(protected_base, link)
        combinations = [p for p in link if p not in (base, protected_base)]
        self.assertEqual(len(combinations), 255)
        self.assertEqual(Counter(p.split("/")[2] for p in combinations),
                         {f"link-{n}": c for n, c in zip(range(1, 9), (8, 28, 56, 70, 56, 28, 8, 1))})
        self.assertEqual(sum(p.startswith("lossless frames/") for p in paths) - len(link), 65)
        self.assertEqual(sum(p.startswith("lossless attributes/") for p in paths), 15)
        self.assertEqual(sum(p.startswith("lossless icons/") for p in paths), 63)
        self.assertEqual([p for p in paths if p.startswith("lossless backs/")],
                         ["lossless backs/Back_card_yugioh_OG.webp"])


class PathRuleTest(unittest.TestCase):
    def test_modes(self):
        self.assertEqual(ASSET_MODES, ("standard", "lossless"))
        self.assertEqual(normalize_asset_mode(None), "standard")
        self.assertEqual(normalize_asset_mode("standard"), "standard")
        self.assertEqual(normalize_asset_mode("lossless"), "lossless")
        for bad in ("", "Lossless", "hi-fi", "Hi-Fi", 1, True, [], {}):
            with self.assertRaises(AssetModeError, msg=repr(bad)):
                normalize_asset_mode(bad)
        self.assertTrue(issubclass(AssetModeError, ValueError))

    def test_eligible_paths(self):
        cases = {
            "frames/link frames/link-2/Card-link-BL-BR.webp": "lossless frames/link frames/link-2/Card-link-BL-BR.webp",
            "frames/Card-effect.webp": "lossless frames/Card-effect.webp",
            "attributes/Dark_cn.webp": "lossless attributes/Dark_cn.webp",
            "icons/Level1_Star.png": "lossless icons/Level1_Star.png",
            BACK_FILES["og"]: "lossless backs/Back_card_yugioh_OG.webp",
        }
        for rel, want in cases.items():
            self.assertEqual(resolve_asset_path(rel, "lossless"), want)
            self.assertEqual(resolve_asset_path(rel, "standard"), rel)
            self.assertEqual(resolve_asset_path(rel, None), rel)

    def test_shared_paths_unchanged(self):
        shared = [rel for key, rel in BACK_FILES.items() if key != "og"]
        shared += ["LogoDark.png", "fonts/card-title.ttf", "backs/thumbs/og.webp", "framesx/a.webp", "x/frames/a.webp"]
        for rel in shared:
            self.assertEqual(resolve_asset_path(rel, "lossless"), rel)

    def test_unknown_mode_raises(self):
        with self.assertRaises(AssetModeError):
            resolve_asset_path("frames/Card-effect.webp", "bogus")


class AvailabilityTest(unittest.TestCase):
    """lossless_assets_available against stub trees (one-byte files with the expected names)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "assets"
        for rel in lossless_asset_paths():
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"x")

    def tearDown(self):
        self._tmp.cleanup()

    def test_real_assets_dir(self):
        self.assertEqual(config.ASSETS_DIR, REPO / "assets")
        self.assertTrue(lossless_assets_available())

    def test_complete(self):
        self.assertTrue(lossless_assets_available(self.root))

    def test_no_pack(self):
        self.assertFalse(lossless_assets_available(Path(self._tmp.name) / "missing"))
        empty = Path(self._tmp.name) / "empty"
        empty.mkdir()
        self.assertFalse(lossless_assets_available(empty))

    def _assert_breaks(self, rel, how):
        p = self.root / rel
        if how == "remove":
            p.unlink()
        elif how == "empty":
            p.write_bytes(b"")
        elif how == "dir":
            p.unlink()
            p.mkdir()
        self.assertFalse(lossless_assets_available(self.root), f"{how} {rel}")

    def test_missing_nested_link_file(self):
        self._assert_breaks("lossless frames/link frames/link-5/Card-link-TL-T-L-BL-BR.webp", "remove")

    def test_missing_star_png(self):
        self._assert_breaks("lossless icons/Rank1_Star.png", "remove")

    def test_missing_og_back(self):
        self._assert_breaks("lossless backs/Back_card_yugioh_OG.webp", "remove")

    def test_empty_file(self):
        self._assert_breaks("lossless attributes/Divine_cn.webp", "empty")

    def test_directory_in_place_of_file(self):
        self._assert_breaks("lossless frames/Card-skill.webp", "dir")

    def test_missing_directory(self):
        d = self.root / "lossless attributes"
        for f in d.iterdir():
            f.unlink()
        d.rmdir()
        self.assertFalse(lossless_assets_available(self.root))

    def test_wrong_name_same_count(self):
        p = self.root / "lossless frames/Card-pendulum-xyz.webp"
        p.rename(p.with_name("Card-pendulum-xyz.png"))
        self.assertEqual(sum(1 for _ in self.root.rglob("*") if _.is_file()), LOSSLESS_PATH_COUNT)
        self.assertFalse(lossless_assets_available(self.root))

    def test_symlinked_file_counts(self):
        target = Path(self._tmp.name) / "elsewhere.webp"
        target.write_bytes(b"data")
        p = self.root / "lossless icons/Equip.webp"
        p.unlink()
        symlink_or_skip(p, target)  # symlink capability, checked apart from the permission case below
        self.assertTrue(lossless_assets_available(self.root))
        target.unlink()
        self.assertFalse(lossless_assets_available(self.root), "dangling symlink")

    def test_unreadable_directory(self):
        # Needs POSIX permission bits that deny a listing. Decided here, not in a decorator, so the
        # module still imports where os.geteuid does not exist; and by trying the listing, so root
        # (or any account that reads a mode-0 directory anyway) skips only this case.
        if os.name != "posix":
            self.skipTest("directory permission bits do not deny listing on this platform")
        d = self.root / "lossless icons"
        d.chmod(0)
        try:
            try:
                os.listdir(d)
            except PermissionError:
                pass
            else:
                self.skipTest("this account reads a mode-0 directory (root or equivalent)")
            self.assertFalse(lossless_assets_available(self.root))
        finally:
            d.chmod(0o755)


if __name__ == "__main__":
    unittest.main()
