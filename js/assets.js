/**
 * Asset sources, loading and caches
 * Loads local PNG/WebP templates, attribute icons, level/spell/trap icons, card backs and Web Fonts.
 *
 * Every frame, Link frame, attribute, icon, back and the effect-box logo is a named source (C04 v1):
 * an assetId such as "frame:effect", "frame:link/BL-BR", "attribute:DARK", "icon:level", "back:og"
 * or "logo:effect". A paired source has a Lo-Fi file and a Hi-Fi master; a shared source has one
 * file used in both modes. Each source is checked (fetched, decoded and, for full frames, looked at)
 * before anything uses or keeps it, and a source that fails says how (missing, load, decode,
 * invalid or timeout): a failure is never a silent null and never a blank frame.
 */

import { buildCorsSafeImageUrls } from './api.js';
import { ArtSourceError, captureCatalog, captureConvertedCatalog } from './art_sources.js';
import { BACKGROUND_FRAME_IDS, BACKGROUND_NAME_STRIP_HEIGHT, CARD_HEIGHT, CARD_WIDTH } from './art_placement.js';
import { checkLimit } from './project/archive.js';
import { ATTACHMENT_ID, IMAGE_MIMES, probeImage } from './project/attachments.js';

export let ASSET_BASE_URL = './assets';

export function setAssetBaseUrl(url) {
  ASSET_BASE_URL = String(url).replace(/\/+$/, '');
}

// Asset modes: Lo-Fi ('standard', the default) and Hi-Fi ('lossless'). In lossless mode the
// frames, attributes, icons and the Original YGO back come from the optional lossless masters
// ("assets/lossless frames/..." and so on); every other file is the same in both modes.
export const ASSET_MODE_STANDARD = 'standard';
export const ASSET_MODE_LOSSLESS = 'lossless';

/** How long one source may take to arrive and decode before it counts as failed ('timeout'). */
export const ASSET_FETCH_TIMEOUT_MS = 10000;

/**
 * The asset mode to use: a missing mode (undefined or null) is 'standard'. Any value other than
 * the two modes is a TypeError.
 */
export function normalizeAssetMode(mode) {
  if (mode === undefined || mode === null) return ASSET_MODE_STANDARD;
  if (mode === ASSET_MODE_STANDARD || mode === ASSET_MODE_LOSSLESS) return mode;
  throw new TypeError(`Unknown asset mode: ${String(mode)}`);
}

const FRAME_FILES = {
  normal: 'frames/Card-normal.webp',
  effect: 'frames/Card-effect.webp',
  ritual: 'frames/Card-ritual.webp',
  fusion: 'frames/Card-fusion.webp',
  synchro: 'frames/Card-synchro.webp',
  xyz: 'frames/Card-xyz.webp',
  token: 'frames/Card-token.webp',
  'token-no-stats': 'frames/Card-token-no-stats.webp',
  'dark-synchro': 'frames/Card-dark-synchro.webp',
  legendary: 'frames/Card-legendary.webp',
  'legendary-stats': 'frames/Card-legendary-stats.webp',
  obelisk: 'frames/Card-obelisk.webp',
  slifer: 'frames/Card-slifer.webp',
  ra: 'frames/Card-ra.webp',
  'pendulum-normal': 'frames/Card-pendulum-normal.webp',
  'pendulum-effect': 'frames/Card-pendulum-effect.webp',
  'pendulum-ritual': 'frames/Card-pendulum-ritual.webp',
  'pendulum-fusion': 'frames/Card-pendulum-fusion.webp',
  'pendulum-synchro': 'frames/Card-pendulum-synchro.webp',
  'pendulum-xyz': 'frames/Card-pendulum-xyz.webp',
  spell: 'frames/Card-spell.webp',
  trap: 'frames/Card-trap.webp',
  'spell-icon': 'frames/Card-spell-icon.webp',
  'trap-icon': 'frames/Card-trap-icon.webp',
  skill: 'frames/Card-skill.webp',
  'pendulum-effect/medium': 'frames/Card-pendulum-effect-medium.webp',
  'pendulum-effect/small': 'frames/Card-pendulum-effect-small.webp',
  'pendulum-fusion/medium': 'frames/Card-pendulum-fusion-medium.webp',
  'pendulum-fusion/small': 'frames/Card-pendulum-fusion-small.webp',
  'pendulum-normal/medium': 'frames/Card-pendulum-normal-medium.webp',
  'pendulum-normal/small': 'frames/Card-pendulum-normal-small.webp',
  'pendulum-ritual/medium': 'frames/Card-pendulum-ritual-medium.webp',
  'pendulum-ritual/small': 'frames/Card-pendulum-ritual-small.webp',
  'pendulum-synchro/medium': 'frames/Card-pendulum-synchro-medium.webp',
  'pendulum-synchro/small': 'frames/Card-pendulum-synchro-small.webp',
  'pendulum-xyz/medium': 'frames/Card-pendulum-xyz-medium.webp',
  'pendulum-xyz/small': 'frames/Card-pendulum-xyz-small.webp',
  'style/hamon/link': 'frames/Card-style-hamon-link.webp',
  'style/hamon/monster': 'frames/Card-style-hamon-monster.webp',
  'style/hamon/pendulum': 'frames/Card-style-hamon-pendulum.webp',
  'style/hamon/pendulum/medium': 'frames/Card-style-hamon-pendulum-medium.webp',
  'style/hamon/pendulum/small': 'frames/Card-style-hamon-pendulum-small.webp',
  'style/raviel/link': 'frames/Card-style-raviel-link.webp',
  'style/raviel/monster': 'frames/Card-style-raviel-monster.webp',
  'style/raviel/pendulum': 'frames/Card-style-raviel-pendulum.webp',
  'style/raviel/pendulum/medium': 'frames/Card-style-raviel-pendulum-medium.webp',
  'style/raviel/pendulum/small': 'frames/Card-style-raviel-pendulum-small.webp',
  'style/rebirth/link': 'frames/Card-style-rebirth-link.webp',
  'style/rebirth/monster': 'frames/Card-style-rebirth-monster.webp',
  'style/rebirth/pendulum': 'frames/Card-style-rebirth-pendulum.webp',
  'style/rebirth/pendulum/medium': 'frames/Card-style-rebirth-pendulum-medium.webp',
  'style/rebirth/pendulum/small': 'frames/Card-style-rebirth-pendulum-small.webp',
  'style/uria/link': 'frames/Card-style-uria-link.webp',
  'style/uria/monster': 'frames/Card-style-uria-monster.webp',
  'style/uria/pendulum': 'frames/Card-style-uria-pendulum.webp',
  'style/uria/pendulum/medium': 'frames/Card-style-uria-pendulum-medium.webp',
  'style/uria/pendulum/small': 'frames/Card-style-uria-pendulum-small.webp',
  'style/zarc/link': 'frames/Card-style-zarc-link.webp',
  'style/zarc/monster': 'frames/Card-style-zarc-monster.webp',
  'style/zarc/pendulum': 'frames/Card-style-zarc-pendulum.webp',
  'style/zarc/pendulum/medium': 'frames/Card-style-zarc-pendulum-medium.webp',
  'style/zarc/pendulum/small': 'frames/Card-style-zarc-pendulum-small.webp',
};

// Frames worth warming up at startup; the rest load on first use.
const PRELOAD_FRAMES = ['normal', 'effect', 'ritual', 'fusion', 'synchro', 'xyz', 'spell', 'trap'];

// Link frames: one file per arrow combination, with the Link Rating printed on it.
// Codes are listed in this fixed order in the file name, e.g. link-3/Card-link-TL-T-BR.webp
export const LINK_ARROW_ORDER = ['TL', 'T', 'TR', 'L', 'R', 'BL', 'B', 'BR'];

/** The lit arrow codes of a list, once each, in LINK_ARROW_ORDER. */
function litArrowCodes(arrows) {
  const lit = new Set(arrows || []);
  return LINK_ARROW_ORDER.filter((c) => lit.has(c));
}

/**
 * Returns the asset path of the Link frame for the given arrow codes, or null if none are lit.
 */
export function linkFramePath(arrows) {
  const codes = litArrowCodes(arrows);
  if (codes.length === 0) return null;
  return `frames/link frames/link-${codes.length}/Card-link-${codes.join('-')}.webp`;
}

const ATTRIBUTE_FILES = {
  DARK: 'attributes/Dark_cn.webp',
  LIGHT: 'attributes/Light_cn.webp',
  EARTH: 'attributes/Earth_cn.webp',
  WATER: 'attributes/Water_cn.webp',
  FIRE: 'attributes/Fire_cn.webp',
  WIND: 'attributes/Wind_cn.webp',
  DIVINE: 'attributes/Divine_cn.webp',
  SPELL: 'attributes/Spell_cn.webp',
  TRAP: 'attributes/Trap_cn.webp',
  LAUGH: 'attributes/Laugh.webp',
  MAGIC: 'attributes/Magic.webp',
  'BOSS-1': 'attributes/Boss-1.webp',
  'BOSS-2': 'attributes/Boss-2.webp',
  'BOSS-3': 'attributes/Boss-3.webp',
  'BOSS-START': 'attributes/Boss-start.webp',
};

const ICON_FILES = {
  level: 'icons/Level1_Star.png',
  rank: 'icons/Rank1_Star.png',
  'dark-synchro': 'icons/DarkSynchro1_Star.png',
  'quick-play': 'icons/Quick-Play.webp',
  continuous: 'icons/Continuous.webp',
  equip: 'icons/Equip.webp',
  field: 'icons/Field.webp',
  ritual: 'icons/Ritual.webp',
  counter: 'icons/Counter.webp',
};

export const BACK_FILES = {
  tcg: 'backs/Back_card_yugioh_TCG.webp',
  ocg: 'backs/Back_card_yugioh_OCG.webp',
  kr: 'backs/Back_card_yugioh_KR.webp',
  proxyforge: 'backs/Back_card_yugioh_hd_ProxyForge.webp',
  classic: 'backs/Back_card_yugioh_hd.webp',
  og: 'backs/Back_card_yugioh_OG.webp',
  masterduel: 'backs/Back_card_yugioh_MasterDuel.webp',
  hieroglyphs: 'backs/Back_card_yugioh_Hieroglyphs.webp',
  anime: 'backs/Back_card_yugioh_Anime.webp',
};

const LOGO_FILE = 'LogoDark.png';

const LOSSLESS_DIRS = ['frames/', 'attributes/', 'icons/'];

/** Whether a relative asset path has a lossless master (see resolveAssetPath). */
function hasLosslessMaster(rel) {
  return LOSSLESS_DIRS.some((dir) => rel.startsWith(dir)) || rel === BACK_FILES.og;
}

/**
 * The relative path of an asset in the given mode. In lossless mode a path under frames/,
 * attributes/ or icons/, or the Original YGO back, gets "lossless " put before its first folder:
 * frames/link frames/link-2/Card-link-BL-BR.webp becomes
 * lossless frames/link frames/link-2/Card-link-BL-BR.webp. Every other path is returned unchanged.
 * Must match resolve_asset_path in server/config.py.
 */
export function resolveAssetPath(rel, mode) {
  const m = normalizeAssetMode(mode);
  if (m !== ASSET_MODE_LOSSLESS || typeof rel !== 'string' || !hasLosslessMaster(rel)) return rel;
  return `lossless ${rel}`;
}

/**
 * The one URL of a relative asset path in the given mode: the base (without trailing slashes),
 * then each raw path segment encoded once, joined with literal slashes. Every check, preload,
 * picker image, load, retry and cache of a mapped file uses this URL (GH-11).
 */
export function assetUrl(rel, mode) {
  const segments = resolveAssetPath(rel, mode).split('/').map((s) => encodeURIComponent(s));
  return `${ASSET_BASE_URL}/${segments.join('/')}`;
}

// ---- Sources (C04 v1) ------------------------------------------------------------------------

export const VARIANT_LOSSLESS = 'lossless';
export const VARIANT_STANDARD = 'standard';
export const VARIANT_SHARED = 'shared';

/** Every named source: assetId -> { rel (Lo-Fi or only file), paired } */
const SOURCES = new Map();
for (const id of BACKGROUND_FRAME_IDS) {
  SOURCES.set(`frame:background/${id}`, { rel: backgroundFramePath(id), paired: false });
}

export function backgroundFramePath(id) {
  return `background frames/Card-${id}.webp`;
}
for (const [key, rel] of Object.entries(FRAME_FILES)) SOURCES.set(`frame:${key}`, { rel, paired: true });
for (let mask = 1; mask < 1 << LINK_ARROW_ORDER.length; mask++) {
  const codes = LINK_ARROW_ORDER.filter((_, i) => mask & (1 << i));
  SOURCES.set(`frame:link/${codes.join('-')}`, { rel: linkFramePath(codes), paired: true });
}
for (const [key, rel] of Object.entries(ATTRIBUTE_FILES)) SOURCES.set(`attribute:${key}`, { rel, paired: true });
for (const [key, rel] of Object.entries(ICON_FILES)) SOURCES.set(`icon:${key}`, { rel, paired: true });
for (const [key, rel] of Object.entries(BACK_FILES)) {
  SOURCES.set(`back:${key}`, { rel, paired: hasLosslessMaster(rel) });
}
SOURCES.set('logo:effect', { rel: LOGO_FILE, paired: false });
// C05 paired sources verified against the composition asset manifest.
SOURCES.set('frame:link/base', { rel: 'frames/link frames/Card-link-base.webp', paired: true });
for (const code of LINK_ARROW_ORDER) {
  for (const state of ['on', 'off']) {
    SOURCES.set(`marker:link/${code}/${state}`, {
      rel: `icons/link markers/Marker-${code}-${state}.webp`, paired: true,
    });
  }
}
for (let rating = 0; rating <= 8; rating++) {
  SOURCES.set(`icon:link-rating/${rating}`, {
    rel: `icons/link rating/Link-rating-${rating}.webp`, paired: true,
  });
}
for (const border of ['foil', 'platinum']) {
  SOURCES.set(`border:${border}`, { rel: `frames/borders/Card-border-${border}.webp`, paired: true });
}
const ARTWORK_TRIM_VERSION = 'artwork-trims-c6e7c8fa6709-v2';
for (const [finish, sha256] of [
  ['foil', '3709262b06203524058bb5940a34c5640594c04b8829a1275c3f39bf5db560ae'],
  ['platinum', '89e65115dacedad22b47a7d9d9b8a2f95ef0f3f472228f56f788232fea550873'],
]) {
  SOURCES.set(`border:artwork-${finish}`, { rel: `artwork trims/artwork-${finish}.png`, paired: false,
    version: ARTWORK_TRIM_VERSION, digests: { shared: sha256 }, appearanceRevision: 1 });
}

