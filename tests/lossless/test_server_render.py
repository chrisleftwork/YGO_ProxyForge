"""Server rendering in both asset modes (server/renderer.py, server/pdf_builder.py).

    .venv/bin/python -m unittest discover -s tests/lossless -p 'test_server_*.py'
"""
from __future__ import annotations

import hashlib
import io
import tempfile
import unittest
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from _support import (
    BASELINE_REF,
    REPO,
    WATERMARK,
    baseline_available,
    extract_baseline,
    fixture_models,
    pdf_payloads,
    replace_entry,
    run_probe,
    scratch_app,
)
from PIL import Image, ImageChops, ImageDraw
from reportlab import rl_config

from server import config, renderer
from server.config import (
    AssetModeError,
    LosslessAssetsUnavailableError,
    RequiredAssetUnavailableError,
    lossless_asset_paths,
)
from server.pdf_builder import _checked_freeze, build_deck_pdf
from server.renderer import render_card_image


def _clear_caches():
    renderer._load_frame.cache_clear()
    renderer._load_rgba.cache_clear()
    renderer._load_back.cache_clear()
    renderer.get_effect_logo_image.cache_clear()


def _digest(img: Image.Image) -> str:
    return f"{img.mode}:{img.size}:{hashlib.sha256(img.tobytes()).hexdigest()}"


def _with_mode(payload: dict, mode) -> dict:
    return {**payload, "options": {**payload["options"], "assetMode": mode}}


