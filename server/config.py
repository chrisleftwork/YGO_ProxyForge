from __future__ import annotations

import os
import stat
import sys
from functools import lru_cache
from itertools import combinations
from pathlib import Path
from typing import Any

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
    "pendulum-effect/medium": "frames/Card-pendulum-effect-medium.webp",
    "pendulum-effect/small": "frames/Card-pendulum-effect-small.webp",
    "pendulum-fusion/medium": "frames/Card-pendulum-fusion-medium.webp",
    "pendulum-fusion/small": "frames/Card-pendulum-fusion-small.webp",
    "pendulum-normal/medium": "frames/Card-pendulum-normal-medium.webp",
    "pendulum-normal/small": "frames/Card-pendulum-normal-small.webp",
    "pendulum-ritual/medium": "frames/Card-pendulum-ritual-medium.webp",
    "pendulum-ritual/small": "frames/Card-pendulum-ritual-small.webp",
    "pendulum-synchro/medium": "frames/Card-pendulum-synchro-medium.webp",
    "pendulum-synchro/small": "frames/Card-pendulum-synchro-small.webp",
    "pendulum-xyz/medium": "frames/Card-pendulum-xyz-medium.webp",
    "pendulum-xyz/small": "frames/Card-pendulum-xyz-small.webp",
    "style/hamon/link": "frames/Card-style-hamon-link.webp",
    "style/hamon/monster": "frames/Card-style-hamon-monster.webp",
    "style/hamon/pendulum": "frames/Card-style-hamon-pendulum.webp",
    "style/hamon/pendulum/medium": "frames/Card-style-hamon-pendulum-medium.webp",
    "style/hamon/pendulum/small": "frames/Card-style-hamon-pendulum-small.webp",
    "style/raviel/link": "frames/Card-style-raviel-link.webp",
    "style/raviel/monster": "frames/Card-style-raviel-monster.webp",
    "style/raviel/pendulum": "frames/Card-style-raviel-pendulum.webp",
    "style/raviel/pendulum/medium": "frames/Card-style-raviel-pendulum-medium.webp",
    "style/raviel/pendulum/small": "frames/Card-style-raviel-pendulum-small.webp",
    "style/rebirth/link": "frames/Card-style-rebirth-link.webp",
    "style/rebirth/monster": "frames/Card-style-rebirth-monster.webp",
    "style/rebirth/pendulum": "frames/Card-style-rebirth-pendulum.webp",
    "style/rebirth/pendulum/medium": "frames/Card-style-rebirth-pendulum-medium.webp",
    "style/rebirth/pendulum/small": "frames/Card-style-rebirth-pendulum-small.webp",
    "style/uria/link": "frames/Card-style-uria-link.webp",
    "style/uria/monster": "frames/Card-style-uria-monster.webp",
    "style/uria/pendulum": "frames/Card-style-uria-pendulum.webp",
    "style/uria/pendulum/medium": "frames/Card-style-uria-pendulum-medium.webp",
    "style/uria/pendulum/small": "frames/Card-style-uria-pendulum-small.webp",
    "style/zarc/link": "frames/Card-style-zarc-link.webp",
    "style/zarc/monster": "frames/Card-style-zarc-monster.webp",
    "style/zarc/pendulum": "frames/Card-style-zarc-pendulum.webp",
    "style/zarc/pendulum/medium": "frames/Card-style-zarc-pendulum-medium.webp",
    "style/zarc/pendulum/small": "frames/Card-style-zarc-pendulum-small.webp",
}

# Link frames: one file per arrow combination, Link Rating printed on the frame.
LINK_ARROW_ORDER = ("TL", "T", "TR", "L", "R", "BL", "B", "BR")
LINK_BASE_FILE = "frames/link frames/Card-link-base.webp"
MARKER_FILES = {
    f"link/{code}/{state}": f"icons/link markers/Marker-{code}-{state}.webp"
    for code in LINK_ARROW_ORDER for state in ("on", "off")
}
BORDER_FILES = {
    "foil": "frames/borders/Card-border-foil.webp",
    "platinum": "frames/borders/Card-border-platinum.webp",
}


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
    "LAUGH": "attributes/Laugh.webp",
    "MAGIC": "attributes/Magic.webp",
    "BOSS-1": "attributes/Boss-1.webp",
    "BOSS-2": "attributes/Boss-2.webp",
    "BOSS-3": "attributes/Boss-3.webp",
    "BOSS-START": "attributes/Boss-start.webp",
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
    **{f"link-rating/{n}": f"icons/link rating/Link-rating-{n}.webp" for n in range(9)},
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
    "ocg": "typography/ocg-df-leisho-3.ttf",
    "arial_bold": "typography/arial-bold.ttf",
    "link_rating": "fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf",
    # Passcode, set code and bottom watermark
    "small_print": "fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF",
    # Edition texts; SPEED DUEL and DUEL TERMINAL in the second
    "edition": "fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF",
    "edition_wide": "fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf",
    "pendulum_scale": "fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf",
    "attribute": "fonts/Attribute-text-StoneSerifITCProBold.OTF",
}