SOURCES.set('border:pendulum-panel', {
  rel: 'pendulum panels/panels.webp', paired: false, version: 'pendulum-panels-c6e7c8fa6709-v4',
  digests: { shared: '627774060f60990057b993ff67bb78e5048ed5427c4b0d83d998f57b19eeaa4b' }, appearanceRevision: 3,
});

const PENDULUM_BACKGROUND_VERSION = 'styled-pendulum-backgrounds-1';
for (const [style, sha256] of [
  ['raviel', '507ae0747ec1441dfec1d92b815e79b137a493f68092ccee74b4647941b6fe25'],
  ['uria', '2522d505eb5e8081dbccd81c7fa44591739a7a5b90d39714f6a0dfa9bf82bd97'],
  ['hamon', 'da3bd2bc5fdf9788d87f2ab73be02f48072c377180a1e82a2c12ecb88213dd3e'],
  ['zarc', 'f726d20e9aac9adda8cfcc0dcd0ec0aa56888ce5d77bc2d7bb591120b8c750f4'],
  ['rebirth', '3044aa174ddf8062e7981ab1c823fabd5b4ae6854ec58f8036657cb6cf342df9'],
]) {
  SOURCES.set(`border:pendulum-background/${style}`, { rel: `background frames/Card-${style}-pendulum.webp`, paired: false,
    version: PENDULUM_BACKGROUND_VERSION, digests: { shared: sha256 }, appearanceRevision: 4 });
}

const EFFECT_BORDER_VERSION = 'effect-borders-c6e7c8fa6709';
for (const [finish, sha256] of [
  ['foil', 'e2815861851a90f97723eaba4ed3b5f6a16c9a68ddd8114f94085d80a25f144c'],
  ['platinum', '5e7a621337d32ecc769ced9de7ad7997a13f64ee1081c1a9ca3a58662481d4f4'],
]) {
  SOURCES.set(`border:effect-${finish}`, { rel: `effect borders/${finish}.png`, paired: false,
    version: EFFECT_BORDER_VERSION, appearanceRevision: 2, digests: { shared: sha256 } });
}

for (let n = 1; n <= 9; n++) {
  SOURCES.set(`name-pattern:type${n}`, { rel: `typography/finish-name-type${n}.png`, paired: false });
}

// P05's protected Link materials are separate paired sources with identical reviewed bytes
// at their standard and lossless paths. Composition selects them only through its checked plan.
const PROTECTED_LINK_VERSION = 'p05-assets-b3f48d5f378e';
for (const [assetId, rel, sha256] of [
  ['border:normal', 'frames/borders/Card-border-normal.webp',
    'fbf76b13dca2e51b7884c4ca49dbfbf598796a7cbcaa1a327addceeef2827808'],
  ['icon:link-protected/styled-divider', 'icons/link protected/Link-styled-divider.webp',
    '82bc1387a42fc89f89f833e0d2d1a61dc385d26d688156ebe091c84d364ce6d6'],
  ['icon:link-protected/styled-link-label', 'icons/link protected/Link-styled-label.webp',
    '73d90ea100aec2bc7ed9c38c62c59be82414e8da90b9fa61758fddeabc0ad256'],
  ['marker:link-protected-reference/TL/off', 'icons/link protected/Marker-reference-TL-off.webp',
    'e2e15f6da34b7b235aa53ad5e21fab2ee89f4b21676605ded66f8abd03b0f57f'],
  ['marker:link-protected-reference/TL/on', 'icons/link protected/Marker-reference-TL-on.webp',
    '3795c9bf3599cfbcf54855f4dc9cd850f03d4c357a31c8d012ef1703cfe5a36e'],
  ['marker:link-protected-reference/T/off', 'icons/link protected/Marker-reference-T-off.webp',
    'eaff98099e6420ec02837ac91361b049ceb047fcaec72f377869600cd0b98d88'],
  ['marker:link-protected-reference/T/on', 'icons/link protected/Marker-reference-T-on.webp',
    'd2cb45fc8a1cce72788cab532b4720d6b7843ae5235d8ab71c966d11a61170da'],
  ['marker:link-protected-reference/TR/off', 'icons/link protected/Marker-reference-TR-off.webp',
    'd26b3a5149fba53ce654f72bb29e6e50e57ed1d79b7ad1431e1e31c274dfa21c'],
  ['marker:link-protected-reference/TR/on', 'icons/link protected/Marker-reference-TR-on.webp',
    'dc807a53fd078d86376a8187f7f8518e7ebd36fe96c5c59728a02a11755801e4'],
  ['marker:link-protected-reference/L/off', 'icons/link protected/Marker-reference-L-off.webp',
    '92c6c50be98378cdf885d9a2a4d9de5646d69edcc8fa5d1f9b7518ffd5262eda'],
  ['marker:link-protected-reference/L/on', 'icons/link protected/Marker-reference-L-on.webp',
    '5389d134051ae160f107a7d2f5303ed12ef6da77a8a01524a91c22bb5baa92a9'],
  ['marker:link-protected-reference/R/off', 'icons/link protected/Marker-reference-R-off.webp',
    '68325f4869a62e788ff8553c619b91a47e617cbc39549884bcc19b1d2aae5502'],
  ['marker:link-protected-reference/R/on', 'icons/link protected/Marker-reference-R-on.webp',
    '2193a8e5ad8dfad1b0e7e0fe03e651be1ed2b3e0ee1024adf36b87c56551438f'],
  ['marker:link-protected-reference/BL/off', 'icons/link protected/Marker-reference-BL-off.webp',
    'cea6f99ef826065a538decb1f5c05a7713650974fdf012c4f7a079011299791e'],
  ['marker:link-protected-reference/BL/on', 'icons/link protected/Marker-reference-BL-on.webp',
    '62723787bb2ac0b9fa7ca8099b08d05fa2890f770984e27f422008630c2964ce'],
  ['marker:link-protected-reference/B/off', 'icons/link protected/Marker-reference-B-off.webp',
    'ace563d7622dac03bc74122528ae5f00289268fa84cb0338d8c78637ede1602d'],
  ['marker:link-protected-reference/B/on', 'icons/link protected/Marker-reference-B-on.webp',
    '1856fd63da38c7772b0c75bfbcd39947eb55f3d2f6d3a3617c94674adc000bb0'],
  ['marker:link-protected-reference/BR/off', 'icons/link protected/Marker-reference-BR-off.webp',
    '7d59a863a4f6cc160cfd0faaa38b4691d0dac00dfea4f5163afc4eed50a94f62'],
  ['marker:link-protected-reference/BR/on', 'icons/link protected/Marker-reference-BR-on.webp',
    'c045fbc824bd698dde747aecead29bf64aca4cb2078412b356dbad54fab4ecde'],
  ['icon:link-rating-glyph/0', 'icons/link protected/Link-rating-0-glyph.webp',
    'cedf79799546ff4268ab3e6842da3bd8e6a99e2b79f7e5bdf82bce65a3724a3a'],
]) {
  SOURCES.set(assetId, { rel, paired: true, version: PROTECTED_LINK_VERSION,
    digests: { standard: sha256, lossless: sha256 } });
}

// The clean protected frame, labels and aligned glyphs 1–8 have distinct variant bytes.
const PROTECTED_LINK_VARIANT_VERSION = 'p05-assets-19e2e9e4508d';
for (const [assetId, rel, standardSha256, losslessSha256] of [
  ['frame:link/protected-base', 'frames/link frames/Card-link-protected-base.webp',
    '2f99a0beaf520b618ea1d4d8419eee146c2220036971525583dfe224db58ba77',
    '45ee88345e8bd1b647d564ca1bd1c57c699cf58ba14e820dd0eebb7910482372'],
  ['icon:link-protected/atk-label', 'icons/link protected/Link-atk-label.webp',
    'e92d950b3697f359b18f6f436bfb0cf82ecf0c53db283c7fcad27f08168bc8a6',
    '140220cc39e350e2b9bcea6dbd06f39a788ffd114325b60648d98ab7804955db'],
  ['icon:link-protected/auto-link-label', 'icons/link protected/Link-auto-label.webp',
    '940f5faea21a82070d792949ccd9ca83b8d75ffbde027c39afdc76f51d3e5846',
    '78f8e3073f088e3ec4c743baa212346c81506dc57d7b473e60e2f519b2e8251b'],
  ['icon:link-rating-glyph/1', 'icons/link protected/Link-rating-1-glyph.webp',
    '8599aafdbab53e74724c9ef1335b8c5e99b675c8896a9e8a5222b501d4acbbfd',
    '7f660cab1ffbb1bd92cef0d460439bf4b078e481aa0b4d395678aded3f2d633e'],
  ['icon:link-rating-glyph/2', 'icons/link protected/Link-rating-2-glyph.webp',
    'ad7539b2580b3bdce22bfd045d05e0a7e4780b099a1b5f5c4862f2b5db17fad9',
    '94c5eede2f1d13401a52f2efc9ab220634e9baa70dff2c1275a16a65c32d57e3'],
  ['icon:link-rating-glyph/3', 'icons/link protected/Link-rating-3-glyph.webp',
    '6835d2b610905a8b9b1864bab360e509a031f1fd008135b42e03842d916c379d',
    '81baf8e3541a6d6f251b58eb69bd97b9caedbd60c79b8d564d534a6c92626bb7'],
  ['icon:link-rating-glyph/4', 'icons/link protected/Link-rating-4-glyph.webp',
    '073ec181bd6aae13af7031c5477dd0793eb78f33a9427adad0b12d83f6d092a9',
    '9eae252de5cd40f2150ce38685ffd135f4a9bdbe60ecdf7a716437fc79883005'],
  ['icon:link-rating-glyph/5', 'icons/link protected/Link-rating-5-glyph.webp',
    '87f4b9135e5402bdaf2c3610cbdcf0336035436ab0bd4217f4fa184f71155a9d',
    'e5f9250a3a0957ff60d6691df99a2b60b361005009670c6c7551e06dd851c42b'],
  ['icon:link-rating-glyph/6', 'icons/link protected/Link-rating-6-glyph.webp',
    '1f5947da9b6ed0fbf2d82b6b9b7d434cc187e72310259ded14c215613f1b1909',
    '20b4555b30f1b191e8d1eab734e66ad751ab974cb20fc30b5bdcbed2bda4adeb'],
  ['icon:link-rating-glyph/7', 'icons/link protected/Link-rating-7-glyph.webp',
    '40d3ce4b9880ee3e85d0af80a7db917daed8b3b9db5bf5e85ae902f865c954ee',
    '824e713bddce886835583a1b05404123870bfe3adb375f5bd2679ee34704fec0'],
  ['icon:link-rating-glyph/8', 'icons/link protected/Link-rating-8-glyph.webp',
    '763073a772ef52bbd271d071010c7f94d774407680ea9832e0e3faf7f8693d84',
    '92d4647b12a1d45ad95369c03988dc710dff5ba585b6d374882326c88f31f334'],
]) {
  SOURCES.set(assetId, { rel, paired: true, version: PROTECTED_LINK_VARIANT_VERSION,
    digests: { standard: standardSha256, lossless: losslessSha256 } });
}

/** Whether an assetId names a source of the inventory. */
export function isKnownSource(assetId) {
  return SOURCES.has(assetId);
}

/** 'paired' or 'shared' for a known source, null otherwise. */
export function sourceVariants(assetId) {
  const src = SOURCES.get(assetId);
  return src ? (src.paired ? 'paired' : 'shared') : null;
}

/** First-party shared surfaces introduced after the saved finish selection. */
export function appearanceSourceIdentity(assetId) {
  const src = SOURCES.get(assetId);
  if (!src?.appearanceRevision) return null;
  return Object.freeze({ kind: 'render', id: assetId, version: src.version, path: `assets/${src.rel}`,
    sha256: src.digests.shared, revision: src.appearanceRevision });
}

/** Whether a source's pixels must pass the full-frame check (frames and Link rating donors). */
function isFullFrame(assetId) {
  return assetId.startsWith('frame:');
}

/** The variant a source is drawn from in a mode: a shared source is always 'shared'. */
export function variantFor(assetId, mode) {
  const m = normalizeAssetMode(mode);
  if (sourceVariants(assetId) !== 'paired') return VARIANT_SHARED;
  return m === ASSET_MODE_LOSSLESS ? VARIANT_LOSSLESS : VARIANT_STANDARD;
}

/** The URL of a source's variant (see assetUrl), or null for an unknown source. */
export function sourceUrl(assetId, variant) {
  const src = SOURCES.get(assetId);
  if (!src) return null;
  return assetUrl(src.rel, variant === VARIANT_LOSSLESS ? ASSET_MODE_LOSSLESS : ASSET_MODE_STANDARD);
}

/** The relative path (unencoded) of a source's variant, or null for an unknown source. */
export function sourcePath(assetId, variant) {
  const src = SOURCES.get(assetId);
  if (!src) return null;
  return resolveAssetPath(src.rel, variant === VARIANT_LOSSLESS ? ASSET_MODE_LOSSLESS : ASSET_MODE_STANDARD);
}

const losslessIdentityFields = ['kind', 'id', 'version', 'path', 'sha256'];

function exactLosslessIdentity(identity) {
  return identity !== null && typeof identity === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(identity)) && Object.isFrozen(identity) &&
    Reflect.ownKeys(identity).length === losslessIdentityFields.length &&
    losslessIdentityFields.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(identity, key);
      return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
    }) && typeof identity.sha256 === 'string' && /^[0-9a-f]{64}$/.test(identity.sha256);
}

/** The separately published optional authority is content expectation only.
 * The caller supplies the digest of its actual independently checked raw
 * declaration and the kind/id/version of its mandatory canonical base row.
 * Older generated modules intentionally provide no positive authority. */
export async function loadCheckedLosslessAuthority() {
  const module = await import('./runtime_history_expectation.js').catch(() => null);
  const reference = module?.referenceExpectation;
  const declarationSha256 = reference?.declarationSha256;
  if (!reference || !Object.isFrozen(reference) || typeof declarationSha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(declarationSha256) || typeof module.losslessExpectation !== 'function') return null;
  const lookup = (digest, kind, id, version) => {
    if (digest !== declarationSha256 || sourceVariants(id) !== 'paired' ||
        kind !== (id.startsWith('frame:') ? 'frame' : 'render') ||
        typeof version !== 'string' || !version) return null;
    const source = SOURCES.get(id);
    if (source.version && source.version !== version) return null;
    const path = `assets/${sourcePath(id, VARIANT_LOSSLESS)}`;
    let identity;
    try {
      identity = module.losslessExpectation(digest, kind, id, version, path);
    } catch {
      return null;
    }
    if (!exactLosslessIdentity(identity) || identity.kind !== kind || identity.id !== id ||
        identity.version !== version || identity.path !== path ||
        (source.version && identity.sha256 !== source.digests?.[VARIANT_LOSSLESS])) return null;
    return identity;
  };
  return Object.freeze({
    declarationSha256, lookup,
    matches(digest, identity) {
      if (!exactLosslessIdentity(identity)) return false;
      const expected = lookup(digest, identity.kind, identity.id, identity.version);
      return expected !== null && losslessIdentityFields.every((key) => expected[key] === identity[key]);
    },
  });
}