class FittedTextTest(unittest.TestCase):
    def test_spell_trap_header_outline_is_opt_in_and_leaves_icon_unchanged(self):
        def compare(paint, icon):
            baseline = paint({})
            self.assertIsNone(ImageChops.difference(baseline, paint({"typeLine": False})).getbbox())
            diff = ImageChops.difference(baseline, paint({"typeLine": True}))
            bounds = diff.getbbox()
            self.assertIsNotNone(bounds)
            self.assertTrue(76 <= bounds[0] < bounds[2] <= 739, bounds)
            self.assertTrue(130 <= bounds[1] < bounds[3] <= 204, bounds)
            # The outline applies to the header letters and brackets; the icon remains untouched.
            self.assertIsNone(diff.crop(icon).getbbox())

        spell, trap = fixture_models()[5:7]
        for card, asset_mode in ((spell, "standard"), (trap, "lossless")):
            with self.subTest(category=card["cardCategory"], painter="ordinary"):
                def paint(outlines):
                    art = dict(mode="normal", identity=True, foreground=None, background=None, values={
                        "foreground": dict(zoom=1, dx=0, dy=0, opacity=1),
                        "frameOpacity": 1, "textOutlines": outlines,
                    })
                    return render_card_image(dict(card, art=art), asset_mode=asset_mode).convert("RGB")

                header = renderer._ST_HEADER
                close_width = renderer.get_font("type_bold", header["font_size"]).getlength("]")
                right = round(header["right_x"] - close_width - header["closing_gap"])
                left, top = right - header["icon_size"], header["icon_y"]
                compare(paint, (left, top, right, top + header["icon_size"]))

        model = dict(spell, attributeLabel=spell["attribute"],
                     frameStyle="auto", pendulumSize="large", isPendulum=False, isNormalMonster=False,
                     edition="", editionIsCustom=False, pendDesc="", descSyntax=False, pendDescSyntax=False,
                     descShrink=False, pendDescShrink=False, passcode="", setCode="", watermarkText="",
                     atk=None, pendScaleLeft=None, pendScaleRight=None, **{"def": None})
        watermark = {"mode": "none"}
        edition = renderer.resolve_edition({"choice": "none", "custom": ""}, {"choice": "none", "custom": ""})
        opacity = 0.5
        projection = renderer.plan_checked_ordinary_front(
            model, watermark, edition, renderer.ordinary_face_policy, title_plan=None, frame_opacity=opacity,
        )
        self.assertIn("frameProtection", projection["drawPlan"])
        front = _checked_freeze(dict(
            tileId="spell", editGroupId="spell", copyIds=["spell"], model=model, watermark=watermark,
            editionPlan=edition, **projection,
        ))
        image_variants = {sid: "standard" for sid in renderer.composition_sources(model, watermark, opacity)}
        pack_images = {(sid, variant): renderer.load_composition_source(sid, variant)
                       for sid, variant in image_variants.items()}
        font_bytes = {entry["assetId"]: (REPO / entry["identity"]["path"]).read_bytes()
                      for entry in projection["ordinary"]["sourceEntries"]}

        def paint_checked(outlines):
            layer = dict(zoom=1, dx=0, dy=0, opacity=1)
            art = dict(mode="overframe", foreground=None, background=None, values={
                "foreground": layer, "background": layer, "frameOpacity": opacity,
                "effectTextOutline": False, "textOutlines": outlines,
            })
            image, _, _ = renderer.paint_pdf_front(
                front, art, image_variants=image_variants, pack_images=pack_images, originals={},
                font_bytes=font_bytes, check_cancelled=lambda: None,
            )
            with image:
                return image.convert("RGB")

        with self.subTest(category="spell", painter="checked", opacity=opacity):
            # The icon's center stays unchanged even with checked font metrics.
            compare(paint_checked, (689, 157, 706, 184))

    def test_attack_and_defense_outlines_are_opt_in_and_independent(self):
        def paint(card, mode, outlines):
            art = dict(mode="normal", identity=True, foreground=None, background=None, values={
                "foreground": dict(zoom=1, dx=0, dy=0, opacity=1),
                "frameOpacity": 1,
                "textOutlines": outlines,
            })
            return render_card_image(dict(card, art=art), asset_mode=mode).convert("RGB")

        stock, _, _, link, *_ = fixture_models()
        for name, card, mode in (
            ("stock", stock, "standard"),
            ("stock", stock, "lossless"),
            ("styled", dict(stock, frameStyle="uria"), "lossless"),
            ("link", link, "standard"),
            ("styled Link", dict(link, frameStyle="uria"), "lossless"),
        ):
            with self.subTest(name=name, mode=mode):
                baseline = render_card_image(card, asset_mode=mode).convert("RGB")
                off = paint(card, mode, {"atk": False, "def": False})
                self.assertIsNone(ImageChops.difference(baseline, off).getbbox())
                for field, left, label_right, value_left, right in (
                    ("atk", 410, 503, 511, 589),
                    ("def", 589, 668, 677, 813),
                ):
                    with self.subTest(field=field):
                        difference = ImageChops.difference(baseline, paint(card, mode, {field: True}))
                        bounds = difference.getbbox()
                        if field == "def" and card["frameType"] == "link":
                            self.assertIsNone(bounds)
                            continue
                        self.assertIsNotNone(bounds)
                        self.assertTrue(left <= bounds[0] < bounds[2] <= right, bounds)
                        self.assertTrue(1075 <= bounds[1] < bounds[3] <= 1118, bounds)
                        self.assertIsNotNone(difference.crop((left, 1075, label_right, 1118)).getbbox(), "label")
                        self.assertIsNotNone(difference.crop((value_left, 1075, right, 1118)).getbbox(), "value")

    def test_fractional_fit_and_paint(self):
        pendulum = {"cardCategory": "monster", "frameType": "pendulum-effect", "isPendulum": True}
        effect = {"cardCategory": "monster", "frameType": "effect"}
        typed = {"typeLine": "[ Spellcaster / Effect ]"}
        cases = [
            (pendulum, "pendDesc", 4, 21, 4),
            (pendulum, "pendDesc", 5, 20, 4),
            (pendulum, "pendDesc", 6, 17, 4),
            (effect, "desc", 6, 24, 5),
            (pendulum | typed, "desc", 7, 15, 4),
            (effect | typed, "desc", 6, 19, 4),
        ]
        for base, key, count, size, capacity in cases:
            with self.subTest(key=key, count=count, base=base):
                model = {**base, key: "\n".join(f"Sample {i+1}" for i in range(count))}
                measured = next(row for row in renderer.measure_card_text(model) if row["key"] == key)
                self.assertEqual((measured["size"], measured["lines"], measured["lost"], measured["capacityFull"]),
                                 (size, count, 0, capacity))
                box = next(box for box in renderer._fitted_text_boxes(model) if box["key"] == key)
                actual = Image.new("RGBA", (813, 1185))
                expected = Image.new("RGBA", actual.size)
                renderer._draw_fitted_text(ImageDraw.Draw(actual), box)
                draw = ImageDraw.Draw(expected)
                font = renderer.get_font(box["font_key"], size)
                pitch = size * 1.15
                for i, line in enumerate(model[key].split("\n")):
                    renderer._draw_text(draw, (box["x"], box["y"] + round(i * pitch)),
                                        line, font, "#111111", "la")
                self.assertEqual(actual.tobytes(), expected.tobytes())

    def test_pendulum_box_sizes_keep_artwork_and_fit_with_scale_columns(self):
        model = {"name": "Fixture", "cardCategory": "monster", "frameType": "pendulum-effect",
                 "isPendulum": True, "frameStyle": "zarc", "pendScaleLeft": 2, "pendScaleRight": 9,
                 "pendDesc": "\n".join(f"Sample {i}" for i in range(6))}
        for size, art_height, text_top, scale_y, lost in (
            ("large", 533, 752, 850, 0), ("medium", 557, 775, 861, 0), ("small", 581, 806, 875, 1),
        ):
            with self.subTest(size=size):
                rendered = dict(model, pendulumSize=size)
                geometry = renderer.pendulum_geometry(size)
                self.assertEqual(geometry["art"], (48, 210, 717, art_height))
                self.assertEqual(geometry["pendDesc"], (129, text_top, 555, 872 - text_top))
                self.assertEqual(geometry["scaleBaselineY"], scale_y)
                self.assertIn(renderer.PENDULUM_PANEL_SOURCE, renderer.composition_sources(rendered))
                self.assertEqual(renderer.measure_card_text(rendered)[0]["lost"], lost)
                self.assertEqual(renderer.measure_card_text(dict(rendered, pendDescShrink=True))[0]["lost"], 0)

    def test_pendulum_panel_width_and_corner_extent_match_each_large_frame(self):
        atlas = renderer.load_composition_source(renderer.PENDULUM_PANEL_SOURCE)
        for style, bounds, opening in (("auto", (47, 766), (55, 757)), ("raviel", (39, 773), (48, 765))):
            for size_slot, size in enumerate(("large", "medium", "small")):
                with self.subTest(style=style, size=size):
                    model = {"frameType": "pendulum-effect", "frameStyle": style, "pendulumSize": size,
                             "cardCategory": "monster", "isPendulum": True, "border": "normal"}
                    plan = renderer.composition_draw_plan(model)
                    frame = renderer.load_composition_source(plan["frame"], "lossless")
                    surface = renderer._ordinary_frame_surface(frame, None, plan, model, None, atlas)
                    art = [x for x in range(30, 783) if surface.getpixel((x, 525))[3] < 128]
                    self.assertEqual((art[0], art[-1] + 1), opening)

                    style_slot = renderer.FRAME_STYLE_KEYS.index(style)
                    slots = [style_slot * 3 + size_slot]
                    finish = 8 if style == "auto" else 6
                    slots.extend((finish + offset) * 3 + size_slot for offset in range(2))
                    for slot in slots:
                        with atlas.crop((0, slot * 160, 759, (slot + 1) * 160)) as tile:
                            left, _, right, _ = tile.getchannel("A").getbbox()
                            self.assertEqual((left + 27, right + 27), bounds)
                    for slot in slots[1:]:
                        tile_y = slot * 160 + 118
                        left = [x for x in range(35, 60) if atlas.getpixel((x - 27, tile_y))[3] >= 160]
                        right = [x for x in range(753, 775) if atlas.getpixel((x - 27, tile_y))[3] >= 160]
                        self.assertEqual((left[-1] + 1, right[0]), opening)

    def test_pendulum_background_artwork_keeps_its_width_and_follows_the_active_size(self):
        model = {"frameType": "pendulum-effect", "cardCategory": "monster", "isPendulum": True}
        background = {"border": "foil", "showNameBox": True, "opacity": .42}
        for frame, x_edges, top in (("pendulum-effect", (55, 757), 212), ("raviel", (48, 765), 210)):
            for size, bottom in (("large", 737), ("medium", 759), ("small", 787)):
                with self.subTest(frame=frame, size=size):
                    plan = renderer.composition_draw_plan(dict(model, pendulumSize=size),
                        background_frame=dict(background, frame=frame))["backgroundFrame"]
                    self.assertEqual((plan["pendulumSize"], plan["showNameBox"], plan["opacity"]), (size, True, .42))
                    source = renderer.load_composition_source(plan.get("body", plan["frame"]))
                    trim = renderer.load_composition_source("border:artwork-foil")
                    body = renderer._finish_frame_surface(source, trim, pendulum_size=size,
                        background_body=True, background_top=top, repair_lip="body" not in plan)
                    xs = [x for x in range(813) if body.getpixel((x, 525))[3] < 128]
                    ys = [y for y in range(1185) if body.getpixel((405, y))[3] < 128]
                    self.assertEqual((xs[0], xs[-1] + 1), x_edges)
                    self.assertEqual(ys, list(range(top if size == "large" else 210, bottom)))
        non_pendulum = {"frameType": "effect", "cardCategory": "monster", "isPendulum": False}
        plan = renderer.composition_draw_plan(non_pendulum, background_frame=dict(background, frame="raviel"))
        self.assertNotIn("body", plan["backgroundFrame"])
        plan = renderer.composition_draw_plan(non_pendulum, background_frame=dict(background, frame="pendulum-effect"))
        self.assertEqual(plan["backgroundFrame"]["pendulumSize"], "large")

    def test_minimum_size_overflow_and_tight_spacing(self):
        base = {"cardCategory": "monster", "frameType": "pendulum-effect", "isPendulum": True,
                "pendDesc": "\n".join(f"Sample {i+1}" for i in range(12))}
        for shrink, lost, tight in ((False, 3, False), (True, 1, True)):
            with self.subTest(shrink=shrink):
                model = {**base, "pendDescShrink": shrink}
                row = next(row for row in renderer.measure_card_text(model) if row["key"] == "pendDesc")
                self.assertEqual((row["size"], row["capacityMin"], row["lost"], row["tight"], row["omitted"]),
                                 (11, 9, lost, tight, lost * 8))


