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
else:
    ROOT_DIR = Path(__file__).resolve().parent.parent

CLIENT_DIR = ROOT_DIR
ASSETS_DIR = ROOT_DIR / "assets"


def _absolute_cache_path(value: str | None) -> Path | None:
    if not value or "\0" in value:
        return None
    path = Path(value)
    return path if path.is_absolute() else None


def _artwork_cache_dir() -> Path | None:
    override = os.environ.get("PROXYFORGE_CACHE_DIR")
    if override is not None:
        base = _absolute_cache_path(override)
        return base / "artworks" if base is not None else None

    if sys.platform == "win32":
        base = _absolute_cache_path(os.environ.get("LOCALAPPDATA"))
        return base / "ProxyForge" / "Cache" / "artworks" if base is not None else None

    if sys.platform != "darwin":
        base = _absolute_cache_path(os.environ.get("XDG_CACHE_HOME"))
        if base is not None:
            return base / "ProxyForge" / "artworks"

    if os.environ.get("HOME") == "":
        return None
    try:
        home = _absolute_cache_path(str(Path.home()))
    except (OSError, RuntimeError):
        home = None
    if home is None or home == home.parent:
        return None
    base = home / "Library" / "Caches" if sys.platform == "darwin" else home / ".cache"
    return base / "ProxyForge" / "artworks"


ARTWORK_CACHE_DIR = _artwork_cache_dir()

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

ARTWORK_TRIM_VERSION = "artwork-trims-c6e7c8fa6709-v2"
ARTWORK_TRIM_SOURCES = {
    "border:artwork-foil": (
        "artwork trims/artwork-foil.png",
        "3709262b06203524058bb5940a34c5640594c04b8829a1275c3f39bf5db560ae",
    ),
    "border:artwork-platinum": (
        "artwork trims/artwork-platinum.png",
        "89e65115dacedad22b47a7d9d9b8a2f95ef0f3f472228f56f788232fea550873",
    ),
}

EFFECT_BORDER_VERSION = "effect-borders-c6e7c8fa6709"
EFFECT_BORDER_SOURCES = {
    "border:effect-foil": (
        "effect borders/foil.png",
        "e2815861851a90f97723eaba4ed3b5f6a16c9a68ddd8114f94085d80a25f144c",
    ),
    "border:effect-platinum": (
        "effect borders/platinum.png",
        "5e7a621337d32ecc769ced9de7ad7997a13f64ee1081c1a9ca3a58662481d4f4",
    ),
}

PENDULUM_PANEL_SOURCE = 'border:pendulum-panel'
PENDULUM_PANEL_VERSION = 'pendulum-panels-c6e7c8fa6709-v3'
PENDULUM_PANEL_PATH = 'pendulum panels/panels.webp'
PENDULUM_PANEL_SHA256 = '313f7c2b6fd5505a128ddf0d9cd50b5252608d37138ec7bc726751cea89ee17e'

PENDULUM_BACKGROUND_VERSION = 'styled-pendulum-backgrounds-1'
PENDULUM_BACKGROUND_SOURCES = {
    'border:pendulum-background/raviel': ('background frames/Card-raviel-pendulum.webp',
        '507ae0747ec1441dfec1d92b815e79b137a493f68092ccee74b4647941b6fe25'),
    'border:pendulum-background/uria': ('background frames/Card-uria-pendulum.webp',
        '2522d505eb5e8081dbccd81c7fa44591739a7a5b90d39714f6a0dfa9bf82bd97'),
    'border:pendulum-background/hamon': ('background frames/Card-hamon-pendulum.webp',
        'da3bd2bc5fdf9788d87f2ab73be02f48072c377180a1e82a2c12ecb88213dd3e'),
    'border:pendulum-background/zarc': ('background frames/Card-zarc-pendulum.webp',
        'f726d20e9aac9adda8cfcc0dcd0ec0aa56888ce5d77bc2d7bb591120b8c750f4'),
    'border:pendulum-background/rebirth': ('background frames/Card-rebirth-pendulum.webp',
        '3044aa174ddf8062e7981ab1c823fabd5b4ae6854ec58f8036657cb6cf342df9'),
}

SHARED_BORDER_SOURCES = {
    **{asset_id: (path, digest, PENDULUM_BACKGROUND_VERSION)
       for asset_id, (path, digest) in PENDULUM_BACKGROUND_SOURCES.items()},
    PENDULUM_PANEL_SOURCE: (PENDULUM_PANEL_PATH, PENDULUM_PANEL_SHA256, PENDULUM_PANEL_VERSION),
    **{asset_id: (path, digest, ARTWORK_TRIM_VERSION)
       for asset_id, (path, digest) in ARTWORK_TRIM_SOURCES.items()},
    **{asset_id: (path, digest, EFFECT_BORDER_VERSION)
       for asset_id, (path, digest) in EFFECT_BORDER_SOURCES.items()},
}