/**
 * The assetId of a card's frame. A Link card with lit arrows uses the frame of those arrows. A
 * Link card with none needs the Link base (P05 C05 clarification A). Any unknown type
 * names a source that does not exist, so it fails as
 * missing: it is never drawn with another frame.
 */
export function frameAssetId(frameType, linkArrows) {
  if (frameType === 'link') {
    const codes = litArrowCodes(linkArrows);
    return codes.length > 0 ? `frame:link/${codes.join('-')}` : 'frame:link/base';
  }
  return `frame:${frameType}`;
}

/** The source of a printed back, or null for none or a custom image (user bytes, not a source). */
export function backSource(backMode) {
  return Object.hasOwn(BACK_FILES, backMode) ? `back:${backMode}` : null;
}

/**
 * Every lossless master the app can use, as relative paths ("lossless frames/Card-normal.webp", ...),
 * derived from the registered paired sources, including C05 additions. Must match
 * lossless_asset_paths in server/config.py and the approved package inventory.
 */
export function losslessAssetPaths() {
  return [...SOURCES.values()]
    .filter((source) => source.paired)
    .map((source) => resolveAssetPath(source.rel, ASSET_MODE_LOSSLESS));
}

// ---- Typed failures --------------------------------------------------------------------------

/**
 * A source that could not be used: failures lists { variant, reason } (reason 'missing', 'load',
 * 'decode', 'invalid' or 'timeout'), the last one the one that ended the attempt. results, when
 * set, holds the per-source results (C04) of the card or job it stopped. path and url are local
 * diagnostics only: never shown in the page.
 */
export class AssetSourceError extends Error {
  constructor(assetId, failures, { message, path = null, url = null, results = null, cause } = {}) {
    super(message ?? `Asset source unavailable: ${assetId}`, cause === undefined ? undefined : { cause });
    this.name = 'AssetSourceError';
    this.assetId = assetId;
    this.failures = failures;
    const last = failures[failures.length - 1] ?? {};
    this.variant = last.variant ?? null;
    this.reason = last.reason ?? null;
    this.path = path;
    this.url = url;
    this.results = results;
  }
}

/** A lossless master that could not be used. Never a silent null: the card is not drawn with it. */
export class LosslessAssetError extends AssetSourceError {
  constructor(path, url, { assetId = null, reason = 'load', cause } = {}) {
    super(assetId, [{ variant: VARIANT_LOSSLESS, reason }], {
      message: `Lossless asset could not be loaded: ${path}`,
      path,
      url,
      cause,
    });
    this.name = 'LosslessAssetError';
  }
}

function sourceError(assetId, variant, reason, cause) {
  const path = sourcePath(assetId, variant);
  const url = sourceUrl(assetId, variant);
  if (variant === VARIANT_LOSSLESS) return new LosslessAssetError(path, url, { assetId, reason, cause });
  return new AssetSourceError(assetId, [{ variant, reason }], {
    message: `Asset source unavailable (${reason}): ${assetId}`,
    path,
    url,
    cause,
  });
}

// ---- Checks ----------------------------------------------------------------------------------

/**
 * Whether a WebP file's bytes hold all that its RIFF header declares. A cut-off file (GH-03: the
 * first 300 bytes of a frame) can decode as an empty picture without any error.
 */
export function webpExtentOk(bytes) {
  if (bytes.length < 12) return false;
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
  const declared = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
  return 8 + declared <= bytes.length;
}

/**
 * Whether a full frame's own pixels (RGBA, as decoded, before any processing) are visible where
 * every stock frame is: at least 1% of the pixels with alpha 128 or more in each full-width band
 * of height max(1, floor(height / 10)) at the top and at the bottom. A fully transparent or
 * nearly empty decode fails; a transparent artwork window or corners do not matter.
 */
export function frameBandsVisible(data, width, height) {
  if (!(width > 0 && height > 0) || !data || data.length < width * height * 4) return false;
  const band = Math.max(1, Math.floor(height / 10));
  const need = Math.ceil((width * band) / 100);
  const count = (top) => {
    let n = 0;
    for (let y = top; y < top + band; y++) {
      for (let o = y * width * 4 + 3, end = o + width * 4; o < end; o += 4) if (data[o] >= 128) n++;
    }
    return n;
  };
  return count(0) >= need && count(height - band) >= need;
}