class PendulumPaintTest(unittest.TestCase):
    def test_effect_opacity_owns_the_exact_panel_footprint(self):
        atlas = renderer.load_composition_source(renderer.PENDULUM_PANEL_SOURCE)
        x, y, width, height = renderer._PENDULUM_PANEL_RECT
        for style in ("auto", "raviel"):
            for index, size in enumerate(renderer.PENDULUM_SIZES):
                with self.subTest(style=style, size=size), ExitStack() as stack:
                    model = {"isPendulum": True, "frameType": "pendulum-effect",
                             "frameStyle": style, "pendulumSize": size}
                    passes = renderer._frame_region_passes(model, {"outline": 0, "title": 0, "effect": .5}, None)
                    masks = []
                    for _, rects in passes:
                        mask = stack.enter_context(Image.new("L", (renderer.CARD_WIDTH, renderer.CARD_HEIGHT)))
                        draw = ImageDraw.Draw(mask)
                        for left, top, w, h in rects:
                            draw.rectangle((left, top, left + w - 1, top + h - 1), fill=255)
                        masks.append(mask)
                    outline, title, effect = masks
                    self.assertIsNone(ImageChops.multiply(outline, effect).getbbox())
                    self.assertEqual(ImageChops.lighter(ImageChops.lighter(outline, title), effect).getextrema(),
                                     (255, 255))

                    effect_panel = effect.crop((x, y, x + width, y + height))
                    base_slot = renderer.FRAME_STYLE_KEYS.index(style)
                    finish_slot = 8 if style == "auto" else 6
                    for slot in (base_slot, finish_slot, finish_slot + 1):
                        offset = (slot * 3 + index) * height
                        tile = atlas.crop((0, offset, width, offset + height)).getchannel("A")
                        ink = tile.point(lambda a: 255 if a else 0)
                        if slot == base_slot:
                            self.assertIsNone(ImageChops.difference(effect_panel, ink).getbbox())
                        else:
                            self.assertIsNone(ImageChops.subtract(ink, effect_panel).getbbox())

    def test_isolated_pendulum_effect_has_transparent_caps_and_no_cardstock_fringe(self):
        atlas = renderer.load_composition_source(renderer.PENDULUM_PANEL_SOURCE)
        x, y, width, height = renderer._PENDULUM_PANEL_RECT
        for size, cap_top in (("large", 726), ("medium", 747), ("small", 775)):
            for style, left, right in (("auto", 47, 766), ("raviel", 39, 773)):
                for border in ("normal", "foil", "platinum"):
                    with self.subTest(size=size, style=style, border=border), ExitStack() as stack:
                        model = {"isPendulum": True, "cardCategory": "monster", "frameType": "pendulum-effect",
                                 "frameStyle": style, "pendulumSize": size, "border": border}
                        plan = renderer.composition_draw_plan(model)
                        frame = renderer.load_composition_source(plan["frame"])
                        full = renderer._ordinary_frame_surface(frame, None, plan, model, None, atlas)
                        regions = {"outline": 0, "title": 0, "effect": .85}
                        *_, (_, lower_rects) = renderer._frame_region_passes(
                            model, regions, None, isolated_pendulum=True)
                        layer = stack.enter_context(Image.new("RGBA", full.size))
                        for bx, by, w, h in lower_rects:
                            with full.crop((bx, by, bx + w, by + h)) as crop:
                                layer.alpha_composite(crop, (bx, by))
                        cap = stack.enter_context(Image.new("RGBA", (width, height)))
                        renderer._paint_pendulum_panel(cap, atlas, style, size, plan["border"], (0, 0))
                        layer.alpha_composite(cap, (x, y))
                        alpha = layer.getchannel("A")
                        self.assertEqual(alpha.getbbox(), (left, cap_top, right, 1123))
                        for edge in (left, right - 1):
                            self.assertLess(alpha.getpixel((edge, cap_top)), 32)
                            self.assertEqual(alpha.getpixel((edge, 900)), 255)
                        for exterior in ((left - 1, 900), (right, 900), (406, 1123), (406, 1127)):
                            self.assertEqual(alpha.getpixel(exterior), 0)
                        self.assertEqual(layer.getpixel((406, 1110)), full.getpixel((406, 1110)))

    def test_stock_pendulum_cap_shoulders_join_the_reference_rails_smoothly(self):
        for mode in ("standard", "lossless"):
            for size in ("medium", "small"):
                for border in ("normal", "foil", "platinum"):
                    with self.subTest(mode=mode, size=size, border=border):
                        model = {"isPendulum": True, "cardCategory": "monster", "frameType": "pendulum-effect",
                                 "frameStyle": "auto", "pendulumSize": size, "border": border}
                        plan = renderer.composition_draw_plan(model)
                        atlas = renderer.load_composition_source(plan["pendulumPanel"], mode)
                        frame = renderer.load_composition_source(plan["frame"], mode)
                        trim_id = renderer._artwork_trim_source_id(plan["border"])
                        trim = renderer.load_composition_source(trim_id, mode) if trim_id else None
                        finished = renderer._ordinary_frame_surface(frame, trim, plan, model, None, atlas)
                        panel_y = renderer.pendulum_geometry(size)["panelTop"]
                        seam_y = range(panel_y + 13, panel_y + 23)
                        for columns in (range(40, 47), range(766, 775)):
                            largest_jump = max(
                                sum(abs(a - b) for a, b in zip(finished.getpixel((x, y))[:3],
                                                                finished.getpixel((x, y - 1))[:3]))
                                for x in columns for y in seam_y
                            )
                            self.assertLessEqual(largest_jump, 8)

                        # The rails, their caps and their inner paper are still
                        # the reference overlay at full fidelity across the seam.
                        visible_band = (47, seam_y.start, 766, seam_y.stop)
                        with Image.new("RGBA", finished.size) as reference:
                            renderer._paint_pendulum_panel(reference, atlas, "auto", size, plan["border"])
                            with reference.crop(visible_band) as expected, finished.crop(visible_band) as actual:
                                self.assertEqual(actual.tobytes(), expected.tobytes())

    def test_scale_stack_fits_its_box_for_every_digit(self):
        font = renderer.get_font("pendulum_scale", renderer._PEND_SCALE_SIZE)
        for style, sides in (("auto", ((55, 113), (701, 757))), ("raviel", ((48, 113), (701, 765)))):
            for size in renderer.PENDULUM_SIZES:
                geometry = renderer.pendulum_geometry(size, style)
                top, bottom = geometry["panelTop"] + 8, 877
                ink_bottom = geometry["scaleBaselineY"] + renderer._PEND_SCALE_INK_DESCENT
                gem_top = (top + bottom - 80) // 2
                for center, (edge_left, edge_right) in zip(geometry["scaleCenters"], sides):
                    with self.subTest(style=style, size=size, center=center):
                        self.assertLessEqual(abs(center - (edge_left + edge_right) / 2), .5)
                        self.assertLessEqual(edge_left, center - 26)
                        self.assertLessEqual(center + 26, edge_right)
                        self.assertEqual(gem_top + ink_bottom, top + bottom)
                        for digit in range(14):
                            left, ink_top, right, lower = renderer._pendulum_scale_ink_bounds(font, str(digit))
                            self.assertLessEqual(right - left, 2 * min(center - edge_left, edge_right - center))
                            self.assertGreaterEqual(ink_bottom + ink_top - lower - (gem_top + 41), 2)