# P05's reviewed protected Link sources have distinct paired paths containing
# the same pinned bytes. These IDs do not imply a supported faded composition.
PROTECTED_LINK_VERSION = "p05-assets-b3f48d5f378e"
PROTECTED_LINK_SOURCES = {
    "border:normal": ("frames/borders/Card-border-normal.webp", "fbf76b13dca2e51b7884c4ca49dbfbf598796a7cbcaa1a327addceeef2827808"),
    "icon:link-protected/styled-divider": ("icons/link protected/Link-styled-divider.webp", "82bc1387a42fc89f89f833e0d2d1a61dc385d26d688156ebe091c84d364ce6d6"),
    "icon:link-protected/styled-link-label": ("icons/link protected/Link-styled-label.webp", "73d90ea100aec2bc7ed9c38c62c59be82414e8da90b9fa61758fddeabc0ad256"),
    "marker:link-protected-reference/TL/off": ("icons/link protected/Marker-reference-TL-off.webp", "e2e15f6da34b7b235aa53ad5e21fab2ee89f4b21676605ded66f8abd03b0f57f"),
    "marker:link-protected-reference/TL/on": ("icons/link protected/Marker-reference-TL-on.webp", "3795c9bf3599cfbcf54855f4dc9cd850f03d4c357a31c8d012ef1703cfe5a36e"),
    "marker:link-protected-reference/T/off": ("icons/link protected/Marker-reference-T-off.webp", "eaff98099e6420ec02837ac91361b049ceb047fcaec72f377869600cd0b98d88"),
    "marker:link-protected-reference/T/on": ("icons/link protected/Marker-reference-T-on.webp", "d2cb45fc8a1cce72788cab532b4720d6b7843ae5235d8ab71c966d11a61170da"),
    "marker:link-protected-reference/TR/off": ("icons/link protected/Marker-reference-TR-off.webp", "d26b3a5149fba53ce654f72bb29e6e50e57ed1d79b7ad1431e1e31c274dfa21c"),
    "marker:link-protected-reference/TR/on": ("icons/link protected/Marker-reference-TR-on.webp", "dc807a53fd078d86376a8187f7f8518e7ebd36fe96c5c59728a02a11755801e4"),
    "marker:link-protected-reference/L/off": ("icons/link protected/Marker-reference-L-off.webp", "92c6c50be98378cdf885d9a2a4d9de5646d69edcc8fa5d1f9b7518ffd5262eda"),
    "marker:link-protected-reference/L/on": ("icons/link protected/Marker-reference-L-on.webp", "5389d134051ae160f107a7d2f5303ed12ef6da77a8a01524a91c22bb5baa92a9"),
    "marker:link-protected-reference/R/off": ("icons/link protected/Marker-reference-R-off.webp", "68325f4869a62e788ff8553c619b91a47e617cbc39549884bcc19b1d2aae5502"),
    "marker:link-protected-reference/R/on": ("icons/link protected/Marker-reference-R-on.webp", "2193a8e5ad8dfad1b0e7e0fe03e651be1ed2b3e0ee1024adf36b87c56551438f"),
    "marker:link-protected-reference/BL/off": ("icons/link protected/Marker-reference-BL-off.webp", "cea6f99ef826065a538decb1f5c05a7713650974fdf012c4f7a079011299791e"),
    "marker:link-protected-reference/BL/on": ("icons/link protected/Marker-reference-BL-on.webp", "62723787bb2ac0b9fa7ca8099b08d05fa2890f770984e27f422008630c2964ce"),
    "marker:link-protected-reference/B/off": ("icons/link protected/Marker-reference-B-off.webp", "ace563d7622dac03bc74122528ae5f00289268fa84cb0338d8c78637ede1602d"),
    "marker:link-protected-reference/B/on": ("icons/link protected/Marker-reference-B-on.webp", "1856fd63da38c7772b0c75bfbcd39947eb55f3d2f6d3a3617c94674adc000bb0"),
    "marker:link-protected-reference/BR/off": ("icons/link protected/Marker-reference-BR-off.webp", "7d59a863a4f6cc160cfd0faaa38b4691d0dac00dfea4f5163afc4eed50a94f62"),
    "marker:link-protected-reference/BR/on": ("icons/link protected/Marker-reference-BR-on.webp", "c045fbc824bd698dde747aecead29bf64aca4cb2078412b356dbad54fab4ecde"),
    "icon:link-rating-glyph/0": ("icons/link protected/Link-rating-0-glyph.webp", "cedf79799546ff4268ab3e6842da3bd8e6a99e2b79f7e5bdf82bce65a3724a3a"),
}