const MIME_BY_EXT = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function mimeOf(rel) {
  const ext = /\.([a-z0-9]+)$/i.exec(rel)?.[1]?.toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

// ---- Loading ---------------------------------------------------------------------------------

/**
 * Punches out an opaque white artwork window from lossy WebP/JPEG card frames using a fast
 * flood-fill from the artwork center, with 1px edge anti-aliasing. Works on the frame's own pixels
 * read once (imgData, on canvas): if the frame already has transparency in the center, returns img
 * unchanged.
 */
function punchFrameWindow(img, canvas, ctx, imgData) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const cx = Math.floor(w * 0.5);
  const cy = Math.floor(h * 0.44);
  const data = imgData.data;

  const centerIdx = (cy * w + cx) * 4;
  // Already transparent in the artwork window
  if (data[centerIdx + 3] < 200) {
    return img;
  }

  // Only process if the center is near-white (opaque placeholder window)
  if (data[centerIdx] < 220 || data[centerIdx + 1] < 220 || data[centerIdx + 2] < 220) {
    return img;
  }

  // Restrict flood-fill strictly inside the artwork box bounds so outer frame/Synchro white is untouched
  // (wide enough for the Pendulum artwork window, which runs almost edge to edge)
  const minX = Math.floor(w * 0.05);
  const maxX = Math.ceil(w * 0.95);
  const minY = Math.floor(h * 0.16);
  const maxY = Math.ceil(h * 0.72);

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array((maxX - minX + 1) * (maxY - minY + 1));
  let head = 0;
  let tail = 0;

  const startPos = cy * w + cx;
  visited[startPos] = 1;
  queue[tail++] = startPos;

  const isNearWhite = (pixelIdx) => {
    const o = pixelIdx * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return minC >= 205 && (maxC - minC) <= 32;
  };

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % w;
    const py = (pos - px) / w;
    const o = pos * 4;

    if (isNearWhite(pos)) {
      data[o + 3] = 0;

      if (px > minX) {
        const n = pos - 1;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (px < maxX) {
        const n = pos + 1;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (py > minY) {
        const n = pos - w;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (py < maxY) {
        const n = pos + w;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
    } else {
      // Soft feather 1px anti-aliased light grey edge bordering the white cutout
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const lum = (r + g + b) / 3;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 180 && sat < 32) {
        data[o + 3] = Math.max(0, Math.min(255, Math.round((215 - lum) * 6)));
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Checks a decoded full frame on its own pixels, then removes its artwork window (see
 * punchFrameWindow). Throws 'invalid' (as a string) when it cannot be read or is not visible.
 */
function checkedFrame(img, assetId) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  let canvas;
  let ctx;
  let imgData;
  try {
    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    throw 'invalid';
  }
  if (assetId.startsWith('frame:background/')) {
    if (w !== CARD_WIDTH || h !== CARD_HEIGHT + BACKGROUND_NAME_STRIP_HEIGHT ||
        !frameBandsVisible(imgData.data, CARD_WIDTH, CARD_HEIGHT)) throw 'invalid';
    return img;
  }
  if (!frameBandsVisible(imgData.data, w, h)) throw 'invalid';
  return punchFrameWindow(img, canvas, ctx, imgData);
}

/**
 * Decodes image bytes (a Blob) into an image element, through an object URL of exactly those
 * bytes, let go of once it has loaded. An element, not an ImageBitmap: scaled on a canvas, an
 * ImageBitmap draws other pixels than the element the views and PDFs have always drawn. Rejects
 * when the browser cannot decode the bytes.
 */
function decodeImageBlobSource(blob, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Image decoding cancelled'));
      return;
    }
    const img = new Image();
    const url = URL.createObjectURL(blob);
    const finish = () => {
      signal?.removeEventListener('abort', abort);
      img.onload = null;
      img.onerror = null;
      URL.revokeObjectURL(url);
    };
    const abort = () => {
      finish();
      img.removeAttribute('src');
      reject(new Error('Image decoding cancelled'));
    };
    img.onload = () => {
      finish();
      resolve({ image: img, url });
    };
    img.onerror = () => {
      finish();
      reject(new Error('Image could not be decoded'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      img.src = url;
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

/** Existing image-only API. The private decoder also keeps the actual minted object URL. */
export function decodeImageBlob(blob, signal) {
  return decodeImageBlobSource(blob, signal).then(({ image }) => image);
}

async function checkedMaterialDigest(bytes, expected) {
  let digest;
  try {
    digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  } catch {
    throw 'load';
  }
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (sha256 !== expected) throw 'invalid';
  return sha256;
}

/** Decode a private copy of already retained material, with no installed-file read. */
async function prepareRetainedImage(material, bytes, { sha256, mime, dimensions, assetId, failure, signal }) {
  material.assertCurrent();
  if (!(bytes instanceof Uint8Array)) throw failure('invalid');
  if (!bytes.byteLength) throw failure('missing');
  const retained = new Uint8Array(bytes);
  const controller = new AbortController();
  let image = null;
  let original = null;
  let canvasContext = null;
  let decodedUrl;
  let width;
  let height;
  let retired = false;
  let invalidated = false;
  const invalidate = () => { invalidated = true; };
  const assertOwner = () => {
    if (signal?.aborted) throw Object.assign(new Error('Image preparation abandoned'), { name: 'AbortError' });
    material.assertCurrent();
  };
  const assertCurrent = () => {
    assertOwner();
    if (retired || invalidated || !original?.complete || original.src !== decodedUrl ||
        original.currentSrc !== decodedUrl || original.srcset !== '' || original.naturalWidth !== width ||
        original.naturalHeight !== height || original.width !== width || original.height !== height ||
        image?.width !== width || image?.height !== height || canvasContext?.isContextLost?.()) {
      invalidated = true;
      throw failure('invalid');
    }
  };
  const release = () => {
    retired = true;
    const failures = [];
    if (image && image !== original) {
      for (const event of ['contextlost', 'contextrestored']) {
        try { image.removeEventListener(event, invalidate); } catch (error) { failures.push(error); }
      }
      try {
        image.width = 0;
        image.height = 0;
      } catch (error) { failures.push(error); }
    }
    try { original?.removeAttribute('srcset'); } catch (error) { failures.push(error); }
    try { original?.removeAttribute('src'); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Checked image cleanup failed');
  };
  let timer;
  let rejectStop;
  const stop = new Promise((_, reject) => { rejectStop = reject; });
  const abort = () => {
    controller.abort();
    rejectStop('load');
  };
  assertOwner();
  signal?.addEventListener('abort', abort, { once: true });
  timer = setTimeout(() => {
    controller.abort();
    rejectStop('timeout');
  }, ASSET_FETCH_TIMEOUT_MS);
  const work = (async () => {
    await checkedMaterialDigest(retained, sha256);
    assertOwner();
    if (controller.signal.aborted) throw 'timeout';
    if (mime === 'image/webp' && !webpExtentOk(retained)) throw 'invalid';
    let decoded;
    try {
      decoded = await decodeImageBlobSource(new Blob([retained], { type: mime }), controller.signal);
    } catch {
      throw controller.signal.aborted ? 'timeout' : 'decode';
    }
    original = decoded.image;
    decodedUrl = decoded.url;
    width = original.naturalWidth;
    height = original.naturalHeight;
    assertOwner();
    if (controller.signal.aborted) throw 'timeout';
    if (!(width > 0 && height > 0) || (dimensions &&
        (width !== dimensions.widthPx || height !== dimensions.heightPx))) throw 'invalid';
    image = assetId && isFullFrame(assetId) ? checkedFrame(original, assetId) : original;
    if (image !== original) {
      image.addEventListener('contextlost', invalidate);
      image.addEventListener('contextrestored', invalidate);
      canvasContext = image.getContext('2d');
      if (!canvasContext) throw 'invalid';
    }
    assertCurrent();
    return Object.freeze({ image, assertCurrent, release });
  })();
  try {
    const prepared = await Promise.race([work, stop]);
    prepared.assertCurrent();
    return prepared;
  } catch (error) {
    try {
      release();
    } catch (cleanup) {
      const primary = typeof error === 'string' ? failure(error) : error;
      const combined = new AggregateError([primary, cleanup], 'Checked image preparation and cleanup failed');
      combined.retryCleanup = release;
      throw combined;
    }
    assertOwner();
    throw typeof error === 'string' ? failure(error) : error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/** The exact selected image from an accepted material lease. The owner retains the
 * returned handle until its last paint or encode and calls release() on every terminal path. */
export async function prepareCheckedImageSource(material, assetId, variant, signal, assessmentIdentity) {
  material.assertCurrent();
  const failure = (reason) => sourceError(assetId, variant, reason);
  const variants = sourceVariants(assetId);
  if (!variants || (variants === 'shared' ? variant !== VARIANT_SHARED :
      variant !== VARIANT_STANDARD && variant !== VARIANT_LOSSLESS)) throw failure('invalid');
  const kind = assetId.startsWith('frame:') ? 'frame' : 'render';
  const rel = sourcePath(assetId, variant);
  // A quality assessment retains both paired files. Normal composition still
  // requires exactly one selected entry for the source.
  const entries = material.entries.filter((entry) => entry.kind === kind && entry.id === assetId &&
    (assessmentIdentity === undefined || entry.path === `assets/${rel}`));
  const entry = entries[0];
  if (entries.length !== 1 || !Object.isFrozen(entry) || entry.path !== `assets/${rel}` ||
      (assessmentIdentity !== undefined && entry !== assessmentIdentity) ||
      typeof entry.version !== 'string' || !entry.version || typeof entry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(entry.sha256)) throw failure('invalid');
  const source = SOURCES.get(assetId);
  if (source.version && (entry.version !== source.version || entry.sha256 !== source.digests?.[variant])) {
    throw failure('invalid');
  }
  if (variant === VARIANT_LOSSLESS) {
    const authority = await loadCheckedLosslessAuthority();
    if (signal?.aborted) throw Object.assign(new Error('Image preparation abandoned'), { name: 'AbortError' });
    material.assertCurrent();
    if (!authority || !authority.matches(material.declarationSha256, entry)) {
      throw new TypeError('Checked optional lossless identity unavailable');
    }
  }
  const prepared = await prepareRetainedImage(material, material.copyBytes(entry), {
    sha256: entry.sha256, mime: mimeOf(rel), assetId, failure, signal,
  });
  return Object.freeze({ ...prepared, material, identity: entry, assetId, variant });
}

/** The exact selected C07 original (including an accepted custom back) from the same lease. */
export async function prepareCheckedOriginalImage(material, attachmentId, signal) {
  material.assertCurrent();
  const failure = (reason) => reason === 'timeout'
    ? new ArtSourceError('unavailable', 'timeout') : new ArtSourceError('unusable', 'damaged');
  const rows = material.art?.rows?.filter((row) => row.id === attachmentId);
  const row = rows?.[0];
  if (typeof attachmentId !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(attachmentId) ||
      rows?.length !== 1 || !Object.isFrozen(row) || !['image/png', 'image/jpeg', 'image/webp'].includes(row.mime) ||
      ![row.widthPx, row.heightPx, row.byteLength].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw failure('invalid');
  }
  const bytes = material.copyOriginal(attachmentId);
  if (bytes?.byteLength !== row.byteLength) throw failure('invalid');
  const prepared = await prepareRetainedImage(material, bytes, {
    sha256: attachmentId.slice('sha256:'.length), mime: row.mime, dimensions: row, failure, signal,
  });
  return Object.freeze({ ...prepared, material, identity: row, attachmentId });
}

const roleAttachmentFields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
const roleImageFailure = (reason) => reason === 'timeout'
  ? new ArtSourceError('unavailable', 'timeout') : new ArtSourceError('unusable', 'damaged');
const isRoleAttachment = (row) => row !== null && typeof row === 'object' && Object.isFrozen(row) &&
  Reflect.ownKeys(row).length === roleAttachmentFields.length && roleAttachmentFields.every((key) => {
    const field = Object.getOwnPropertyDescriptor(row, key);
    return field?.enumerable && Object.hasOwn(field, 'value');
  });

/** Decode the current App-issued selected catalog picture from its retained bytes. */
export async function prepareRetainedCatalogBaseImage(retainedArtwork) {
  const deadline = performance.now() + ASSET_FETCH_TIMEOUT_MS;
  if (!retainedArtwork || !Object.isFrozen(retainedArtwork) ||
      typeof retainedArtwork.isCurrent !== 'function' ||
      typeof retainedArtwork.copyBytes !== 'function' ||
      !(retainedArtwork.signal instanceof AbortSignal)) throw roleImageFailure('invalid');

  const { signal, attachment, pictureOrigin, selection, selectedAddress, requestAddress, responseAddress } = retainedArtwork;
  const converted = pictureOrigin === 'catalog-converted-jpeg';
  if ((!converted && pictureOrigin !== 'direct-catalog-original') ||
      typeof selectedAddress !== 'string' || !selectedAddress || selection?.address !== selectedAddress ||
      typeof requestAddress !== 'string' || !requestAddress ||
      requestAddress !== (converted ? selection.artworkUrl : selectedAddress) ||
      typeof responseAddress !== 'string' || !responseAddress ||
      (converted && responseAddress !== requestAddress)) throw roleImageFailure('invalid');

  if (!isRoleAttachment(attachment) || typeof attachment.id !== 'string' || !ATTACHMENT_ID.test(attachment.id) ||
      !IMAGE_MIMES.includes(attachment.mime) || (converted && attachment.mime !== 'image/jpeg') ||
      ![attachment.byteLength, attachment.widthPx, attachment.heightPx].every((value) =>
        Number.isSafeInteger(value) && value > 0)) throw roleImageFailure('invalid');

  const cancelled = () => new ArtSourceError('cancelled', 'cancelled');
  const pending = new Set();
  let retired = false;
  let snapshot;
  let image;
  let blobUrl;

  const assertLease = () => {
    if (retired || signal.aborted || retainedArtwork.isCurrent() !== true) {
      retired = true;
      throw cancelled();
    }
  };
  const assertPreparing = () => {
    assertLease();
    if (performance.now() >= deadline) throw roleImageFailure('timeout');
  };
  const assertCurrent = () => {
    assertLease();
    if (!convertedImageMatches(image, blobUrl, attachment)) {
      retired = true;
      throw roleImageFailure('invalid');
    }
  };

  const dispose = (cleanup) => {
    cleanup();
    pending.delete(cleanup);
  };
  const release = () => {
    retired = true;
    snapshot = null;
    const failures = [];
    for (const cleanup of pending) {
      try { dispose(cleanup); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Retained catalog picture cleanup failed');
  };

  const prepare = async () => {
    assertPreparing();
    checkLimit('sourceBytes', attachment.byteLength, { member: attachment.id });
    checkLimit('sourcePixels', attachment.widthPx * attachment.heightPx, { member: attachment.id });
    snapshot = retainedArtwork.copyBytes();
    assertPreparing();
    if (!(snapshot instanceof Uint8Array) || snapshot.byteLength !== attachment.byteLength) {
      throw roleImageFailure('invalid');
    }
    const probe = probeImage(snapshot);
    if (probe.mime !== attachment.mime || probe.widthPx !== attachment.widthPx ||
        probe.heightPx !== attachment.heightPx ||
        (probe.mime === 'image/webp' && !webpExtentOk(snapshot))) throw roleImageFailure('invalid');

    assertPreparing();
    try {
      await checkedMaterialDigest(snapshot, attachment.id.slice('sha256:'.length));
    } catch (reason) {
      throw roleImageFailure(reason);
    }
    assertPreparing();

    image = new Image();
    const blob = new Blob([snapshot], { type: attachment.mime });
    blobUrl = URL.createObjectURL(blob);
    const revoke = () => URL.revokeObjectURL(blobUrl);
    pending.add(revoke);
    pending.add(() => image.removeAttribute('srcset'));
    pending.add(() => image.removeAttribute('src'));
    assertPreparing();
    image.src = blobUrl;
    try {
      await image.decode();
    } catch (cause) {
      throw new ArtSourceError('unusable', 'damaged', { cause });
    }
    assertPreparing();
    assertCurrent();
    dispose(revoke);
  };

  let rejectStop;
  const stop = new Promise((_, reject) => { rejectStop = reject; });
  const abort = () => rejectStop(cancelled());
  try {
    assertPreparing();
    const detachAbort = () => signal.removeEventListener('abort', abort);
    pending.add(detachAbort);
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => rejectStop(roleImageFailure('timeout')),
      Math.max(0, deadline - performance.now()));
    const clearTimer = () => clearTimeout(timer);
    pending.add(clearTimer);

    await Promise.race([prepare(), stop]);
    dispose(clearTimer);
    dispose(detachAbort);
    assertPreparing();
    assertCurrent();

    return Object.freeze({
      retainedArtwork, signal, attachment, image, assertCurrent, release,
      copyBytes() {
        try {
          assertCurrent();
          const copy = new Uint8Array(snapshot);
          assertCurrent();
          return copy;
        } catch {
          return null;
        }
      },
    });
  } catch (primary) {
    try {
      release();
    } catch (cleanup) {
      const failure = new AggregateError([primary, cleanup], 'Retained catalog preparation and cleanup failed');
      failure.retryCleanup = release;
      throw failure;
    }
    throw primary;
  }
}

/** Match metadata to the material-owned row. This alone grants no byte or paint access. */
function checkedRoleImageRow(material, hostAttachment) {
  const rows = material.art?.rows;
  if (!Array.isArray(rows) || !Object.isFrozen(rows) || !isRoleAttachment(hostAttachment) ||
      typeof hostAttachment.id !== 'string' || !ATTACHMENT_ID.test(hostAttachment.id)) {
    throw roleImageFailure('invalid');
  }
  const matches = rows.filter((row) => row?.id === hostAttachment.id);
  const row = matches[0];
  if (matches.length !== 1 || !isRoleAttachment(row) ||
      !roleAttachmentFields.every((key) => Object.is(row[key], hostAttachment[key])) ||
      !IMAGE_MIMES.includes(row.mime) ||
      ![row.byteLength, row.widthPx, row.heightPx].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw roleImageFailure('invalid');
  }
  checkLimit('sourceBytes', row.byteLength, { member: row.id });
  checkLimit('sourcePixels', row.widthPx * row.heightPx, { member: row.id });
  return row;
}

const frozenLiveImageRecord = (value) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.isFrozen(value);
const frozenLiveImageList = (value) => Array.isArray(value) && Object.isFrozen(value);
const sameLiveImageOrder = (actual, expected) => Array.isArray(actual) &&
  actual.length === expected.length &&
  expected.every((value, index) => Object.hasOwn(actual, index) && Object.is(actual[index], value));

function assertLiveImageProjection(projected, typed, fields) {
  if (typed === null ? projected !== null :
    !frozenLiveImageRecord(typed) || !frozenLiveImageRecord(projected) ||
    Reflect.ownKeys(projected).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(typed, key) && Object.hasOwn(projected, key) &&
      Object.is(projected[key], typed[key])) ||
    typeof typed.attachmentId !== 'string' || !ATTACHMENT_ID.test(typed.attachmentId)) {
    throw roleImageFailure('invalid');
  }
}

function liveSelectedImageUses(front, material) {
  const { fronts, art } = material;
  const { record, plan, rows } = art ?? {};
  if (!frozenLiveImageRecord(front) || !frozenLiveImageRecord(material) ||
      typeof front.tileId !== 'string' || !front.tileId ||
      typeof front.editGroupId !== 'string' || !front.editGroupId ||
      !frozenLiveImageList(front.copyIds) || !front.copyIds.length ||
      !frozenLiveImageList(fronts) || !frozenLiveImageRecord(art) ||
      !frozenLiveImageRecord(record) || !frozenLiveImageRecord(plan) ||
      ![record.byTile, record.byEdit, plan.tiles, plan.copies, rows].every(frozenLiveImageList)) {
    throw roleImageFailure('invalid');
  }
  const ownedFronts = fronts.filter((entry) => entry?.tileId === front.tileId);
  const typedTiles = record.byTile.filter((entry) => entry?.tileId === front.tileId);
  const projectedTiles = plan.tiles.filter((entry) => entry?.tileId === front.tileId);
  const groups = record.byEdit.filter((entry) => entry?.editGroupId === front.editGroupId);
  const [typedTile] = typedTiles;
  const [projected] = projectedTiles;
  const [group] = groups;
  const copies = plan.copies.filter((entry) => entry?.tileId === front.tileId);
  const copyIds = copies.map((entry) => entry.copyId);
  if (ownedFronts.length !== 1 || ownedFronts[0] !== front || typedTiles.length !== 1 ||
      projectedTiles.length !== 1 || groups.length !== 1 ||
      ![typedTile, projected, group].every(frozenLiveImageRecord) ||
      projected.editGroupId !== front.editGroupId ||
      !copies.every((entry) => frozenLiveImageRecord(entry) && entry.editGroupId === front.editGroupId &&
        typeof entry.copyId === 'string' && entry.copyId.length > 0) ||
      new Set(copyIds).size !== copyIds.length || !sameLiveImageOrder(front.copyIds, copyIds)) {
    throw roleImageFailure('invalid');
  }

  // The fixed verifier proves typed-base custody even when neither layer draws it.
  // Compare the actual drawing references separately from the typed marker.
  const base = typedTile.base;
  const baseFields = ['artworkId', 'attachmentId'];
  const layerFields = ['origin', 'attachmentId'];
  assertLiveImageProjection(projected.base, base, baseFields);
  const converted = base !== null && Object.hasOwn(base, 'provenance');
  if (base !== null) {
    const artworkId = typeof base.artworkId === 'string' && /^[1-9][0-9]*$/.test(base.artworkId);
    if (Reflect.ownKeys(base).length !== (converted ? 3 : 2) ||
        (converted ? base.provenance !== 'catalog-converted-jpeg' || !artworkId :
          base.artworkId !== null && !artworkId)) throw roleImageFailure('invalid');
    const baseRow = checkedRoleImageRow(material, rows.find((row) => row?.id === base.attachmentId));
    if (converted && baseRow.mime !== 'image/jpeg') throw roleImageFailure('invalid');
  }

  const inherited = group.foreground === null;
  const uses = [];
  for (const [kind, typed, fields] of [
    ['background', group.background, layerFields],
    ['foreground', inherited ? base : group.foreground, inherited ? baseFields : layerFields],
  ]) {
    if (fields === layerFields && typed !== null &&
        (!frozenLiveImageRecord(typed) || Reflect.ownKeys(typed).length !== fields.length)) {
      throw roleImageFailure('invalid');
    }
    assertLiveImageProjection(projected[kind], typed, fields);
    if (typed !== null) uses.push({ kind, attachmentId: typed.attachmentId,
      inherited: kind === 'foreground' && inherited });
  }
  return uses;
}

function assertLiveImageSignal(signal) {
  if (!(signal instanceof AbortSignal)) throw roleImageFailure('invalid');
  if (signal.aborted) throw Object.assign(new Error('Checked live image preparation abandoned'), { name: 'AbortError' });
}

async function decodeLiveSelectedImageGroup(material, identity, roles, signal, deadline, assertGroup, copyRoleBytes) {
  const pending = new Set();
  let retired = false;
  let image;
  let blobUrl;

  const assertOwner = () => {
    assertLiveImageSignal(signal);
    if (retired) throw roleImageFailure('invalid');
    assertGroup();
  };
  const assertPreparing = () => {
    assertOwner();
    if (performance.now() >= deadline) throw roleImageFailure('timeout');
  };
  const assertCurrent = () => {
    try {
      assertOwner();
      if (!image || !convertedImageMatches(image, blobUrl, identity)) throw roleImageFailure('invalid');
    } catch (error) {
      retired = true;
      throw error;
    }
  };
  const dispose = (cleanup) => {
    cleanup();
    pending.delete(cleanup);
  };
  const release = () => {
    retired = true;
    const failures = [];
    for (const cleanup of pending) {
      try { dispose(cleanup); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Checked live image cleanup failed');
  };

  const prepare = async () => {
    const copiedBuffers = new WeakSet();
    let snapshot;
    for (const role of roles) {
      assertPreparing();
      const copy = copyRoleBytes(role);
      assertPreparing();
      if (!(copy instanceof Uint8Array) || !(copy.buffer instanceof ArrayBuffer) ||
          copiedBuffers.has(copy.buffer) || copy.byteLength !== identity.byteLength ||
          (snapshot && snapshot.some((byte, index) => byte !== copy[index]))) throw roleImageFailure('invalid');
      copiedBuffers.add(copy.buffer);
      snapshot ??= new Uint8Array(copy);
    }
    assertPreparing();
    const probe = probeImage(snapshot);
    if (probe.mime !== identity.mime || probe.widthPx !== identity.widthPx ||
        probe.heightPx !== identity.heightPx ||
        (probe.mime === 'image/webp' && !webpExtentOk(snapshot))) throw roleImageFailure('invalid');
    assertPreparing();
    try {
      await checkedMaterialDigest(snapshot, identity.id.slice('sha256:'.length));
    } catch (reason) {
      throw roleImageFailure(reason);
    }
    assertPreparing();

    image = new Image();
    const blob = new Blob([snapshot], { type: identity.mime });
    blobUrl = URL.createObjectURL(blob);
    const revoke = () => URL.revokeObjectURL(blobUrl);
    pending.add(revoke);
    pending.add(() => image.removeAttribute('srcset'));
    pending.add(() => image.removeAttribute('src'));
    assertPreparing();
    image.src = blobUrl;
    try {
      await image.decode();
    } catch (cause) {
      throw new ArtSourceError('unusable', 'damaged', { cause });
    }
    assertPreparing();
    assertCurrent();
    dispose(revoke);
  };

  let rejectStop;
  const stop = new Promise((_, reject) => { rejectStop = reject; });
  const stopPreparation = (error) => {
    retired = true;
    rejectStop(error);
  };
  const abort = () => stopPreparation(
    Object.assign(new Error('Checked live image preparation abandoned'), { name: 'AbortError' }));
  try {
    assertPreparing();
    const detachAbort = () => signal.removeEventListener('abort', abort);
    pending.add(detachAbort);
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stopPreparation(roleImageFailure('timeout')),
      Math.max(0, deadline - performance.now()));
    const clearTimer = () => clearTimeout(timer);
    pending.add(clearTimer);

    // Both branches stay observed. A losing digest/decode sees retirement
    // at its next checkpoint and cannot acquire or publish a new handle.
    await Promise.race([prepare(), stop]);
    dispose(clearTimer);
    dispose(detachAbort);
    assertPreparing();
    assertCurrent();
    return Object.freeze({ material, identity, attachmentId: identity.id, roles, image, assertCurrent, release });
  } catch (primary) {
    try {
      release();
    } catch (cleanup) {
      const failure = new AggregateError([primary, cleanup], 'Checked live image preparation and cleanup failed');
      failure.retryCleanup = release;
      throw failure;
    }
    throw primary;
  }
}

/** Prospective checked live Save image access. The baseline host supplies no live verifier. */
export async function openCheckedLiveSelectedImageUses(front, selectedResult, signal, liveRoleReader) {
  assertLiveImageSignal(signal);
  const host = await import('./project_host_inputs.js');
  assertLiveImageSignal(signal);
  const verify = host.assertLiveCheckedSelectedBinding;
  if (typeof verify !== 'function') throw roleImageFailure('invalid');
  const binding = verify(front, selectedResult, signal, liveRoleReader);
  if (!frozenLiveImageRecord(binding) || binding.front !== front || binding.selectedResult !== selectedResult ||
      binding.signal !== signal || binding.liveRoleReader !== liveRoleReader || binding.attempt == null ||
      !frozenLiveImageRecord(liveRoleReader) || !frozenLiveImageRecord(binding.material) ||
      ![ASSET_MODE_STANDARD, ASSET_MODE_LOSSLESS].includes(binding.assetMode) ||
      !['requested', 'all-standard', 'mixed'].includes(binding.policy) ||
      !frozenLiveImageList(binding.approved) ||
      binding.material.policy !== binding.policy ||
      ![liveRoleReader.claim, liveRoleReader.assertRole, liveRoleReader.copyRoleBytes]
        .every((method) => typeof method === 'function')) throw roleImageFailure('invalid');

  const { material } = binding;
  const { fronts, art } = material;
  const uses = liveSelectedImageUses(front, material);
  const { rows, record, plan } = art;
  const claims = new Map();
  const preparedRows = new Set();
  let invalidated = false;
  const assertCurrent = () => {
    try {
      assertLiveImageSignal(signal);
      if (invalidated || verify(front, selectedResult, signal, liveRoleReader) !== binding ||
          material.fronts !== fronts || material.art !== art || art.rows !== rows ||
          art.record !== record || art.plan !== plan) throw roleImageFailure('invalid');
    } catch (error) {
      invalidated = true;
      throw error;
    }
  };
  const claim = (request) => {
    assertCurrent();
    const use = uses[claims.size];
    if (!use || request?.kind !== use.kind || request.tileId !== front.tileId ||
        request.editGroupId !== front.editGroupId) throw roleImageFailure('invalid');
    const { kind, inherited, attachmentId } = use;
    const role = liveRoleReader.claim(front, { kind, tileId: front.tileId, editGroupId: front.editGroupId });
    assertCurrent();
    if (!frozenLiveImageRecord(role) || claims.has(role) || role.kind !== kind || role.tileId !== front.tileId ||
        role.editGroupId !== front.editGroupId || role.inherited !== inherited ||
        !frozenLiveImageList(role.copyIds) || !sameLiveImageOrder(role.copyIds, front.copyIds) ||
        role.attachment?.id !== attachmentId) throw roleImageFailure('invalid');
    const attachment = liveRoleReader.assertRole(front, role);
    assertCurrent();
    const row = checkedRoleImageRow(material, attachment);
    if (row.id !== attachmentId) throw roleImageFailure('invalid');
    claims.set(role, { attachment, row });
    return role;
  };
  const assertRoleCurrent = (role) => {
    assertCurrent();
    const proof = claims.get(role);
    if (!proof) throw roleImageFailure('invalid');
    const attachment = liveRoleReader.assertRole(front, role);
    assertCurrent();
    if (attachment !== proof.attachment || checkedRoleImageRow(material, attachment) !== proof.row) {
      throw roleImageFailure('invalid');
    }
    return proof.row;
  };
  const prepareGroup = async (requestedRoles) => {
    const deadline = performance.now() + ASSET_FETCH_TIMEOUT_MS;
    assertCurrent();
    if (claims.size !== uses.length || !Array.isArray(requestedRoles) || !requestedRoles.length) {
      throw roleImageFailure('invalid');
    }
    const identity = assertRoleCurrent(requestedRoles[0]);
    const roles = Object.freeze([...claims].filter(([, proof]) => proof.row === identity).map(([role]) => role));
    if (!sameLiveImageOrder(requestedRoles, roles) || preparedRows.has(identity)) throw roleImageFailure('invalid');
    preparedRows.add(identity);
    const assertGroup = () => {
      for (const role of roles) {
        if (assertRoleCurrent(role) !== identity) throw roleImageFailure('invalid');
      }
    };
    const copyRoleBytes = (role) => {
      assertRoleCurrent(role);
      const bytes = liveRoleReader.copyRoleBytes(front, role);
      assertRoleCurrent(role);
      return bytes;
    };
    return decodeLiveSelectedImageGroup(material, identity, roles, signal, deadline, assertGroup, copyRoleBytes);
  };

  assertCurrent();
  return Object.freeze({ binding, assertCurrent, claim, assertRoleCurrent, prepareGroup });
}

/**
 * Fetches one source's file, checks it and decodes it, within ASSET_FETCH_TIMEOUT_MS. fresh asks
 * the network again (no-store), past any copy the browser keeps. Resolves with the image ready to
 * draw (a full frame with its artwork window removed), or selected material verified against its
 * registered bytes before decoding. Rejects with the failure reason as a string.
 */
async function fetchChecked(url, rel, assetId, fresh, material = null, expectedSha256 = null) {
  const doFetch = globalThis.fetch;
  if (typeof doFetch !== 'function') throw 'load';
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject('timeout');
    }, ASSET_FETCH_TIMEOUT_MS);
  });
  const work = (async () => {
    let res;
    try {
      res = await doFetch(url, { cache: fresh ? 'no-store' : 'default', signal: controller?.signal });
    } catch {
      throw 'load';
    }
    if (res.status === 404 || res.status === 410) throw 'missing';
    if (!res.ok) throw 'load';
    let bytes;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      throw 'load';
    }
    if (bytes.length === 0) throw 'missing';
    if (material) {
      const sha256 = await checkedMaterialDigest(bytes, material.sha256);
      try {
        return await material.decode(bytes, sha256);
      } catch {
        throw 'decode';
      }
    }
    if (expectedSha256 !== null) await checkedMaterialDigest(bytes, expectedSha256);
    const type = mimeOf(rel);
    if (type === 'image/webp' && !webpExtentOk(bytes)) throw 'invalid';
    let img;
    try {
      img = await decodeImageBlob(new Blob([bytes], { type }));
    } catch {
      throw 'decode';
    }
    const w = img?.naturalWidth || img?.width;
    const h = img?.naturalHeight || img?.height;
    if (!(w > 0 && h > 0)) throw 'invalid';
    return isFullFrame(assetId) ? checkedFrame(img, assetId) : img;
  })();
  work.catch(() => {});
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Ready sources by URL: { gen, value }; loads under way by URL: { gen, promise }. A source's
// generation (by assetId) advances on each Retry of it: work of an older generation is never kept.
const sourceCache = new Map();
const sourcePending = new Map();
const generations = new Map();
// URLs to read again from the network (after a Retry), until one read of them succeeds
const freshUrls = new Set();

/** The current generation of a source (0 until its first Retry). */
export function sourceGeneration(assetId) {
  return generations.get(assetId) ?? 0;
}

/**
 * Loads one variant of a source: the image ready to draw, shared by everyone who asks for the same
 * URL in the same generation. A failure rejects with AssetSourceError (LosslessAssetError for a
 * lossless master) for every waiter, and is not kept: the next load tries again.
 */
export function loadSource(assetId, variant) {
  const src = SOURCES.get(assetId);
  if (!src) {
    return Promise.reject(
      new AssetSourceError(assetId, [{ variant, reason: 'missing' }], { message: `Unknown asset source: ${assetId}` })
    );
  }
  if (src.version && (src.paired ? variant !== VARIANT_STANDARD && variant !== VARIANT_LOSSLESS :
    variant !== VARIANT_SHARED)) {
    return Promise.reject(sourceError(assetId, variant, 'invalid'));
  }
  const expectedSha256 = src.version ? src.digests?.[variant] ?? null : null;
  if (src.version && (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256))) {
    return Promise.reject(sourceError(assetId, variant, 'invalid'));
  }
  const url = sourceUrl(assetId, variant);
  const gen = sourceGeneration(assetId);
  const hit = sourceCache.get(url);
  if (hit && hit.gen === gen) return Promise.resolve(hit.value);
  const pending = sourcePending.get(url);
  if (pending && pending.gen === gen) return pending.promise;

  const rel = sourcePath(assetId, variant);
  const fresh = freshUrls.has(url);
  const current = () => sourceGeneration(assetId) === gen && sourcePending.get(url)?.promise === promise;
  const promise = (async () => {
    try {
      const value = await fetchChecked(url, rel, assetId, fresh, null, expectedSha256);
      // Kept only while this load is still the one asked for (no Retry since)
      if (current()) {
        sourceCache.set(url, { gen, value });
        freshUrls.delete(url);
      }
      return value;
    } catch (reason) {
      if (typeof reason !== 'string') throw reason;
      console.warn(`[Assets] Source ${assetId} (${variant}) unavailable: ${reason} at ${url}`);
      throw sourceError(assetId, variant, reason);
    } finally {
      if (sourcePending.get(url)?.promise === promise) sourcePending.delete(url);
    }
  })();
  sourcePending.set(url, { gen, promise });
  return promise;
}

/**
 * Retry: the named sources are read again. Each one's generation advances and its kept and
 * pending images (both variants), selected font face or recipe material are dropped. Work still
 * under way for them is never kept. Returns the new generations by assetId.
 */
export function retryAssetSources(assetIds) {
  const out = {};
  for (const assetId of new Set(assetIds)) {
    const font = TYPOGRAPHY_FONT_FILES.get(assetId);
    const isProvider = assetId === NAME_RECIPE_PROVIDER.id;
    if (!SOURCES.has(assetId) && !font && !isProvider) continue;
    const gen = sourceGeneration(assetId) + 1;
    generations.set(assetId, gen);
    if (isProvider) {
      nameRecipeProviderLoad = null;
      out[assetId] = gen;
      continue;
    }
    if (font) {
      const entry = typographyFontLoads.get(assetId);
      // Retire the registration in the set that received it. If removal cannot be
      // established, keep the retired entry so no new registration can hide it.
      if (dropTypographyFace(entry)) typographyFontLoads.delete(assetId);
      loadedFontFamilies.delete(font.family);
      out[assetId] = gen;
      continue;
    }
    for (const variant of [VARIANT_LOSSLESS, VARIANT_STANDARD]) {
      const url = sourceUrl(assetId, variant);
      sourceCache.delete(url);
      sourcePending.delete(url);
      freshUrls.add(url);
    }
    out[assetId] = gen;
  }
  return out;
}

/**
 * One source as a policy draws it (C04 v1): 'requested' uses the mode asked for; 'view' falls back
 * to the matching Lo-Fi file when a Hi-Fi master fails; 'all-standard' uses Lo-Fi for every paired
 * source; 'mixed' uses Lo-Fi for the approved assetIds only. A shared source is the same in all.
 * @returns {Promise<{ image: object | null, result: { assetId: string, requested: string,
 *   drawn: string | null, failures: { variant: string, reason: string }[] } }>} image null when
 *   no variant the policy allows could be used (drawn null). Never rejects for a source failure.
 */
export async function resolveSource(assetId, mode, policy = 'requested', approved = null) {
  const requested = normalizeAssetMode(mode);
  const generation = sourceGeneration(assetId);
  const failures = [];
  const attempt = async (variant) => {
    try {
      return await loadSource(assetId, variant);
    } catch (err) {
      if (!(err instanceof AssetSourceError)) throw err;
      failures.push({ variant, reason: err.reason });
      return null;
    }
  };
  let first = variantFor(assetId, requested);
  const paired = first !== VARIANT_SHARED;
  if (paired && (policy === 'all-standard' || (policy === 'mixed' && approved?.has(assetId)))) {
    first = VARIANT_STANDARD;
  }
  let image = await attempt(first);
  let drawn = image ? first : null;
  // A Retry may have retired the failed attempt while its master was still loading.
  // Let that waiter settle without starting a fallback in the new generation.
  if (!image && policy === 'view' && first === VARIANT_LOSSLESS && sourceGeneration(assetId) === generation) {
    image = await attempt(VARIANT_STANDARD);
    drawn = image ? VARIANT_STANDARD : null;
  }
  return { image, result: { assetId, requested, drawn, failures } };
}

/**
 * The error for a card or job whose sources (results from resolveSource, as the renderer collects them)
 * include one with no usable variant: a LosslessAssetError when that source's last failure is its
 * lossless master, else an AssetSourceError. results is kept on it, failures and all.
 */
export function sourcesError(results) {
  const failed = results.find((r) => r.drawn === null);
  if (!failed) return null;
  const last = failed.failures[failed.failures.length - 1] ?? { variant: VARIANT_STANDARD, reason: 'missing' };
  const err = sourceError(failed.assetId, last.variant, last.reason);
  err.failures = failed.failures;
  err.results = results;
  return err;
}

// ---- Image loaders by part (strict: the mode asked for, a failure rejects) --------------------

const imageCache = new Map();
const pendingLoads = new Map();
// A direct original and its decoded image have the same lifetime. Keep this separate from
// the legacy URL/Image cache, whose entries (including proxy images) have no original bytes.
const originalArtworkCache = new Map();
const originalArtworkPending = new Map();
const catalogArtworkPending = new Map();
const loadedFontFamilies = new Set();
let fontsPromise = null;

/**
 * Loads a single image (user artwork) with optional CORS anonymous mode.
 * Returns null (and logs warning) on failure instead of throwing.
 */
function loadImageSafe(url, useCors = false) {
  if (!url) return Promise.resolve(null);
  const cacheKey = `${useCors ? 'cors:' : ''}${url}`;
  if (imageCache.has(cacheKey)) {
    return Promise.resolve(imageCache.get(cacheKey));
  }
  if (pendingLoads.has(cacheKey)) {
    return pendingLoads.get(cacheKey);
  }

  const promise = new Promise((resolve) => {
    const img = new Image();
    if (useCors && !url.startsWith('blob:') && !url.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    // Kept only while this load is still the one asked for: a photo let go of meanwhile (see
    // releaseObjectUrl) is not put back
    const current = () => pendingLoads.get(cacheKey) === promise;
    img.onload = () => {
      if (current()) {
        imageCache.set(cacheKey, img);
        pendingLoads.delete(cacheKey);
      }
      resolve(img);
    };
    img.onerror = () => {
      console.warn(`[Assets] Missing or failed to load asset: ${url}`);
      if (current()) pendingLoads.delete(cacheKey);
      resolve(null);
    };
    img.src = url;
  });

  pendingLoads.set(cacheKey, promise);
  return promise;
}

/**
 * Lets go of an object URL (blob:) nothing uses any more, such as a photo that was replaced or
 * removed: revokes it and forgets its image, so the image does not stay for the rest of the
 * session. A load of it still running ends for whoever waits for it, but is not kept.
 */
export function releaseObjectUrl(url) {
  if (!url) return;
  URL.revokeObjectURL(url);
  imageCache.delete(url);
  pendingLoads.delete(url);
}

// The catalog model supplies the existing wsrv conversion URL and its selected raw address.
// Other image-only callers retain their existing path. The original intake itself checks the
// raw address and the actual response against P07's allowed host and retrieval policy.
function isCatalogArtworkPair(primaryUrl, fallbackUrl) {
  if (!primaryUrl || !fallbackUrl || !primaryUrl.startsWith('https://wsrv.nl/?')) return false;
  const query = new URL(primaryUrl).searchParams;
  return query.get('url') === fallbackUrl.replace(/^https?:\/\//i, '') &&
    query.get('output') === 'jpg' && query.get('q') === '95';
}

const rejectedOriginalIdentity = new WeakSet();
const convertedArtworkAdmissions = new WeakSet();
const convertedCatalogAttempts = new WeakMap();
const usedDirectRetries = new WeakSet();
const recoveredCatalogViews = new WeakSet();

/** One readable, checked original response provides both the drawn image and private bytes. */
export function loadOriginalArtwork(address) {
  const cached = originalArtworkCache.get(address);
  if (cached?.original.isCurrent()) return Promise.resolve(cached);
  if (cached) originalArtworkCache.delete(address);
  const pending = originalArtworkPending.get(address);
  if (pending) return pending;

  const promise = (async () => {
    let rejectedIdentity = false;
    try {
      let responseAddress;
      const captured = await captureCatalog(address, {
        fetch: async (url, options) => {
          const response = await globalThis.fetch(url, options);
          // P07 verifies the address and rejects redirects and failed statuses. A successful
          // response must also have observable arrival evidence and be the whole readable GET.
          if (response.ok && !response.redirected &&
              (response.status !== 200 || !response.url || !['basic', 'cors'].includes(response.type))) {
            rejectedIdentity = true;
            response.body?.cancel().catch(() => {});
            throw new Error('Original response identity unavailable');
          }
          responseAddress = response.url;
          return response;
        },
      });
      if (!responseAddress) throw new ArtSourceError('unavailable', 'unknown');
      const { id, mime, byteLength, widthPx, heightPx, bytes } = captured;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ASSET_FETCH_TIMEOUT_MS);
      let decoded;
      try {
        // P07 has already checked these exact bytes with the strict project decoder.
        // Draw an HTMLImageElement from the same bytes to retain the renderer's image semantics.
        decoded = await decodeImageBlobSource(new Blob([bytes], { type: mime }), controller.signal);
      } catch {
        throw controller.signal.aborted
          ? new ArtSourceError('unavailable', 'timeout')
          : new ArtSourceError('unusable', 'damaged');
      } finally {
        clearTimeout(timer);
      }
      const { image, url: decodedUrl } = decoded;
      // Bind both the requested and selected image resources to the actual minted Blob URL.
      // A mutable element's same-size srcset replacement must not attest the original bytes.
      const imageMatches = () => image.src === decodedUrl && image.currentSrc === decodedUrl &&
        image.srcset === '' && image.complete &&
        image.naturalWidth === widthPx && image.naturalHeight === heightPx &&
        image.width === widthPx && image.height === heightPx;
      if (!imageMatches()) throw new ArtSourceError('unusable', 'damaged');
      if (originalArtworkPending.get(address) !== promise) {
        throw new ArtSourceError('cancelled', 'cancelled');
      }
      // Cache-entry identity is this acquisition's generation. No mutable view of the original
      // bytes escapes; a subscriber can copy them only while this decoded image is still current.
      const isCurrent = () => originalArtworkCache.get(address) === result && imageMatches();
      const original = Object.freeze({
        selectedAddress: address, responseAddress, id, mime, byteLength, widthPx, heightPx,
        isCurrent,
        copyBytes: () => isCurrent() ? new Uint8Array(bytes) : null,
      });
      const result = Object.freeze({
        image, branch: 'direct-original', requestAddress: address, selectedAddress: address,
        original, originalFailure: null,
      });
      originalArtworkCache.set(address, result);
      return result;
    } catch (error) {
      // Keep the genuine caller's existing error. A checked conversion cannot treat a
      // known incomplete or identity-less direct reply as an unclassified network failure.
      if (rejectedIdentity && error instanceof ArtSourceError) rejectedOriginalIdentity.add(error);
      throw error;
    } finally {
      if (originalArtworkPending.get(address) === promise) originalArtworkPending.delete(address);
    }
  })();
  originalArtworkPending.set(address, promise);
  return promise;
}

function viewArtwork(image, branch, requestAddress, selectedAddress = null, originalFailure = null) {
  return Object.freeze({
    image, branch: image ? branch : 'missing', requestAddress: image ? requestAddress : null,
    selectedAddress, original: null, originalFailure,
  });
}

/** Validate the same cached drawable that completed the Retry without resolving a URL. */
export function isRecoveredCatalogViewCurrent(artwork, primaryUrl, selectedAddress) {
  if (!recoveredCatalogViews.has(artwork) || artwork.requestAddress !== primaryUrl ||
      artwork.selectedAddress !== selectedAddress) return false;
  const { image } = artwork;
  return imageCache.get(`cors:${primaryUrl}`) === image && image.complete &&
    image.src === primaryUrl && image.currentSrc === primaryUrl && image.srcset === '' &&
    image.naturalWidth > 0 && image.naturalHeight > 0;
}

function recoveredCatalogView(image, primaryUrl, selectedAddress, originalFailure) {
  const artwork = viewArtwork(image, 'proxy', primaryUrl, selectedAddress, originalFailure);
  if (image) recoveredCatalogViews.add(artwork);
  return artwork;
}

/** Share the whole direct-first attempt, including the existing view-only fallback. */
function loadCatalogArtwork(primaryUrl, selectedAddress) {
  const key = JSON.stringify([primaryUrl, selectedAddress]);
  const pending = catalogArtworkPending.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      return await loadOriginalArtwork(selectedAddress);
    } catch (error) {
      const failure = Object.freeze(error instanceof ArtSourceError ? error : new ArtSourceError('unavailable', 'unknown'));
      const image = await loadImageSafe(primaryUrl, true);
      return viewArtwork(image, 'proxy', primaryUrl, selectedAddress, failure);
    } finally {
      if (catalogArtworkPending.get(key) === promise) catalogArtworkPending.delete(key);
    }
  })();
  catalogArtworkPending.set(key, promise);
  return promise;
}

/** The App verifies the committed selection before minting an admission.
 * A deliberate Retry supplies a one-use token. An unresolved owner can use the ordinary
 * view fallback. Checked converted bytes still require a verified C02 owner.
 */
export function createConvertedArtworkAdmission({
  root, cardJson, selection, canvas, signal, isCurrent, deadlineMs, acquisition = {}, directRetry, viewOnly = false,
}) {
  const admission = Object.freeze({
    root, cardJson, selection, canvas, signal, isCurrent, deadlineMs, acquisition, directRetry, viewOnly,
  });
  convertedArtworkAdmissions.add(admission);
  return admission;
}

function validConvertedArtworkPair(admission, primaryUrl, selectedAddress) {
  if (!convertedArtworkAdmissions.has(admission) || !admission.root || typeof admission.root !== 'object' ||
      !admission.canvas || !(admission.signal instanceof AbortSignal) || typeof admission.isCurrent !== 'function' ||
      !Number.isSafeInteger(admission.deadlineMs) || !admission.selection || !Object.isFrozen(admission.selection) ||
      !admission.cardJson || !Object.isFrozen(admission.cardJson)) return false;
  const { selection, cardJson } = admission;
  if (!Array.isArray(cardJson.card_images) || !Object.isFrozen(cardJson.card_images) ||
      !Number.isSafeInteger(selection.artIndex) || selection.artIndex < 0 ||
      typeof selection.selectedId !== 'string' || !/^[1-9][0-9]*$/.test(selection.selectedId)) return false;
  const selected = cardJson.card_images[selection.artIndex];
  return !!selected && Object.isFrozen(selected) && String(selected.id) === selection.selectedId &&
    typeof selectedAddress === 'string' &&
    /^https:\/\/images\.ygoprodeck\.com\/images\/(?:cards|cards_cropped)\/[1-9][0-9]*\.jpg$/.test(selectedAddress) &&
    selectedAddress === (selected.image_url_cropped || selected.image_url) &&
    selectedAddress === selection.address && primaryUrl === selection.artworkUrl &&
    primaryUrl === buildCorsSafeImageUrls(selectedAddress).primary;
}

function selectedOwnerIsCurrent(admission) {
  try {
    return !admission.signal.aborted && admission.isCurrent() === true && !admission.signal.aborted;
  } catch {
    return false;
  }
}

function selectedAcquisitionIsCurrent(admission) {
  return Date.now() < admission.deadlineMs && selectedOwnerIsCurrent(admission);
}

function waitForSelectedArtwork(pending, admission) {
  return new Promise((resolve, reject) => {
    const { signal, deadlineMs } = admission;
    const finish = (settle, value) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', retire);
      settle(value);
    };
    const retire = () => finish(reject, new ArtSourceError('cancelled', 'cancelled'));
    const timer = setTimeout(() => finish(reject, new ArtSourceError('unavailable', 'timeout')),
      Math.max(0, Math.min(deadlineMs - Date.now(), 2_147_483_647)));
    signal.addEventListener('abort', retire, { once: true });
    if (signal.aborted) retire();
    pending.then((value) => finish(resolve, value), (error) => finish(reject, error));
  });
}

function subscribeToConvertedArtwork(attempt, admission) {
  if (attempt.subscribers.has(admission)) return;
  const retire = () => {
    if (!attempt.subscribers.delete(admission)) return;
    admission.signal.removeEventListener('abort', retire);
    if (attempt.subscribers.size === 0) {
      attempt.controller.abort();
      // The decoder has already revoked its temporary URL. Drop the drawable and P07 bytes.
      attempt.picture?.image.removeAttribute('src');
      attempt.picture = null;
    }
  };
  attempt.subscribers.set(admission, retire);
  admission.signal.addEventListener('abort', retire, { once: true });
}

function anyCurrentConvertedSubscriber(attempt) {
  for (const [admission, retire] of attempt.subscribers) {
    if (!selectedOwnerIsCurrent(admission) || (!attempt.picture && Date.now() >= admission.deadlineMs)) {
      retire();
    }
  }
  return !attempt.controller.signal.aborted && attempt.subscribers.size > 0;
}

function convertedImageMatches(image, blobUrl, attachment) {
  return image.complete && image.src === blobUrl && image.currentSrc === blobUrl && image.srcset === '' &&
    image.naturalWidth === attachment.widthPx && image.naturalHeight === attachment.heightPx &&
    image.width === attachment.widthPx && image.height === attachment.heightPx;
}

async function acquireConvertedArtwork(attempt, request) {
  const { signal } = attempt.controller;
  const isCurrent = (requestId) => requestId === request.requestId && anyCurrentConvertedSubscriber(attempt);
  const captured = await captureConvertedCatalog(request, { signal, isCurrent });
  if (!isCurrent(request.requestId)) throw new ArtSourceError('cancelled', 'cancelled');
  if (captured.requestId !== request.requestId || captured.selectedAddress !== request.selectedAddress ||
      captured.requestAddress !== request.requestAddress || captured.provenance !== 'catalog-converted-jpeg' ||
      captured.attachment.mime !== 'image/jpeg' || captured.blob.type !== 'image/jpeg' ||
      captured.blob.size !== captured.attachment.byteLength) throw new ArtSourceError('unusable', 'damaged');
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    attempt.controller.abort();
  }, ASSET_FETCH_TIMEOUT_MS);
  let decoded;
  try {
    decoded = await decodeImageBlobSource(captured.blob, signal);
  } catch {
    if (timedOut) throw new ArtSourceError('unavailable', 'timeout');
    if (signal.aborted) throw new ArtSourceError('cancelled', 'cancelled');
    throw new ArtSourceError('unusable', 'damaged');
  } finally {
    clearTimeout(timer);
  }
  const { image, url: blobUrl } = decoded;
  const current = isCurrent(request.requestId);
  if (!current || !convertedImageMatches(image, blobUrl, captured.attachment)) {
    image.removeAttribute('src');
    throw current ? new ArtSourceError('unusable', 'damaged') : new ArtSourceError('cancelled', 'cancelled');
  }
  attempt.picture = { image, blobUrl, attachment: captured.attachment,
    isCurrent: captured.isCurrent, copyBytes: captured.copyBytes };
}

function checkedDirectAttempt(selectedAddress) {
  const direct = { promise: null, failed: false };
  direct.promise = loadOriginalArtwork(selectedAddress).then(
    () => ({ failure: null, availableForConversion: false }),
    (error) => {
      direct.failed = true;
      const failure = error instanceof ArtSourceError ? error : new ArtSourceError('unusable', 'damaged');
      return { failure, availableForConversion: failure.kind === 'unavailable' && !rejectedOriginalIdentity.has(error) };
    },
  );
  return direct;
}

function checkedCatalogPairAttempt(admission, primaryUrl, selectedAddress) {
  let attempts = convertedCatalogAttempts.get(admission.root);
  if (!attempts) {
    attempts = new Map();
    convertedCatalogAttempts.set(admission.root, attempts);
  }

  const { directRetry } = admission;
  const retry = typeof directRetry === 'object' && directRetry !== null && !usedDirectRetries.has(directRetry);
  // A click during a pending lookup joins that lookup and spends its token there.
  if (retry) usedDirectRetries.add(directRetry);

  const existing = attempts.get(primaryUrl);
  const newAction = existing?.acquisition !== admission.acquisition;
  if (existing) {
    const settled = !existing.pending && !existing.picture && existing.subscribers.size === 0;
    const retired = existing.controller.signal.aborted;
    if (!retired && (!settled || !newAction || !existing.direct.failed)) {
      return { attempt: existing, retry };
    }
    // Share a failed live acquisition within one action, even when its tiles start drawing
    // at different times. A later Load, selection or Retry must get its own healthy attempt.
    if (!newAction && existing.failure) return { attempt: existing, retry };
  }

  // The canonical proxy URL names the approved pair. Replace a retired generation so its
  // asynchronous cleanup cannot abort the next deliberate action.
  const direct = existing && (!newAction || !existing.direct.failed)
    ? existing.direct : checkedDirectAttempt(selectedAddress);
  const attempt = {
    acquisition: admission.acquisition,
    direct, controller: new AbortController(), subscribers: new Map(),
    conversionStarted: false, pending: null, picture: null, failure: null,
  };
  attempts.set(primaryUrl, attempt);
  return { attempt, retry };
}

function joinCatalogConversion(attempt, admission, primaryUrl, selectedAddress) {
  if (attempt.failure || attempt.controller.signal.aborted) return;
  subscribeToConvertedArtwork(attempt, admission);
  if (attempt.conversionStarted) return;
  attempt.conversionStarted = true;
  const request = Object.freeze({
    requestId: Symbol('checked catalog conversion'), cardJson: admission.cardJson,
    artworkId: admission.selection.selectedId, selectedIndex: admission.selection.artIndex,
    requestAddress: primaryUrl, selectedAddress,
  });
  attempt.pending = acquireConvertedArtwork(attempt, request).catch((error) => {
    attempt.failure = error instanceof ArtSourceError ? error : new ArtSourceError('unusable', 'damaged');
  }).finally(() => {
    attempt.pending = null;
    if (!attempt.picture) {
      for (const retire of attempt.subscribers.values()) retire();
    }
  });
}

function checkedCatalogViewOnly(primaryUrl, selectedAddress, admission, originalFailure) {
  if (!selectedAcquisitionIsCurrent(admission)) return viewArtwork(null, 'missing', null);
  const image = imageCache.get(`cors:${primaryUrl}`);
  const cached = image?.complete && image.currentSrc === primaryUrl && image.srcset === '' &&
    image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null;
  if (admission.viewOnly) return recoveredCatalogView(cached, primaryUrl, selectedAddress, originalFailure);
  return viewArtwork(cached, 'proxy', primaryUrl, selectedAddress, originalFailure);
}

async function loadCheckedCatalogArtwork(primaryUrl, selectedAddress, admission) {
  if (!validConvertedArtworkPair(admission, primaryUrl, selectedAddress) || !selectedAcquisitionIsCurrent(admission)) {
    return viewArtwork(null, 'missing', null);
  }
  const { attempt, retry } = checkedCatalogPairAttempt(admission, primaryUrl, selectedAddress);
  const directAttempt = attempt.direct;
  let direct;
  try {
    direct = await waitForSelectedArtwork(directAttempt.promise, admission);
  } catch {
    return viewArtwork(null, 'missing', null);
  }
  if (directAttempt !== attempt.direct || !selectedAcquisitionIsCurrent(admission)) {
    return viewArtwork(null, 'missing', null);
  }
  const original = originalArtworkCache.get(selectedAddress);
  if (original?.original.isCurrent()) return original;

  const originalFailure = direct.failure;
  if (!direct.availableForConversion) {
    return checkedCatalogViewOnly(primaryUrl, selectedAddress, admission, originalFailure);
  }
  if (admission.viewOnly) {
    if (!retry) return checkedCatalogViewOnly(primaryUrl, selectedAddress, admission, originalFailure);
    try {
      const image = await waitForSelectedArtwork(loadImageSafe(primaryUrl, true), admission);
      if (selectedAcquisitionIsCurrent(admission)) {
        return recoveredCatalogView(image, primaryUrl, selectedAddress, originalFailure);
      }
    } catch {
      // An expired or superseded selection does not own a terminal picture result.
    }
    return viewArtwork(null, 'missing', null);
  }
  joinCatalogConversion(attempt, admission, primaryUrl, selectedAddress);
  try {
    if (attempt.pending && attempt.subscribers.has(admission)) {
      await waitForSelectedArtwork(attempt.pending, admission);
    }
  } catch {
    attempt.subscribers.get(admission)?.();
  }
  const picture = attempt.picture;
  if (!picture || !attempt.subscribers.has(admission) || !selectedAcquisitionIsCurrent(admission)) {
    attempt.subscribers.get(admission)?.();
    return checkedCatalogViewOnly(primaryUrl, selectedAddress, admission, originalFailure);
  }
  const { image, blobUrl, attachment } = picture;
  const isCurrent = () => {
    if (!selectedAcquisitionIsCurrent(admission) || !anyCurrentConvertedSubscriber(attempt) ||
        !attempt.subscribers.has(admission) || !attempt.picture) return false;
    if (!attempt.picture.isCurrent() || !convertedImageMatches(image, blobUrl, attachment)) {
      for (const retire of attempt.subscribers.values()) retire();
      return false;
    }
    return attempt.subscribers.has(admission) && selectedAcquisitionIsCurrent(admission);
  };
  if (!isCurrent()) return checkedCatalogViewOnly(primaryUrl, selectedAddress, admission, originalFailure);
  const converted = Object.freeze({
    ...attachment, admission, image, blobUrl, selectedAddress, responseAddress: primaryUrl,
    provenance: 'catalog-converted-jpeg', isCurrent,
    copyBytes: () => {
      const bytes = isCurrent() ? attempt.picture?.copyBytes() : null;
      return bytes && isCurrent() ? bytes : null;
    },
  });
  return Object.freeze({
    image, branch: 'converted-catalog', requestAddress: primaryUrl, selectedAddress,
    original: null, originalFailure, converted,
  });
}

/**
 * Resolve the actual artwork branch. For catalog pairs this attempts the selected direct
 * original once before the existing converting-proxy fallback. Only direct-original provides
 * an original receipt. A caller accepting the draw must still bind it to its own current card,
 * selected artwork and tile generation. Missing originals still allow the proxy view.
 */
export async function loadArtworkSource(primaryUrl, fallbackUrl = '', { convertedArtworkAdmission } = {}) {
  if (convertedArtworkAdmission !== undefined) {
    return loadCheckedCatalogArtwork(primaryUrl, fallbackUrl, convertedArtworkAdmission);
  }
  if (primaryUrl && (primaryUrl.startsWith('blob:') || primaryUrl.startsWith('data:'))) {
    return viewArtwork(await loadImageSafe(primaryUrl, false), 'local', primaryUrl);
  }
  if (isCatalogArtworkPair(primaryUrl, fallbackUrl)) return loadCatalogArtwork(primaryUrl, fallbackUrl);

  if (primaryUrl) {
    const image = await loadImageSafe(primaryUrl, true);
    if (image) return viewArtwork(image, 'legacy-image', primaryUrl);
  }
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const image = await loadImageSafe(fallbackUrl, true);
    if (image) return viewArtwork(image, 'legacy-image', fallbackUrl);
  }
  return viewArtwork(null, 'missing', null);
}

/** Existing image-only consumers still receive the image or null. */
export async function loadArtworkImage(primaryUrl, fallbackUrl = '') {
  return (await loadArtworkSource(primaryUrl, fallbackUrl)).image;
}

/**
 * Returns the processed frame for a frame type in the mode asked for. For 'link', pass the lit
 * arrow codes. assetMode: 'standard' (default) or 'lossless'. A frame that cannot be used rejects
 * with AssetSourceError (LosslessAssetError for a lossless master), an unknown type as missing.
 */
export async function getFrameImage(frameType, linkArrows = null, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const assetId = frameAssetId(frameType, linkArrows);
  return loadSource(assetId, variantFor(assetId, mode));
}

export async function getAttributeImage(attribute, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const key = (attribute || 'DARK').toUpperCase();
  if (!ATTRIBUTE_FILES[key]) return null;
  return loadSource(`attribute:${key}`, variantFor(`attribute:${key}`, mode));
}

/** URL of an Attribute orb, for showing it in the page (null if unknown). */
export function getAttributeAssetUrl(attribute, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = ATTRIBUTE_FILES[(attribute || '').toUpperCase()];
  return rel ? assetUrl(rel, mode) : null;
}

/** URL of a Level/Rank star or Spell/Trap icon, for showing it in the page (null if unknown). */
export function getIconAssetUrl(iconKey, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = ICON_FILES[iconKey];
  return rel ? assetUrl(rel, mode) : null;
}

export async function getIconImage(iconKey, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  if (!ICON_FILES[iconKey]) return null;
  return loadSource(`icon:${iconKey}`, variantFor(`icon:${iconKey}`, mode));
}

/**
 * The full-size card back. In lossless mode only the Original YGO back ('og') has a master;
 * the other backs are the same files in both modes.
 */
export async function getBackImage(backMode = 'proxyforge', assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const assetId = backSource(backMode) ?? 'back:proxyforge';
  return loadSource(assetId, variantFor(assetId, mode));
}

export async function getClassicBackImage() {
  return getBackImage('classic');
}

/** The effect-box logo (a shared source), or null if it cannot be used. */
export async function getEffectLogoImage() {
  return loadSource('logo:effect', VARIANT_SHARED).catch(() => null);
}

export function isFontLoaded(family) {
  return loadedFontFamilies.has(family);
}

const FONT_FILES = {
  YGOTitle: 'fonts/card-title.ttf',
  YGOSmallCapsBold: 'fonts/card-type-bold.ttf',
  YGOEffect: 'fonts/card-effect.ttf',
  YGOLoreItalic: 'fonts/card-lore-italic.ttf',
  // Passcode, set code and bottom watermark
  YGOSmallPrint: 'fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF',
  // Edition texts; SPEED DUEL and DUEL TERMINAL in the second
  YGOEdition: 'fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF',
  YGOEditionWide: 'fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf',
  YGOPendulumScale: 'fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf',
  YGOAttribute: 'fonts/Attribute-text-StoneSerifITCProBold.OTF',
};

// Explicit selected faces, pinned to the reviewed resource declaration. Dedicated family names
// keep checked registrations separate from the legacy CSS/preloaded faces. The ordinary base
// aliases use neutral CSS lookup descriptors for their exact bytes; role/style selection and
// coverage evidence belong to the paired ordinary-text plan.
const TYPOGRAPHY_FONT_FILES = new Map([
  ['font:title', {
    family: 'YGOSelectedTitle', rel: FONT_FILES.YGOTitle, weight: '400', version: 's1-1f055b9',
    sha256: '6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62',
  }],
  ['font:ocg', {
    family: 'YGOOCG', rel: 'typography/ocg-df-leisho-3.ttf', weight: '400',
    version: 'p06-resources-cba2103cbf66',
    sha256: '01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91',
  }],
  ['font:arial_bold', {
    family: 'YGOArialBold', rel: 'typography/arial-bold.ttf', weight: '700',
    version: 'p06-arial-bold-766f06ac8761',
    sha256: '766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69',
  }],
  ['font:link_rating', {
    family: 'YGOLinkRating', rel: 'fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf', weight: '400',
    version: 's1-1f055b9',
    sha256: 'b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531',
  }],
  ['font:effect', {
    family: 'YGOSelectedOrdinaryEffect', rel: FONT_FILES.YGOEffect, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '56e0b4c323c0c0d343f53bb46e9d2aaefd21410cd7d6565e635359b7e50ea0a9',
  }],
  ['font:lore_italic', {
    family: 'YGOSelectedOrdinaryLoreItalic', rel: FONT_FILES.YGOLoreItalic, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '432d2e9d936f3a77ac18cff25521f1de81077a1c3510218821bafcb81802411c',
  }],
  ['font:type_bold', {
    family: 'YGOSelectedOrdinaryTypeBold', rel: FONT_FILES.YGOSmallCapsBold, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: 'bfeba9dacb92f6e2caf1203ddccb4e3cf7cdd3aaf2f8787c6f2e532e2dee8fd3',
  }],
  ['font:small_print', {
    family: 'YGOSelectedOrdinarySmallPrint', rel: FONT_FILES.YGOSmallPrint, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '3c466d21efc970f360b29a80238f6f07be868d67fc1760bc33ead5e9a6482206',
  }],
  ['font:edition', {
    family: 'YGOSelectedOrdinaryEdition', rel: FONT_FILES.YGOEdition, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '3234654b2c17dbdf059cf8cf5bfe51e641ac742f28215f8c641fe23b7217843d',
  }],
  ['font:edition_wide', {
    family: 'YGOSelectedOrdinaryEditionWide', rel: FONT_FILES.YGOEditionWide, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '2aed484db0dc3145cb5f933acb634b36241abd764b5f3354290eb841b6040329',
  }],
  ['font:pendulum_scale', {
    family: 'YGOSelectedOrdinaryPendulumScale', rel: FONT_FILES.YGOPendulumScale, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: '930cfda339d21b4d6652422f3e63f610a4ff144af550729558da11b2879442d2',
  }],
  ['font:attribute', {
    family: 'YGOSelectedOrdinaryAttribute', rel: FONT_FILES.YGOAttribute, weight: '400',
    version: 's1-1f055b9', requiresIdentity: true,
    sha256: 'd1c330bc48d7d30861ed9031a299a24184a6001f2c4456917a763e95d6bbbf87',
  }],
]);
const typographyFontLoads = new Map();

const NAME_RECIPE_PROVIDER = Object.freeze({
  kind: 'render',
  id: 'name-recipes',
  path: 'assets/typography/name-recipes.json',
  sha256: '67afe501016345d0e23635a27b3e2555f47604b8e249a0c37e68158dc072d6bb',
});
let nameRecipeProviderLoad = null;
let checkedAssessmentFaceAttempt = 0;

/** Check a retained shared non-image resource without installed-file reads or
 * cache publication. The composer still owns its separate face registration,
 * glyph measurement and paint. Return parsed recipe material for its matcher. */
export async function assessCheckedSharedSource(material, entry, signal) {
  const id = entry.id;
  const failure = (reason) => new AssetSourceError(id, [{ variant: VARIANT_SHARED, reason }]);
  const assertCurrent = () => {
    if (signal?.aborted) throw Object.assign(new Error('Shared resource assessment abandoned'), { name: 'AbortError' });
    material.assertCurrent();
  };
  assertCurrent();
  const font = TYPOGRAPHY_FONT_FILES.get(id);
  const recipe = id === NAME_RECIPE_PROVIDER.id;
  if (!material.entries.includes(entry) || !Object.isFrozen(entry) ||
      (recipe ? entry.kind !== NAME_RECIPE_PROVIDER.kind || entry.path !== NAME_RECIPE_PROVIDER.path ||
        entry.sha256 !== NAME_RECIPE_PROVIDER.sha256 :
        !font || entry.kind !== 'font' || entry.version !== font.version ||
        entry.path !== `assets/${font.rel}` || entry.sha256 !== font.sha256)) throw failure('invalid');
  const bytes = material.copyBytes(entry);
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw failure('invalid');
  try {
    await checkedMaterialDigest(bytes, entry.sha256);
  } catch (reason) {
    assertCurrent();
    throw failure(reason === 'invalid' ? 'invalid' : 'load');
  }
  assertCurrent();
  if (recipe) {
    try {
      return Object.freeze({ data: freezeRecipeData(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))),
        sha256: entry.sha256 });
    } catch {
      throw failure('decode');
    }
  }
  const fontSet = globalThis.document?.fonts;
  if (typeof FontFace !== 'function' || typeof fontSet?.add !== 'function' ||
      typeof fontSet.has !== 'function' || typeof fontSet.delete !== 'function') throw failure('load');
  const family = font.family + 'Assessment' + ++checkedAssessmentFaceAttempt;
  let face;
  let registered = false;
  let primary;
  let timer;
  let onAbort;
  const retire = () => {
    if (!registered) return;
    fontSet.delete(face);
    if (fontSet.has(face)) throw failure('load');
    registered = false;
  };
  try {
    if ([...fontSet].some((other) => other.family.toLowerCase() === family.toLowerCase())) throw failure('invalid');
    face = new FontFace(family, bytes, { weight: font.weight, style: 'normal' });
    const stopped = new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure('timeout')), ASSET_FETCH_TIMEOUT_MS);
      onAbort = () => reject(failure('load'));
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    await Promise.race([face.load(), stopped]);
    assertCurrent();
    if (face.status !== 'loaded' || face.family !== family ||
        face.weight !== font.weight || face.style !== 'normal') throw failure('invalid');
    if (document.fonts !== fontSet) throw failure('load');
    registered = true;
    try {
      fontSet.add(face);
    } catch {
      throw failure('load');
    }
    assertCurrent();
    if (document.fonts !== fontSet || !fontSet.has(face)) throw failure('load');
    if ([...fontSet].some((other) => other !== face && other.family.toLowerCase() === family.toLowerCase())) {
      throw failure('invalid');
    }
    return null;
  } catch (error) {
    try {
      assertCurrent();
    } catch (changed) {
      primary = changed;
      throw changed;
    }
    primary = error instanceof AssetSourceError ? error : failure('decode');
    throw primary;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    try {
      retire();
    } catch (cleanup) {
      const error = new AggregateError(primary ? [primary, cleanup] : [cleanup], 'Checked assessment font cleanup failed');
      error.retryCleanup = retire;
      throw error;
    }
  }
}