class DefaultMatchesBaselineTest(unittest.TestCase):
    """With assetMode omitted the server makes exactly what the baseline commit made."""

    @unittest.skipUnless(baseline_available(), f"baseline {BASELINE_REF} not in this clone")
    def test_renders_and_pdfs_identical(self):
        models = fixture_models()
        jobs = {
            "renders": [{"model": m, "watermark": WATERMARK, "mode": None} for m in models]
            + [{"model": m, "watermark": {"mode": "diagonal", "text": "X"}, "mode": None} for m in models[:2]],
            "pdfs": pdf_payloads(models),
        }
        with tempfile.TemporaryDirectory() as tmp:
            base = run_probe(extract_baseline(Path(tmp) / "baseline"), jobs)
        now = run_probe(REPO, jobs)
        self.assertEqual(now, base)
        # "standard" given explicitly is the same as omitted
        explicit = run_probe(REPO, {
            "renders": [dict(j, mode="standard") for j in jobs["renders"]],
            "pdfs": [_with_mode(p, "standard") for p in jobs["pdfs"]] + [_with_mode(p, None) for p in jobs["pdfs"]],
        })
        self.assertEqual(explicit["renders"], base["renders"])
        self.assertEqual(explicit["pdfs"], base["pdfs"] * 2)


class LoadedPathsTest(unittest.TestCase):
    """Which files each mode actually opens."""

    def _opened(self, fn):
        _clear_caches()
        opened = []
        real_open = Image.open

        def spy(fp, *a, **k):
            if isinstance(fp, (str, Path)):
                opened.append(Path(fp).relative_to(config.ASSETS_DIR).as_posix())
            return real_open(fp, *a, **k)

        with mock.patch.object(Image, "open", spy):
            fn()
        _clear_caches()
        return opened

    def test_lossless_cards_open_masters_only(self):
        models = fixture_models()
        opened = self._opened(lambda: [render_card_image(m, WATERMARK, "lossless") for m in models])
        eligible = [p for p in opened if p != "LogoDark.png"]
        self.assertTrue(eligible)
        self.assertEqual([p for p in eligible if not p.startswith("lossless ")], [])
        self.assertLessEqual(set(eligible), set(lossless_asset_paths()))
        # The Link donor frame for Rating 3, the Rank star, Dark Synchro star and both icons were loaded
        for want in ("lossless frames/link frames/link-3/Card-link-TL-T-TR.webp",
                     "lossless frames/link frames/link-2/Card-link-BL-BR.webp",
                     "lossless icons/Rank1_Star.png", "lossless icons/DarkSynchro1_Star.png",
                     "lossless icons/Level1_Star.png", "lossless icons/Quick-Play.webp",
                     "lossless icons/Counter.webp", "lossless attributes/Divine_cn.webp",
                     "lossless frames/Card-pendulum-effect.webp"):
            self.assertIn(want, opened)
        self.assertIn("LogoDark.png", opened, "the effect logo stays shared")

    def test_standard_cards_open_no_masters(self):
        models = fixture_models()
        for mode in (None, "standard"):
            args = (WATERMARK,) if mode is None else (WATERMARK, mode)
            opened = self._opened(lambda: [render_card_image(m, *args) for m in models])
            self.assertTrue(opened)
            self.assertEqual([p for p in opened if p.startswith("lossless ")], [])

    def test_backs(self):
        payload = pdf_payloads(fixture_models()[:1])[0]  # Original YGO back
        opened = self._opened(lambda: build_deck_pdf(_with_mode(payload, "lossless")))
        self.assertIn("lossless backs/Back_card_yugioh_OG.webp", opened)
        self.assertNotIn("backs/Back_card_yugioh_OG.webp", opened)
        tcg = _with_mode({**payload, "options": {**payload["options"], "backMode": "tcg"}}, "lossless")
        opened = self._opened(lambda: build_deck_pdf(tcg))
        self.assertIn("backs/Back_card_yugioh_TCG.webp", opened, "a shared back keeps its file")
        opened = self._opened(lambda: build_deck_pdf(payload))
        self.assertIn("backs/Back_card_yugioh_OG.webp", opened)
        self.assertEqual([p for p in opened if p.startswith("lossless ")], [])

    def test_lossless_differs_and_keeps_size(self):
        link = fixture_models()[3]
        std, hifi = render_card_image(link, None, "standard"), render_card_image(link, None, "lossless")
        self.assertEqual(std.size, (813, 1185))
        self.assertEqual(hifi.size, (813, 1185))
        self.assertNotEqual(_digest(std), _digest(hifi))

    def test_unknown_mode(self):
        with self.assertRaises(AssetModeError):
            render_card_image(fixture_models()[0], None, "Hi-Fi")
        payload = _with_mode(pdf_payloads(fixture_models()[:1])[0], "bogus")
        with self.assertRaises(AssetModeError):
            build_deck_pdf(payload)


