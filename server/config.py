from __future__ import annotations

import os
import sys
from pathlib import Path

if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    ROOT_DIR = Path(sys._MEIPASS)
    CACHE_DIR = Path(sys.executable).resolve().parent / "cache"
else:
    ROOT_DIR = Path(__file__).resolve().parent.parent
    CACHE_DIR = ROOT_DIR / "cache"

CLIENT_DIR = ROOT_DIR
ASSETS_DIR = ROOT_DIR / "assets"
ARTWORK_CACHE_DIR = CACHE_DIR / "artworks"

ARTWORK_CACHE_DIR.mkdir(parents=True, exist_ok=True)

CARD_WIDTH = 813
CARD_HEIGHT = 1185
BASE_CARD_W_MM = 59.0
BASE_CARD_H_MM = 86.0
BLEED_MM = 0.5
SAFETY_MARGIN_MM = 10.0
# Keeps a 0.5 mm bleed 1 mm clear of the registration marks, which reach 6.5 mm into the sheet
REGISTRATION_MARGIN_MM = 8.0

FRAME_FILES = {
    "normal": "frames/Card-normal.webp",
    "effect": "frames/Card-effect.webp",
    "ritual": "frames/Card-ritual.webp",
    "fusion": "frames/Card-fusion.webp",
    "synchro": "frames/Card-synchro.webp",
    "xyz": "frames/Card-xyz.webp",
    "token": "frames/Card-token.webp",
    "token-no-stats": "frames/Card-token-no-stats.webp",
    "dark-synchro": "frames/Card-dark-synchro.webp",
    "legendary": "frames/Card-legendary.webp",
    "legendary-stats": "frames/Card-legendary-stats.webp",
    "obelisk": "frames/Card-obelisk.webp",
    "slifer": "frames/Card-slifer.webp",
    "ra": "frames/Card-ra.webp",
    "pendulum-normal": "frames/Card-pendulum-normal.webp",
    "pendulum-effect": "frames/Card-pendulum-effect.webp",
    "pendulum-ritual": "frames/Card-pendulum-ritual.webp",
    "pendulum-fusion": "frames/Card-pendulum-fusion.webp",
    "pendulum-synchro": "frames/Card-pendulum-synchro.webp",
    "pendulum-xyz": "frames/Card-pendulum-xyz.webp",
    "spell": "frames/Card-spell.webp",
    "trap": "frames/Card-trap.webp",
    "spell-icon": "frames/Card-spell-icon.webp",
    "trap-icon": "frames/Card-trap-icon.webp",
    "skill": "frames/Card-skill.webp",
}

# Link frames: one file per arrow combination, Link Rating printed on the frame.
LINK_ARROW_ORDER = ("TL", "T", "TR", "L", "R", "BL", "B", "BR")


def link_frame_path(arrows) -> str | None:
    """Asset path of the Link frame for the lit arrow codes, or None if none are lit."""
    lit = set(arrows or ())
    codes = [c for c in LINK_ARROW_ORDER if c in lit]
    if not codes:
        return None
    return f"frames/link frames/link-{len(codes)}/Card-link-{'-'.join(codes)}.webp"

ATTRIBUTE_FILES = {
    "DARK": "attributes/Dark_cn.webp",
    "LIGHT": "attributes/Light_cn.webp",
    "EARTH": "attributes/Earth_cn.webp",
    "WATER": "attributes/Water_cn.webp",
    "FIRE": "attributes/Fire_cn.webp",
    "WIND": "attributes/Wind_cn.webp",
    "DIVINE": "attributes/Divine_cn.webp",
    "SPELL": "attributes/Spell_cn.webp",
    "TRAP": "attributes/Trap_cn.webp",
}

ICON_FILES = {
    "level": "icons/Level1_Star.png",
    "rank": "icons/Rank1_Star.png",
    "dark-synchro": "icons/DarkSynchro1_Star.png",
    "quick-play": "icons/Quick-Play.webp",
    "continuous": "icons/Continuous.webp",
    "equip": "icons/Equip.webp",
    "field": "icons/Field.webp",
    "ritual": "icons/Ritual.webp",
    "counter": "icons/Counter.webp",
}

BACK_FILES = {
    "tcg": "backs/Back_card_yugioh_TCG.webp",
    "ocg": "backs/Back_card_yugioh_OCG.webp",
    "kr": "backs/Back_card_yugioh_KR.webp",
    "proxyforge": "backs/Back_card_yugioh_hd_ProxyForge.webp",
    "classic": "backs/Back_card_yugioh_hd.webp",
    "og": "backs/Back_card_yugioh_OG.webp",
    "masterduel": "backs/Back_card_yugioh_MasterDuel.webp",
    "hieroglyphs": "backs/Back_card_yugioh_Hieroglyphs.webp",
    "anime": "backs/Back_card_yugioh_Anime.webp",
}

FONT_FILES = {
    "title": "fonts/card-title.ttf",
    "type_bold": "fonts/card-type-bold.ttf",
    "effect": "fonts/card-effect.ttf",
    "lore_italic": "fonts/card-lore-italic.ttf",
    # Passcode, set code and bottom watermark
    "small_print": "fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF",
    # Edition texts; SPEED DUEL and DUEL TERMINAL in the second
    "edition": "fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF",
    "edition_wide": "fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf",
    "pendulum_scale": "fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf",
    "attribute": "fonts/Attribute-text-StoneSerifITCProBold.OTF",
}

# System fonts for characters the card fonts lack (such as ★ and ☆ in names), tried in order
# like the browser's own font fallback; files that are not there are skipped. Georgia comes
# first because the browser's font stacks name it right after the card font (it has ● but no
# ★); Hiragino Sans is the font Chromium falls back to for ★ on macOS.
_WINDOWS_FONTS = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
FALLBACK_FONT_FILES = [
    Path("/System/Library/Fonts/Supplemental/Georgia.ttf"),
    _WINDOWS_FONTS / "georgia.ttf",
    Path("/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc"),
    Path("/System/Library/Fonts/Apple Symbols.ttf"),
    _WINDOWS_FONTS / "seguisym.ttf",
    _WINDOWS_FONTS / "msgothic.ttc",
    _WINDOWS_FONTS / "arialuni.ttf",
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path("/usr/share/fonts/dejavu/DejaVuSans.ttf"),
    Path("/usr/share/fonts/TTF/DejaVuSans.ttf"),
    Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
]