function freezeRecipeData(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeRecipeData(child);
    Object.freeze(value);
  }
  return value;
}

/** Read the selected shared recipe material once for the current source generation. */
export function loadNameRecipeProvider(expectedDescriptor) {
  const { id, path, sha256 } = NAME_RECIPE_PROVIDER;
  const rel = path.slice('assets/'.length);
  const url = assetUrl(rel);
  const failure = (reason) => new AssetSourceError(id, [{ variant: VARIANT_SHARED, reason }], { path: rel, url });
  try {
    if (!expectedDescriptor || typeof expectedDescriptor !== 'object' ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(expectedDescriptor)) ||
        Reflect.ownKeys(expectedDescriptor).length !== Reflect.ownKeys(NAME_RECIPE_PROVIDER).length ||
        !Object.entries(NAME_RECIPE_PROVIDER).every(([key, value]) => {
          const descriptor = Object.getOwnPropertyDescriptor(expectedDescriptor, key);
          return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') && descriptor.value === value;
        })) return Promise.reject(failure('invalid'));
  } catch {
    return Promise.reject(failure('invalid'));
  }

  const current = (entry) => nameRecipeProviderLoad === entry &&
    sourceGeneration(id) === entry.generation && assetUrl(rel) === entry.url;
  const subscribe = (entry) => entry.promise.then((result) => {
    if (!current(entry)) throw failure('load');
    return result;
  });
  const cached = nameRecipeProviderLoad;
  if (cached && current(cached)) return subscribe(cached);

  const entry = { generation: sourceGeneration(id), url, promise: null };
  entry.promise = (async () => {
    try {
      const result = await fetchChecked(url, rel, id, true, {
        sha256,
        decode: (bytes, actualSha256) => {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          return Object.freeze({ data: freezeRecipeData(JSON.parse(text)), sha256: actualSha256 });
        },
      });
      if (!current(entry)) throw 'load';
      return result;
    } catch (reason) {
      if (nameRecipeProviderLoad === entry) nameRecipeProviderLoad = null;
      throw failure(typeof reason === 'string' ? reason : 'load');
    }
  })();
  nameRecipeProviderLoad = entry;
  return subscribe(entry);
}

