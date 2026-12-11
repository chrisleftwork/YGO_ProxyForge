from __future__ import annotations

import base64
import hashlib
import io
import re
import threading
from collections import deque
from functools import lru_cache
from pathlib import Path
from typing import Any

import requests
from PIL import Image, ImageDraw, ImageFont

from .config import (
    ARTWORK_CACHE_DIR,
    ASSETS_DIR,
    ATTRIBUTE_FILES,
    BACK_FILES,
    CARD_HEIGHT,
    CARD_WIDTH,
    FONT_FILES,
    FRAME_FILES,
    ICON_FILES,
    LINK_ARROW_ORDER,
    link_frame_path,
)

# Text colors per frame (title, passcode / bottom watermark, set code); others use dark text.
_LIGHT_TEXT = ("#ffffff", "#f0f0f0", "#f0f0f0")
_FRAME_STYLES = {
    "spell": ("#ffffff", "#f0f0f0", "#111111"),
    "trap": ("#ffffff", "#f0f0f0", "#111111"),
    "spell-icon": ("#ffffff", "#f0f0f0", "#111111"),
    "trap-icon": ("#ffffff", "#f0f0f0", "#111111"),
    "xyz": _LIGHT_TEXT,
    "dark-synchro": _LIGHT_TEXT,
    "pendulum-xyz": ("#ffffff", "#111111", "#111111"),
    "skill": ("#111111", "#f0f0f0", "#f0f0f0"),
}
_DEFAULT_STYLE = ("#111111", "#111111", "#111111")

# Attribute orb and its label, matched to real card scans (mirrors LAYOUT_CONFIG.attribute in js/renderer.js)
ATTR_X, ATTR_Y, ATTR_SIZE = 680, 53, 77
ATTR_LABEL_OFFSET_Y = 14  # label centre below the orb's top edge
ATTR_LABEL_FONT_SIZE = 12

# Pendulum layout (813x1185 space), matching LAYOUT_CONFIG.pendulum in js/renderer.js
_PEND_ART = (48, 210, 717, 533)  # top matched to real Pendulum scans
_PEND_TEXT = (130, 752, 553, 120)  # x, y, width, max height
_PEND_SCALE_X = (84.5, 728.5)
_PEND_SCALE_Y = 862
_PEND_SCALE_SIZE = 50
_PEND_EFFECT_Y = 899
_PEND_EFFECT_MAX_H = 160

# Box (x, y, w, h) around the Link Rating digit printed on Link frames ("LINK-N", bottom right).
# Every Link frame is identical there apart from the digit (mirrors LAYOUT_CONFIG.linkRating in js/renderer.js)
_LINK_RATING_BOX = (710, 1074, 46, 42)

_LOCK = threading.Lock()
_HTTP_SESSION = requests.Session()
_HTTP_SESSION.headers.update({"User-Agent": "YGO-ProxyForge-Local/1.0"})


def _asset_path(rel_path: str) -> Path:
    return ASSETS_DIR / rel_path


@lru_cache(maxsize=32)
def get_font(key: str, size: int) -> ImageFont.FreeTypeFont:
    rel = FONT_FILES.get(key, FONT_FILES["effect"])
    return ImageFont.truetype(str(_asset_path(rel)), size=max(1, int(size)))