NAME_PATTERN_FILES = {
    f"type{n}": f"typography/finish-name-type{n}.png" for n in range(1, 10)
}

# Asset modes: "standard" is the lossy set above (Lo-Fi), "lossless" the optional masters (Hi-Fi)
ASSET_MODES = ("standard", "lossless")
# Folders whose files have a lossless master, plus the one back that has one (resolveAssetPath in js/assets.js)
_LOSSLESS_DIRS = ("frames/", "attributes/", "icons/")
LOSSLESS_ASSETS_UNAVAILABLE = "lossless_assets_unavailable"
REQUIRED_ASSET_UNAVAILABLE = "required_asset_unavailable"
ASSET_PLAN_CHANGED = "asset_plan_changed"


class AssetModeError(ValueError):
    """An assetMode value other than those in ASSET_MODES (or none)."""


class AssetPlanError(RuntimeError):
    """A card or PDF cannot be made with the images asked for. message is safe to show; issues has
    one entry per source concerned (see resolve_plan in server/assets.py)."""

    code = ""

    def __init__(self, message: str = "The card images asked for cannot be used.", issues: list | None = None):
        super().__init__(message)
        self.message = message
        self.issues = list(issues or ())


class LosslessAssetsUnavailableError(AssetPlanError):
    """A Hi-Fi file that the request needs is missing or cannot be used."""

    code = LOSSLESS_ASSETS_UNAVAILABLE


class RequiredAssetUnavailableError(AssetPlanError):
    """A standard or shared file that the request needs is missing or cannot be used."""

    code = REQUIRED_ASSET_UNAVAILABLE


class AssetPlanChangedError(AssetPlanError):
    """The failed sources of a mixed-quality job are not the ones its approval named. issues is the
    current list of the requested plan's failures, empty when everything can be used again."""

    code = ASSET_PLAN_CHANGED

    def __init__(self, issues: list | None = None):
        super().__init__("The unavailable card images changed. Nothing was made.", issues)


def normalize_asset_mode(mode: Any) -> str:
    """The asset mode a request asked for: None means "standard"; anything not in ASSET_MODES raises
    AssetModeError (normalizeAssetMode in js/assets.js)."""
    if mode is None:
        return "standard"
    if isinstance(mode, str) and mode in ASSET_MODES:
        return mode
    raise AssetModeError(f"Unknown assetMode {mode!r}; expected one of {', '.join(ASSET_MODES)}.")


def resolve_asset_path(rel: str, mode: Any = "standard") -> str:
    """The relative asset path to load in this mode. In "lossless" mode a frame, attribute or icon,
    or the Original YGO back, gets "lossless " before its first folder; every other path, and every
    path in "standard" mode, is returned unchanged (resolveAssetPath in js/assets.js)."""
    if normalize_asset_mode(mode) == "lossless" and (rel.startswith(_LOSSLESS_DIRS) or rel == BACK_FILES["og"]):
        return f"lossless {rel}"
    return rel


@lru_cache(maxsize=1)
def lossless_asset_paths() -> tuple[str, ...]:
    """Every lossless master the maps above can ask for, relative to ASSETS_DIR: the frames, a Link
    frame for each nonempty set of Link Arrows, the layered Link base and markers, the attributes,
    icons, borders and the Original YGO back (losslessAssetPaths in js/assets.js)."""
    rels = list(FRAME_FILES.values())
    rels.append(LINK_BASE_FILE)
    for n in range(1, len(LINK_ARROW_ORDER) + 1):
        rels.extend(link_frame_path(codes) for codes in combinations(LINK_ARROW_ORDER, n))
    rels.extend(ATTRIBUTE_FILES.values())
    rels.extend(ICON_FILES.values())
    rels.extend(MARKER_FILES.values())
    rels.extend(BORDER_FILES.values())
    rels.append(BACK_FILES["og"])
    return tuple(dict.fromkeys(resolve_asset_path(rel, "lossless") for rel in rels))


def lossless_assets_available(assets_dir: Path | None = None) -> bool:
    """Whether every lossless master is installed: each path of lossless_asset_paths() under
    assets_dir (ASSETS_DIR by default) is a regular file that is not empty. Checked anew on every
    call; a missing path or any filesystem error gives False."""
    root = ASSETS_DIR if assets_dir is None else Path(assets_dir)
    try:
        for rel in lossless_asset_paths():
            st = os.stat(root / rel)
            if not stat.S_ISREG(st.st_mode) or st.st_size <= 0:
                return False
    except OSError:
        return False
    return True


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