function dropTypographyFace(entry) {
  if (!entry?.face) return true;
  try {
    entry.fontSet.delete(entry.face);
    return !entry.fontSet.has(entry.face);
  } catch {
    return false;
  }
}

/**
 * Load the exact selected base face before measure/draw. Ordinary plans supply their independently
 * expected {fontId, version, path, sha256}; the existing selected-title callers may use their ID.
 * Check that identity before cache lookup or fetch. The caller retains the source generation when
 * preparing a role or job. A rejected load is eligible for Retry.
 */
export function loadTypographyFont(assetId, expectedFace) {
  const font = TYPOGRAPHY_FONT_FILES.get(assetId);
  const url = font ? assetUrl(font.rel) : null;
  const failure = (reason) => new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason }], {
    path: font?.rel ?? null,
    url,
  });
  if (!font) return Promise.reject(failure('missing'));
  if (font.requiresIdentity || expectedFace !== undefined) {
    const identity = { fontId: assetId, version: font.version, path: `assets/${font.rel}`, sha256: font.sha256 };
    try {
      if (!expectedFace || typeof expectedFace !== 'object' || Object.getPrototypeOf(expectedFace) !== Object.prototype ||
          Reflect.ownKeys(expectedFace).length !== 4 || !Object.entries(identity).every(([key, value]) => {
            const descriptor = Object.getOwnPropertyDescriptor(expectedFace, key);
            return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') && descriptor.value === value;
          })) return Promise.reject(failure('invalid'));
    } catch {
      return Promise.reject(failure('invalid'));
    }
  }
  const fontSet = globalThis.document?.fonts;
  if (typeof FontFace === 'undefined' || typeof fontSet?.add !== 'function' ||
      typeof fontSet.has !== 'function' || typeof fontSet.delete !== 'function') {
    return Promise.reject(failure('load'));
  }
  const current = (entry) => typographyFontLoads.get(assetId) === entry &&
    sourceGeneration(assetId) === entry.generation && globalThis.document?.fonts === entry.fontSet;
  const assertReady = (entry, face) => {
    if (!current(entry) || face !== entry.face || !entry.fontSet.has(face)) throw 'load';
    if (face.status !== 'loaded') throw 'decode';
    if (face.family !== font.family || face.weight !== font.weight || face.style !== 'normal') throw 'invalid';
  };
  // All subscribers, including callers of a settled cache entry, must receive
  // the same still-current, registered face. Retry owns retirement and re-reading.
  const subscribe = (entry) => entry.promise.then((face) => {
    try {
      assertReady(entry, face);
      loadedFontFamilies.add(font.family);
      return face;
    } catch (reason) {
      if (typographyFontLoads.get(assetId) === entry) loadedFontFamilies.delete(font.family);
      throw failure(typeof reason === 'string' ? reason : 'load');
    }
  });
  const cached = typographyFontLoads.get(assetId);
  if (cached) return subscribe(cached);

  const entry = { generation: sourceGeneration(assetId), fontSet, face: null, promise: null };
  entry.promise = (async () => {
    try {
      const face = await fetchChecked(url, font.rel, assetId, true, {
        sha256: font.sha256,
        decode: (bytes) => new FontFace(font.family, bytes, { weight: font.weight, style: 'normal' }).load(),
      });
      // A Retry may have superseded this load while the face was downloading or decoding.
      if (!current(entry)) throw 'load';
      if (!face || face.status !== 'loaded') throw 'decode';
      if (face.family !== font.family || face.weight !== font.weight || face.style !== 'normal') throw 'invalid';
      entry.face = face;
      fontSet.add(face);
      assertReady(entry, face);
      return face;
    } catch (reason) {
      const retired = dropTypographyFace(entry);
      if (typographyFontLoads.get(assetId) === entry) {
        loadedFontFamilies.delete(font.family);
        if (retired) typographyFontLoads.delete(assetId);
      }
      throw failure(typeof reason === 'string' ? reason : 'load');
    }
  })();
  typographyFontLoads.set(assetId, entry);
  return subscribe(entry);
}

