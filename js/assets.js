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
for (let n = 1; n <= 9; n++) {
  SOURCES.set(`name-pattern:type${n}`, { rel: `typography/finish-name-type${n}.png`, paired: false });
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
function checkedFrame(img) {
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
  if (!frameBandsVisible(imgData.data, w, h)) throw 'invalid';
  return punchFrameWindow(img, canvas, ctx, imgData);
}

/**
 * Decodes image bytes (a Blob) into an image element, through an object URL of exactly those
 * bytes, let go of once it has loaded. An element, not an ImageBitmap: scaled on a canvas, an
 * ImageBitmap draws other pixels than the element the views and PDFs have always drawn. Rejects
 * when the browser cannot decode the bytes.
 */
export function decodeImageBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image could not be decoded'));
    };
    img.src = url;
  });
}

/**
 * Fetches one source's file, checks it and decodes it, within ASSET_FETCH_TIMEOUT_MS. fresh asks
 * the network again (no-store), past any copy the browser keeps. Resolves with the image ready to
 * draw (a full frame with its artwork window removed), or a selected font verified against its
 * registered bytes before decoding. Rejects with the failure reason as a string.
 */
async function fetchChecked(url, rel, assetId, fresh, font = null) {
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
    if (font) {
      let digest;
      try {
        digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      } catch {
        throw 'load';
      }
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (sha256 !== font.sha256) throw 'invalid';
      try {
        return await new FontFace(font.family, bytes, { weight: font.weight, style: 'normal' }).load();
      } catch {
        throw 'decode';
      }
    }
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
    return isFullFrame(assetId) ? checkedFrame(img) : img;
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
      const value = await fetchChecked(url, rel, assetId, fresh);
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
 * pending images (both variants) or selected font face are dropped. Work still under way for
 * them is never kept. Returns the new generations by assetId.
 */
export function retryAssetSources(assetIds) {
  const out = {};
  for (const assetId of new Set(assetIds)) {
    const font = TYPOGRAPHY_FONT_FILES.get(assetId);
    if (!SOURCES.has(assetId) && !font) continue;
    const gen = sourceGeneration(assetId) + 1;
    generations.set(assetId, gen);
    if (font) {
      const face = typographyFontLoads.get(assetId)?.face;
      typographyFontLoads.delete(assetId);
      if (face) document.fonts.delete(face);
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
  if (!image && policy === 'view' && first === VARIANT_LOSSLESS) {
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

/**
 * Loads an external artwork image with CORS-safe proxy primary URL and direct fallback.
 */
export async function loadArtworkImage(primaryUrl, fallbackUrl = '') {
  if (!primaryUrl && !fallbackUrl) return null;

  // Local blob/data URLs don't need CORS proxy
  if (primaryUrl && (primaryUrl.startsWith('blob:') || primaryUrl.startsWith('data:'))) {
    return loadImageSafe(primaryUrl, false);
  }

  if (primaryUrl) {
    const img = await loadImageSafe(primaryUrl, true);
    if (img) return img;
  }

  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const fallbackImg = await loadImageSafe(fallbackUrl, true);
    if (fallbackImg) return fallbackImg;
  }

  return null;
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

// Explicit C08 faces, pinned to the reviewed resource declaration and selected glyph plan.
// The separate title family prevents the legacy CSS/preloaded YGOTitle from serving a selected run.
const TYPOGRAPHY_FONT_FILES = new Map([
  ['font:title', {
    family: 'YGOSelectedTitle', rel: FONT_FILES.YGOTitle, weight: '400',
    sha256: '6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62',
  }],
  ['font:ocg', {
    family: 'YGOOCG', rel: 'typography/ocg-df-leisho-3.ttf', weight: '400',
    sha256: '01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91',
  }],
  ['font:arial_bold', {
    family: 'YGOArialBold', rel: 'typography/arial-bold.ttf', weight: '700',
    sha256: '766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69',
  }],
  ['font:link_rating', {
    family: 'YGOLinkRating', rel: 'fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf', weight: '400',
    sha256: 'b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531',
  }],
]);
const typographyFontLoads = new Map();

/** Load the exact selected face before measure/draw. A rejected load is eligible for Retry. */
export function loadTypographyFont(assetId) {
  const font = TYPOGRAPHY_FONT_FILES.get(assetId);
  const url = font ? assetUrl(font.rel) : null;
  const failure = (reason) => new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason }], {
    path: font?.rel ?? null,
    url,
  });
  if (!font) return Promise.reject(failure('missing'));
  if (typeof FontFace === 'undefined' || !globalThis.document?.fonts) {
    return Promise.reject(failure('load'));
  }
  const cached = typographyFontLoads.get(assetId);
  if (cached) return cached.promise;

  const entry = { face: null, promise: null };
  entry.promise = (async () => {
    try {
      const face = await fetchChecked(url, font.rel, assetId, true, font);
      // A Retry may have superseded this load while the face was downloading or decoding.
      if (typographyFontLoads.get(assetId) !== entry) throw 'load';
      document.fonts.add(face);
      loadedFontFamilies.add(font.family);
      entry.face = face;
      return face;
    } catch (reason) {
      if (typographyFontLoads.get(assetId) === entry) typographyFontLoads.delete(assetId);
      throw failure(typeof reason === 'string' ? reason : 'load');
    }
  })();
  typographyFontLoads.set(assetId, entry);
  return entry.promise;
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