class ParallelIsolationTest(unittest.TestCase):
    """Jobs in opposite modes at the same time each get their own mode's images."""

    def test_render_threads(self):
        models = fixture_models()
        _clear_caches()
        ref = {(i, mode): _digest(render_card_image(m, WATERMARK, mode))
               for i, m in enumerate(models) for mode in ("standard", "lossless")}
        jobs = [(i, ("standard", "lossless")[(i + k) % 2]) for k in range(4) for i in range(len(models))]
        for cold in (True, False):
            if cold:
                _clear_caches()
            with ThreadPoolExecutor(max_workers=8) as pool:
                got = list(pool.map(lambda j: _digest(render_card_image(models[j[0]], WATERMARK, j[1])), jobs))
            self.assertEqual(got, [ref[j] for j in jobs], "cold" if cold else "warm")

    def test_pdf_threads(self):
        models = fixture_models()
        payloads = pdf_payloads(models)[:2]
        old = rl_config.invariant
        rl_config.invariant = 1
        try:
            ref = {(i, mode): hashlib.sha256(build_deck_pdf(_with_mode(p, mode))).hexdigest()
                   for i, p in enumerate(payloads) for mode in ("standard", "lossless")}
            self.assertNotEqual(ref[(0, "standard")], ref[(0, "lossless")])
            jobs = [(i, mode) for i in range(len(payloads)) for mode in ("lossless", "standard")] * 2
            _clear_caches()
            with ThreadPoolExecutor(max_workers=4) as pool:
                got = list(pool.map(
                    lambda j: hashlib.sha256(build_deck_pdf(_with_mode(payloads[j[0]], j[1]))).hexdigest(), jobs))
            self.assertEqual(got, [ref[j] for j in jobs])
        finally:
            rl_config.invariant = old