/**
 * Eagerly loads all Yu-Gi-Oh! card TTF fonts via FontFace API so Canvas never falls back
 * due to lazy CSS @font-face evaluation or stale CSS caches.
 */
export function ensureFontsLoaded() {
  if (fontsPromise) return fontsPromise;
  if (typeof FontFace === 'undefined' || !document.fonts) {
    fontsPromise = Promise.resolve();
    return fontsPromise;
  }

  fontsPromise = (async () => {
    await Promise.all(
      Object.entries(FONT_FILES).map(async ([family, rel]) => {
        const url = `${ASSET_BASE_URL}/${rel}`;
        try {
          const face = new FontFace(family, `url('${url}')`, {
            weight: '400',
            style: 'normal',
          });
          const loaded = await face.load();
          document.fonts.add(loaded);
          loadedFontFamilies.add(family);
        } catch (err) {
          console.warn(`[Assets] Failed to load font ${family} from ${url}:`, err);
        }
      })
    );
    await document.fonts.ready;
  })();

  return fontsPromise;
}

/**
 * Preloads the common Lo-Fi frames, attributes, icons, the logo and the Web Fonts. Card backs are
 * left out: the chosen one loads when a printed sheet needs it, and the back picker shows the small
 * copies in assets/backs/thumbs. Hi-Fi masters load when a card first needs them. Never rejects: a
 * file that fails here fails again, visibly, on the card that needs it.
 */