def _ensure_frame_transparency(img: Image.Image) -> Image.Image:
    """Punch out opaque white artwork window from lossy WebP frames (cached per frame)."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    cx, cy = int(w * 0.5), int(h * 0.44)
    r, g, b, a = px[cx, cy]
    if a < 200 or r < 220 or g < 220 or b < 220:
        return rgba

    min_x, max_x = int(w * 0.05), int(w * 0.95)
    min_y, max_y = int(h * 0.16), int(h * 0.72)
    visited = bytearray(w * h)
    q = deque([(cx, cy)])
    visited[cy * w + cx] = 1

    def is_near_white(x: int, y: int) -> bool:
        pr, pg, pb, _ = px[x, y]
        return min(pr, pg, pb) >= 205 and (max(pr, pg, pb) - min(pr, pg, pb)) <= 32

    while q:
        x, y = q.popleft()
        px[x, y] = (0, 0, 0, 0)
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if min_x <= nx <= max_x and min_y <= ny <= max_y:
                idx = ny * w + nx
                if not visited[idx] and is_near_white(nx, ny):
                    visited[idx] = 1
                    q.append((nx, ny))
    return rgba


def get_frame_image(frame_type: str, link_arrows=None) -> Image.Image:
    rel = FRAME_FILES.get(frame_type, FRAME_FILES["effect"])
    if frame_type == "link":
        rel = link_frame_path(link_arrows) or FRAME_FILES["effect"]
    return _load_frame(rel)


def _paste_link_rating(canvas: Image.Image, model: dict[str, Any]) -> None:
    """A Link Rating other than the number of lit arrows (the rating the frame prints): the digit
    is part of the frame art, so the digit box is copied from a frame that prints that rating."""
    lit = set(model.get("linkArrows") or ())
    arrow_count = sum(1 for code in LINK_ARROW_ORDER if code in lit)
    try:
        rating = int(model.get("linkRating"))
    except (TypeError, ValueError):
        return
    if arrow_count == 0 or rating == arrow_count or not 1 <= rating <= len(LINK_ARROW_ORDER):
        return
    donor = _load_frame(link_frame_path(LINK_ARROW_ORDER[:rating]))
    x, y, w, h = _LINK_RATING_BOX
    patch = donor.crop((x, y, x + w, y + h))
    canvas.paste(patch, (x, y), patch)


@lru_cache(maxsize=64)
def _load_frame(rel: str) -> Image.Image:
    with Image.open(_asset_path(rel)) as im:
        resized = im.convert("RGBA").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
        return _ensure_frame_transparency(resized)


@lru_cache(maxsize=16)
def get_attribute_image(attr: str) -> Image.Image | None:
    rel = ATTRIBUTE_FILES.get((attr or "").upper())
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=16)
def get_icon_image(icon_key: str) -> Image.Image | None:
    rel = ICON_FILES.get((icon_key or "").lower())
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=4)
def get_effect_logo_image() -> Image.Image | None:
    p = _asset_path("LogoDark.png")
    if not p.exists():
        return None
    with Image.open(p) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=4)
def get_back_image(back_mode: str) -> Image.Image | None:
    rel = BACK_FILES.get(back_mode)
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)


def decode_data_url_image(data_url: str) -> Image.Image | None:
    if not data_url or not data_url.startswith("data:image/"):
        return None
    try:
        _, b64 = data_url.split(",", 1)
        raw = base64.b64decode(b64)
        return Image.open(io.BytesIO(raw)).convert("RGBA")
    except Exception:
        return None


def load_artwork_image(url: str, fallback_url: str = "") -> Image.Image | None:
    if not url:
        return None
    if url.startswith("data:image/"):
        return decode_data_url_image(url)

    for candidate in [u for u in (url, fallback_url) if u]:
        key = hashlib.sha256(candidate.encode("utf-8")).hexdigest()
        cache_path = ARTWORK_CACHE_DIR / f"{key}.img"
        if cache_path.exists():
            try:
                with Image.open(cache_path) as im:
                    return im.convert("RGBA")
            except Exception:
                pass
        try:
            resp = _HTTP_SESSION.get(candidate, timeout=15)
            resp.raise_for_status()
            with _LOCK:
                cache_path.write_bytes(resp.content)
            return Image.open(io.BytesIO(resp.content)).convert("RGBA")
        except Exception:
            continue
    return None


def _draw_cover_image(
    base: Image.Image, img: Image.Image, x: int, y: int, w: int, h: int, align_top: bool = False
) -> None:
    iw, ih = img.size
    if iw == 0 or ih == 0:
        return
    scale = max(w / iw, h / ih)
    nw, nh = max(1, int(round(iw * scale))), max(1, int(round(ih * scale)))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
    left = max(0, (nw - w) // 2)
    top = 0 if align_top else max(0, (nh - h) // 2)
    cropped = resized.crop((left, top, left + w, top + h))
    base.paste(cropped, (x, y), cropped if cropped.mode == "RGBA" else None)


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, max_width: int) -> list[str]:
    lines: list[str] = []
    for paragraph in (text or "").replace("\r\n", "\n").split("\n"):
        words = paragraph.split()
        if not words:
            lines.append("")
            continue
        current = words[0]
        for word in words[1:]:
            candidate = f"{current} {word}"
            if draw.textlength(candidate, font=font) <= max_width:
                current = candidate
            else:
                lines.append(current)
                current = word
        lines.append(current)
    return lines


# Small Caps casing of card names and type lines (mirrors buildSmallCapsSegments and
# resolveSmallCapsRuns in js/renderer.js): the title and type fonts draw capitals full height and
# lower case as small caps, so a word's first letter is capitalised and the rest lowered, while
# articles and prepositions stay small after a title's first word.
_TITLE_STOPWORDS = frozenset(
    # Italian articles, prepositions & conjunctions
    "il lo la i gli le un uno una di a da in con su per tra fra "
    "del dello della dei degli delle al allo alla ai agli alle "
    "dal dallo dalla dai dagli dalle nel nello nella nei negli nelle "
    "sul sullo sulla sui sugli sulle col coi e ed o od "
    # English
    "the an of to on at by for from with and or as into onto "
    # French
    "les des du de au aux en dans par pour sur avec et ou "
    # German
    "der die das den dem ein eine einer eines einem einen "
    "und oder im am auf aus bei mit nach von vom zu zum zur für "
    # Portuguese
    "os as um uma uns umas do dos das em no na nos nas pelo pela para com sem".split()
)
_ELIDED_STOPWORDS = frozenset("l gl un d c s m t v dell all dall nell sull coll quest quell".split())
_APOSTROPHE_SUFFIXES = frozenset("s t m d re ve ll".split())
_WORD_EDGES = re.compile(r"^[^a-zA-ZÀ-ÿ0-9]+|[^a-zA-ZÀ-ÿ0-9]+$")
_CAPITAL = re.compile(r"[A-ZÀ-Ÿ]")


def _small_caps_case(text: str) -> str:
    out = []
    word_index = 0
    for token in re.split(r"(\s+)", str(text or "")):
        if not token or token.isspace():
            out.append(token)
            continue
        parts = re.split(r"([-'’./:\[\]])", token)
        for i, part in enumerate(parts):
            if not part:
                continue
            if re.fullmatch(r"[-'’./:\[\]]", part):
                out.append(part)
                continue
            core = _WORD_EDGES.sub("", part).lower()
            if not core:
                out.append(part.lower())
                continue
            prev_delim = parts[i - 1] if i > 0 else ""
            next_delim = parts[i + 1] if i + 1 < len(parts) else ""
            if prev_delim in ("'", "’") and core in _APOSTROPHE_SUFFIXES:
                is_stopword = True
            elif next_delim in ("'", "’"):
                is_stopword = core in _ELIDED_STOPWORDS
            else:
                is_stopword = word_index > 0 and core in _TITLE_STOPWORDS
            upper = part.upper()
            first = None if is_stopword else _CAPITAL.search(upper)
            if first is None:
                out.append(upper.lower())
            else:
                k = first.start()
                out.append(upper[:k].lower() + upper[k] + upper[k + 1 :].lower())
            word_index += 1
    return "".join(out)


def _draw_compressed_text(
    canvas: Image.Image,
    text: str,
    x: int,
    y: int,
    max_width: int,
    font: ImageFont.FreeTypeFont,
    fill: str,
    anchor: str = "ls",
) -> None:
    if not text:
        return
    probe = ImageDraw.Draw(canvas)
    tw = probe.textlength(text, font=font)
    if tw <= max_width or tw <= 0:
        probe.text((x, y), text, font=font, fill=fill, anchor=anchor)
        return

    # Render onto temporary strip using the exact requested anchor baseline/top, then compress X
    bbox = probe.textbbox((0, 0), text, font=font, anchor=anchor)
    th = max(1, bbox[3] - bbox[1] + 8)
    tw_int = max(1, int(round(tw)) + 8)
    strip = Image.new("RGBA", (tw_int, th), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(strip)
    origin_y = -bbox[1] + 4
    sdraw.text((2, origin_y), text, font=font, fill=fill, anchor=anchor)
    compressed = strip.resize((max(1, int(max_width)), th), Image.Resampling.LANCZOS)

    paste_x = x - int(max_width) if anchor.startswith("r") else x
    paste_y = y - origin_y
    canvas.paste(compressed, (paste_x, paste_y), compressed)


def _draw_fitted_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    x: int,
    y: int,
    width: int,
    max_h: int,
    font_key: str,
    max_size: int,
    min_size: int,
) -> None:
    """Draws text at the largest size from max_size down to min_size that fits the box."""
    chosen_font = get_font(font_key, min_size)
    chosen_lines: list[str] = []
    chosen_lh = int(round(min_size * 1.15))
    for size in range(max_size, min_size - 1, -1):
        font = get_font(font_key, size)
        lines = _wrap_text(draw, text, font, width)
        lh = int(round(size * 1.15))
        chosen_font, chosen_lines, chosen_lh = font, lines, lh
        if len(lines) * lh <= max_h:
            break
    for idx, line in enumerate(chosen_lines):
        ly = y + idx * chosen_lh
        if ly + chosen_lh > y + max_h + 6:
            break
        draw.text((x, ly), line, font=chosen_font, fill="#111111", anchor="la")


# Spell/Trap header "[ Spell Card (icon) ]", matched to reference cards (mirrors
# LAYOUT_CONFIG.spellTrapHeader in js/renderer.js). All values in card pixels.
_ST_HEADER = {
    "right_x": 733,      # right edge of "]"
    "baseline_y": 184,
    "font_size": 40,
    "tracking": 1,       # extra space between letters
    "word_gap": 16,      # extra space between words, on top of tracking
    "bracket_gap": 8,    # space inside "[" and, without an icon, before "]"
    "icon_size": 42,
    "icon_gap": 6,       # header text to icon
    "closing_gap": 3,    # icon to "]"
    "icon_y": 151,
}


def _draw_spell_trap_header(canvas: Image.Image, draw: ImageDraw.ImageDraw, header_text: str, icon_img) -> None:
    cfg = _ST_HEADER
    font = get_font("type_bold", cfg["font_size"])
    words = _small_caps_case(header_text.strip().strip("[]")).split()

    def word_width(word: str) -> float:
        return sum(draw.textlength(ch, font=font) for ch in word) + cfg["tracking"] * (len(word) - 1)

    open_w = draw.textlength("[", font=font)
    close_w = draw.textlength("]", font=font)
    words_w = sum(word_width(w) for w in words) + (cfg["word_gap"] + cfg["tracking"]) * max(0, len(words) - 1)
    tail_w = (cfg["icon_gap"] + cfg["icon_size"] + cfg["closing_gap"]) if icon_img is not None else cfg["bracket_gap"]
    x = cfg["right_x"] - (open_w + cfg["bracket_gap"] + words_w + tail_w + close_w)
    y = cfg["baseline_y"]

    draw.text((x, y), "[", font=font, fill="#111111", anchor="ls")
    x += open_w + cfg["bracket_gap"]
    for i, word in enumerate(words):
        if i:
            x += cfg["word_gap"] + cfg["tracking"]
        for j, ch in enumerate(word):
            if j:
                x += cfg["tracking"]
            draw.text((x, y), ch, font=font, fill="#111111", anchor="ls")
            x += draw.textlength(ch, font=font)
    if icon_img is not None:
        x += cfg["icon_gap"]
        size = cfg["icon_size"]
        icon = icon_img.resize((size, size), Image.Resampling.LANCZOS)
        canvas.paste(icon, (int(round(x)), cfg["icon_y"]), icon)
        x += size + cfg["closing_gap"]
    else:
        x += cfg["bracket_gap"]
    draw.text((x, y), "]", font=font, fill="#111111", anchor="ls")


def render_card_image(model: dict[str, Any], watermark: dict[str, Any] | None = None) -> Image.Image:
    """Renders a CardRenderModel dict into an 813x1185 RGBA Pillow Image."""
    watermark = watermark or {}
    frame_type = model.get("frameType", "effect")
    category = model.get("cardCategory")
    is_monster = category == "monster"
    is_skill = category == "skill"
    is_pendulum = bool(model.get("isPendulum"))
    title_color, passcode_color, set_code_color = _FRAME_STYLES.get(frame_type, _DEFAULT_STYLE)

    canvas = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT), (18, 18, 18, 255))

    # 1. Artwork layer (x=92, y=214, w=629, h=622)
    artwork = load_artwork_image(model.get("artworkUrl", ""), model.get("artworkFallbackUrl", ""))
    if artwork is not None:
        # Pendulum artwork also covers the Pendulum box, so the window shows its top part, as on real cards
        _draw_cover_image(
            canvas, artwork, *(_PEND_ART if is_pendulum else (92, 214, 629, 622)), align_top=is_pendulum
        )

    # 2. Frame layer
    frame_img = get_frame_image(frame_type, model.get("linkArrows"))
    canvas.paste(frame_img, (0, 0), frame_img)
    if frame_type == "link":
        _paste_link_rating(canvas, model)

    # 3. Attribute & Level / Spell-Trap icons
    attr_img = get_attribute_image(model.get("attribute", ""))
    if attr_img is not None:
        attr_resized = attr_img.resize((ATTR_SIZE, ATTR_SIZE), Image.Resampling.LANCZOS)
        canvas.paste(attr_resized, (ATTR_X, ATTR_Y), attr_resized)

    draw = ImageDraw.Draw(canvas)
    attr_label = model.get("attributeLabel") or model.get("attribute") or ""
    if attr_label:
        attr_font = get_font("attribute", ATTR_LABEL_FONT_SIZE)
        draw.text((ATTR_X + ATTR_SIZE / 2, ATTR_Y + ATTR_LABEL_OFFSET_Y), str(attr_label).strip().upper(), font=attr_font, fill="#ffffff", anchor="mm")

    if is_monster:
        level = int(model.get("level") or 0)
        is_rank = model.get("levelStyle") == "rank"
        star_img = get_icon_image("dark-synchro" if frame_type == "dark-synchro" else "rank" if is_rank else "level")
        from_left = is_rank or model.get("levelSide") == "left"
        if star_img is not None and level > 0:
            star_resized = star_img.resize((46, 46), Image.Resampling.LANCZOS)
            for i in range(min(level, 13 if is_rank else 12)):
                # Rank stars, and a Dark Synchro's Level stars on the left, run left to right from the
                # left edge; other Level stars right to left
                sx = 83 + i * (46 + 5) if from_left else 730 - 46 - i * (46 + 5)
                canvas.paste(star_resized, (sx, 148), star_resized)
    elif is_skill or category == "token":
        pass  # no attribute, Level or header (Skill: the type line goes in the text box; non-monster Token: none)
    else:
        header_text = model.get("typeLine") or model.get("spellTrapHeader") or ""
        icon_key = model.get("spellTrapIcon")
        icon_img = get_icon_image(icon_key) if icon_key else None
        if header_text:
            _draw_spell_trap_header(canvas, draw, header_text, icon_img)

    # 4. Optional subtle effect-box watermark logo
    if watermark.get("effectLogo"):
        logo = get_effect_logo_image()
        if logo is not None:
            size = 185
            logo_resized = logo.resize((size, size), Image.Resampling.LANCZOS)
            alpha = logo_resized.getchannel("A").point(lambda a: int(a * 0.065))
            logo_resized.putalpha(alpha)
            canvas.paste(logo_resized, (int(406.5 - size / 2), int(1001 - size / 2)), logo_resized)

    # 4b. Pendulum box: scales in the side columns, Pendulum Effect in the middle
    if is_pendulum:
        # Left and right Scales can be edited apart; models without them use the shared pendScale
        shared_scale = model.get("pendScale")
        scale_font = get_font("pendulum_scale", _PEND_SCALE_SIZE)
        for sx, key in zip(_PEND_SCALE_X, ("pendScaleLeft", "pendScaleRight")):
            scale = model.get(key)
            if scale is None:
                scale = shared_scale
            if scale is not None:
                draw.text((sx, _PEND_SCALE_Y), str(scale), font=scale_font, fill="#111111", anchor="ms")
        if model.get("pendDesc"):
            px_, py_, pw_, ph_ = _PEND_TEXT
            _draw_fitted_text(draw, model["pendDesc"], px_, py_, pw_, ph_, "effect", 21, 11)

    # 5. Text layer
    title_font = get_font("title", 80)
    _draw_compressed_text(
        canvas, _small_caps_case(model.get("name", "")), 60, 114, 618, title_font, title_color, anchor="ls"
    )

    box_top = _PEND_EFFECT_Y if is_pendulum else 893
    cursor_y = box_top
    box_x, box_w = 62, 689
    if is_monster:
        max_box_h = _PEND_EFFECT_MAX_H if is_pendulum else 166
    else:
        max_box_h = 218

    if (is_monster or is_skill) and model.get("typeLine"):
        type_font = get_font("type_bold", 30)
        baseline_y = cursor_y + round(30 * 0.78)
        _draw_compressed_text(
            canvas, _small_caps_case(model["typeLine"]), box_x, baseline_y, box_w, type_font, "#111111", anchor="ls"
        )
        type_offset = round(30 * 0.85) + 7
        cursor_y += type_offset
        available_h = max(40, max_box_h - type_offset)
    else:
        available_h = max_box_h

    desc = model.get("desc") or model.get("description") or ""
    is_flavor = bool(model.get("isNormalMonster") or model.get("isFlavorText"))
    desc_font_key = "lore_italic" if is_flavor else "effect"
    chosen_font = get_font(desc_font_key, 13)
    chosen_lines: list[str] = []
    chosen_lh = 15

    for size in range(25, 12, -1):
        font = get_font(desc_font_key, size)
        lines = _wrap_text(draw, desc, font, box_w)
        lh = int(round(size * 1.15))
        if len(lines) * lh <= available_h:
            chosen_font = font
            chosen_lines = lines
            chosen_lh = lh
            break
    else:
        chosen_font = get_font(desc_font_key, 13)
        chosen_lines = _wrap_text(draw, desc, chosen_font, box_w)
        chosen_lh = int(round(13 * 1.15))

    for idx, line in enumerate(chosen_lines):
        ly = cursor_y + idx * chosen_lh
        if ly + chosen_lh > box_top + max_box_h + 6:
            break
        draw.text((box_x, ly), line, font=chosen_font, fill="#111111", anchor="la")

    if is_monster:
        stats_font = get_font("type_bold", 30)
        if model.get("atk") is not None:
            draw.text((510, 1106), str(model["atk"]), font=stats_font, fill="#111111", anchor="ls")
        if model.get("def") is not None:
            draw.text((676, 1106), str(model["def"]), font=stats_font, fill="#111111", anchor="ls")

    edition_font = get_font("edition", 23)
    passcode_end_x = 44.0
    if model.get("passcode") and not is_skill:
        draw.text((44, 1150), str(model["passcode"]), font=edition_font, fill=passcode_color, anchor="ls")
        passcode_end_x = 44 + draw.textlength(str(model["passcode"]), font=edition_font)
    if model.get("setCode"):
        set_font = get_font("edition", 22)
        if is_pendulum:
            # No gap under the artwork on Pendulum frames: bottom row, after the passcode
            draw.text((passcode_end_x + 24, 1150), str(model["setCode"]), font=set_font, fill=passcode_color, anchor="ls")
        else:
            # Link frames: end it left of the bottom-right Link Arrow
            set_x = 664 if frame_type == "link" else 728
            draw.text((set_x, 872), str(model["setCode"]), font=set_font, fill=set_code_color, anchor="rs")

    # 6. Proxy watermark text
    wm_text = (watermark.get("text") or "").strip()
    wm_mode = watermark.get("mode", "none")
    if wm_text and wm_mode == "bottom":
        wm_font = get_font("edition", 19)
        wm_color = (20, 20, 20, 224) if passcode_color == "#111111" else (255, 255, 255, 224)
        draw.text((772, 1150), wm_text, font=wm_font, fill=wm_color, anchor="rs")
    elif wm_text and wm_mode == "diagonal":
        wm_font = get_font("type_bold", 34)
        overlay = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        odraw = ImageDraw.Draw(overlay)
        odraw.text((CARD_WIDTH // 2, 525), wm_text, font=wm_font, fill=(255, 255, 255, 122), anchor="mm")
        rotated = overlay.rotate(35, center=(CARD_WIDTH // 2, 525), resample=Image.Resampling.BICUBIC)
        canvas = Image.alpha_composite(canvas, rotated)

    return canvas


def apply_bleed(img: Image.Image, bleed_px: int) -> Image.Image:
    """Extends the outer border of a card image by bleed_px on all 4 sides."""
    if bleed_px <= 0:
        return img
    src = img.convert("RGB")
    w, h = src.size
    out = Image.new("RGB", (w + 2 * bleed_px, h + 2 * bleed_px), (0, 0, 0))

    inset = 4
    pad = bleed_px + inset
    span_w = w - 2 * inset
    span_h = h - 2 * inset

    # 4 corners
    out.paste(src.crop((inset, inset, inset + 1, inset + 1)).resize((pad, pad)), (0, 0))
    out.paste(src.crop((w - 1 - inset, inset, w - inset, inset + 1)).resize((pad, pad)), (bleed_px + w - inset, 0))
    out.paste(src.crop((inset, h - 1 - inset, inset + 1, h - inset)).resize((pad, pad)), (0, bleed_px + h - inset))
    out.paste(
        src.crop((w - 1 - inset, h - 1 - inset, w - inset, h - inset)).resize((pad, pad)),
        (bleed_px + w - inset, bleed_px + h - inset),
    )

    # 4 edges
    out.paste(src.crop((inset, inset, w - inset, inset + 1)).resize((span_w, pad)), (pad, 0))
    out.paste(src.crop((inset, h - 1 - inset, w - inset, h - inset)).resize((span_w, pad)), (pad, bleed_px + h - inset))
    out.paste(src.crop((inset, inset, inset + 1, h - inset)).resize((pad, span_h)), (0, pad))
    out.paste(src.crop((w - 1 - inset, inset, w - inset, h - inset)).resize((pad, span_h)), (bleed_px + w - inset, pad))

    # Center card
    out.paste(src, (bleed_px, bleed_px))
    return out