# P05's separately reviewed frame, labels and glyphs 1–8 have distinct
# standard and Hi-Fi bytes. Keep the earlier same-byte revision above intact.
PROTECTED_LINK_VARIANT_VERSION = "p05-assets-19e2e9e4508d"
# Reviewed P08 generated pair. A future regeneration requires an explicit
# native rebind before optional masters can be admitted.
NATIVE_OPTIONAL_DECLARATION_SHA256 = "78e32900eb1ea7ec3b0a9f33e34ed0e3aaeb732bc32e009a39a8cc6e6287b21e"
NATIVE_OPTIONAL_EXPECTATION_SHA256 = "7c00f16b528843e35b1c5c304ddfae5fade836104c77eee30171872e37209f0c"
PROTECTED_LINK_VARIANT_SOURCES = {
    "frame:link/protected-base": ("frames/link frames/Card-link-protected-base.webp", "2f99a0beaf520b618ea1d4d8419eee146c2220036971525583dfe224db58ba77", "45ee88345e8bd1b647d564ca1bd1c57c699cf58ba14e820dd0eebb7910482372"),
    "icon:link-protected/atk-label": ("icons/link protected/Link-atk-label.webp", "e92d950b3697f359b18f6f436bfb0cf82ecf0c53db283c7fcad27f08168bc8a6", "140220cc39e350e2b9bcea6dbd06f39a788ffd114325b60648d98ab7804955db"),
    "icon:link-protected/auto-link-label": ("icons/link protected/Link-auto-label.webp", "940f5faea21a82070d792949ccd9ca83b8d75ffbde027c39afdc76f51d3e5846", "78f8e3073f088e3ec4c743baa212346c81506dc57d7b473e60e2f519b2e8251b"),
    "icon:link-rating-glyph/1": ("icons/link protected/Link-rating-1-glyph.webp", "8599aafdbab53e74724c9ef1335b8c5e99b675c8896a9e8a5222b501d4acbbfd", "7f660cab1ffbb1bd92cef0d460439bf4b078e481aa0b4d395678aded3f2d633e"),
    "icon:link-rating-glyph/2": ("icons/link protected/Link-rating-2-glyph.webp", "ad7539b2580b3bdce22bfd045d05e0a7e4780b099a1b5f5c4862f2b5db17fad9", "94c5eede2f1d13401a52f2efc9ab220634e9baa70dff2c1275a16a65c32d57e3"),
    "icon:link-rating-glyph/3": ("icons/link protected/Link-rating-3-glyph.webp", "6835d2b610905a8b9b1864bab360e509a031f1fd008135b42e03842d916c379d", "81baf8e3541a6d6f251b58eb69bd97b9caedbd60c79b8d564d534a6c92626bb7"),
    "icon:link-rating-glyph/4": ("icons/link protected/Link-rating-4-glyph.webp", "073ec181bd6aae13af7031c5477dd0793eb78f33a9427adad0b12d83f6d092a9", "9eae252de5cd40f2150ce38685ffd135f4a9bdbe60ecdf7a716437fc79883005"),
    "icon:link-rating-glyph/5": ("icons/link protected/Link-rating-5-glyph.webp", "87f4b9135e5402bdaf2c3610cbdcf0336035436ab0bd4217f4fa184f71155a9d", "e5f9250a3a0957ff60d6691df99a2b60b361005009670c6c7551e06dd851c42b"),
    "icon:link-rating-glyph/6": ("icons/link protected/Link-rating-6-glyph.webp", "1f5947da9b6ed0fbf2d82b6b9b7d434cc187e72310259ded14c215613f1b1909", "20b4555b30f1b191e8d1eab734e66ad751ab974cb20fc30b5bdcbed2bda4adeb"),
    "icon:link-rating-glyph/7": ("icons/link protected/Link-rating-7-glyph.webp", "40d3ce4b9880ee3e85d0af80a7db917daed8b3b9db5bf5e85ae902f865c954ee", "824e713bddce886835583a1b05404123870bfe3adb375f5bd2679ee34704fec0"),
    "icon:link-rating-glyph/8": ("icons/link protected/Link-rating-8-glyph.webp", "763073a772ef52bbd271d071010c7f94d774407680ea9832e0e3faf7f8693d84", "92d4647b12a1d45ad95369c03988dc710dff5ba585b6d374882326c88f31f334"),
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
    rels.extend(rel for rel, _digest in PROTECTED_LINK_SOURCES.values())
    rels.extend(rel for rel, _standard, _lossless in PROTECTED_LINK_VARIANT_SOURCES.values())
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