export async function preloadCoreAssets() {
  const quiet = (p) => p.catch(() => null);
  await Promise.all([
    ensureFontsLoaded(),
    getEffectLogoImage(),
    ...PRELOAD_FRAMES.map((key) => quiet(loadSource(`frame:${key}`, VARIANT_STANDARD))),
    ...Object.keys(ATTRIBUTE_FILES).map((key) => quiet(loadSource(`attribute:${key}`, VARIANT_STANDARD))),
    ...Object.keys(ICON_FILES).map((key) => quiet(loadSource(`icon:${key}`, VARIANT_STANDARD))),
  ]);
}

/**
 * A diagnostic only (GH-11): checks, without downloading any image, whether every lossless master
 * is served, with a no-store HEAD request for each and a timeout on each. The first path is
 * checked alone (a host without the pack fails fast), then the rest by a small pool. A path passes
 * only with an OK status, an image/* content type and a content length above zero. Its answer
 * never decides what can be chosen or drawn: each card tries its own sources.
 * @param {{ fetch?: typeof fetch, timeoutMs?: number, concurrency?: number }} [options]
 * @returns {Promise<boolean>} never rejects
 */
export async function verifyLosslessAssetsStatic(options = {}) {
  try {
    const doFetch = options.fetch || globalThis.fetch?.bind(globalThis);
    if (typeof doFetch !== 'function') return false;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
    const concurrency = Math.max(1, Math.floor(Number(options.concurrency) || 6));
    const urls = losslessAssetPaths().map((p) => assetUrl(p.replace(/^lossless /, ''), ASSET_MODE_LOSSLESS));
    const inFlight = new Set();
    let failed = false;

    const check = async (url) => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      inFlight.add(controller);
      let timer = null;
      try {
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => {
            controller?.abort();
            resolve(null);
          }, timeoutMs);
        });
        const res = await Promise.race([
          doFetch(url, { method: 'HEAD', cache: 'no-store', signal: controller?.signal }),
          timeout,
        ]);
        if (!res || !res.ok) return false;
        const type = String(res.headers?.get('content-type') || '').trim().toLowerCase();
        const length = String(res.headers?.get('content-length') ?? '').trim();
        return type.startsWith('image/') && /^\d+$/.test(length) && Number(length) > 0;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        inFlight.delete(controller);
      }
    };
    const fail = () => {
      failed = true;
      for (const c of inFlight) c?.abort();
    };

    if (!(await check(urls[0]))) return false;
    let next = 1;
    const worker = async () => {
      while (!failed && next < urls.length) {
        const url = urls[next++];
        if (!(await check(url))) fail();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length - 1) }, worker));
    return !failed;
  } catch {
    return false;
  }
}

/**
 * Sets the favicon adaptively based on the browser's color scheme
 * (LogoLight.png on dark UI, LogoDark.png on light UI).
 */
export function initAdaptiveFavicon() {
  const link = document.getElementById('favicon-link');
  if (!link || typeof window.matchMedia !== 'function') return;

  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    link.href = `${ASSET_BASE_URL}/${mq.matches ? 'LogoLight.png' : 'LogoDark.png'}`;
  };
  apply();
  mq.addEventListener('change', apply);
}