class MissingPackTest(unittest.TestCase):
    """A scratch assets tree of symlinks stands in for ASSETS_DIR; tracked files are never touched."""

    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.assets = scratch_app(Path(cls._tmp.name) / "app") / "assets"

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def setUp(self):
        _clear_caches()
        patches = [mock.patch.object(config, "ASSETS_DIR", self.assets),
                   mock.patch.object(renderer, "ASSETS_DIR", self.assets)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(_clear_caches)
        self.payload = pdf_payloads(fixture_models()[:2])[0]

    def _break(self, rel, data=None):
        path = self.assets / rel
        if data is None:
            path.unlink()
        else:
            replace_entry(path, data)
        self.addCleanup(self._restore, rel)

    def _restore(self, rel):
        from _support import restore_entry

        restore_entry(self.assets, rel)

    def test_complete_scratch_tree(self):
        self.assertTrue(config.lossless_assets_available())
        self.assertTrue(build_deck_pdf(_with_mode(self.payload, "lossless")).startswith(b"%PDF"))

    def test_unused_missing_master_succeeds_and_a_used_one_is_refused(self):
        # Warm every cache in lossless mode, then take away a master the deck does not even use
        build_deck_pdf(_with_mode(self.payload, "lossless"))
        self._break("lossless frames/link frames/link-7/Card-link-TL-T-TR-L-R-BL-B.webp")
        self.assertTrue(build_deck_pdf(_with_mode(self.payload, "lossless")).startswith(b"%PDF"))
        # One it does use is read again and refused
        self._break("lossless frames/Card-effect.webp")
        with self.assertRaises(LosslessAssetsUnavailableError):
            build_deck_pdf(_with_mode(self.payload, "lossless"))
        # Lo-Fi is unaffected
        self.assertTrue(build_deck_pdf(self.payload).startswith(b"%PDF"))
        self._restore("lossless frames/Card-effect.webp")
        self.assertTrue(build_deck_pdf(_with_mode(self.payload, "lossless")).startswith(b"%PDF"))

    def test_each_missing_case(self):
        for rel in ("lossless icons/Level1_Star.png", "lossless backs/Back_card_yugioh_OG.webp",
                    "lossless attributes/Dark_cn.webp"):
            with self.subTest(rel=rel):
                self._break(rel)
                with self.assertRaises(LosslessAssetsUnavailableError):
                    build_deck_pdf(_with_mode(self.payload, "lossless"))
                self._restore(rel)

    def test_damaged_and_transparent_frames(self):
        def webp(image):
            buf = io.BytesIO()
            image.save(buf, format="WEBP", lossless=True)
            return buf.getvalue()

        window = Image.new("RGBA", (40, 60), (90, 60, 30, 255))
        window.paste((0, 0, 0, 0), (5, 10, 35, 45))
        for variant, rel, error in (
            ("lossless", "lossless frames/Card-effect.webp", LosslessAssetsUnavailableError),
            ("standard", "frames/Card-effect.webp", RequiredAssetUnavailableError),
        ):
            damaged = {"first 300 bytes": (REPO / "assets" / rel).read_bytes()[:300],
                       "nothing visible": webp(Image.new("RGBA", (40, 60), (0, 0, 0, 0)))}
            for name, data in damaged.items():
                with self.subTest(rel=rel, control=name):
                    self._break(rel, data)
                    with self.assertRaises(error) as ctx:
                        build_deck_pdf(_with_mode(self.payload, variant))
                    self.assertEqual([i["failures"][0] for i in ctx.exception.issues],
                                     [{"variant": variant, "reason": "invalid"}])
                    self._restore(rel)
            with self.subTest(rel=rel, control="clear window"):
                self._break(rel, webp(window))
                self.assertTrue(build_deck_pdf(_with_mode(self.payload, variant)).startswith(b"%PDF"))
                self._restore(rel)

    def test_master_that_fails_to_open(self):
        # Present and not empty, so the pack check passes, but not an image: fails while rendering
        self._break("lossless frames/Card-effect.webp", b"not an image")
        self.assertTrue(config.lossless_assets_available())
        with self.assertRaises(LosslessAssetsUnavailableError):
            render_card_image(fixture_models()[0], None, "lossless")
        with self.assertRaises(LosslessAssetsUnavailableError):
            build_deck_pdf(_with_mode(self.payload, "lossless"))

    def test_broken_standard_file_keeps_old_error(self):
        self._break("frames/Card-effect.webp", b"not an image")
        with self.assertRaises(Exception) as ctx:
            render_card_image(fixture_models()[0], None)
        self.assertNotIsInstance(ctx.exception, LosslessAssetsUnavailableError)


if __name__ == "__main__":
    unittest.main()
