/**
 * Artwork intake (P07, C07 v1 revision 2): a picture's original bytes from a file, a DeviantArt or
 * Imgur link, the selected catalog artwork or a generated blank, checked by the rules a project is
 * saved and opened with (js/project/attachments.js), and held for as long as a draft, a card, a
 * preview or a PDF uses them.
 *
 * A picture is only ever decoded from bytes this page holds (a File or a readable response), never
 * from a remote image element, so none of them can taint a canvas. No address, file name or token of
 * a source is kept in a result or an error, and nothing here writes to the console or to storage.
 *
 * Nothing starts by itself: a capture runs when its function is called, once, and a link is fetched
 * only from the hosts named below. Provider requests omit credentials, referrer and cache.
 */

import { LIMITS, ProjectError } from './project/archive.js';
import { defaultDecode, describe } from './project/attachments.js';
import { ORIGINS } from './art_placement.js';

/** The C07 origins of a foreground or background (js/art_placement.js has the one list). Catalog and generated bases have none (null). */
export const ART_ORIGINS = ORIGINS;

/** What a file input offers: the types a project keeps. */
export const ART_ACCEPT = 'image/png,image/jpeg,image/webp';

/** One link attempt, its page lookup and its picture together. */
export const ATTEMPT_TIMEOUT_MS = 15000;

const METADATA_MAX_BYTES = 256 * 1024;
const LOCAL_DEVIANTART_LOOKUP = '/api/artwork/deviantart/oembed';

// ---------------------------------------------------------------------------------------------
// Errors

/**
 * Every reason an attempt can end without a picture, by the kind D13 tells apart. The editor gives
 * each (kind, reason) its own localized words and a recovery; nothing else is ever shown.
 *   unavailable  it could not be fetched or read. `unknown` is "retrieval failed, cause unknown",
 *                for what a browser reports without a cause (a refused cross-origin read included).
 *                `deviantart-page` offers recovery when the browser lookup itself cannot be read.
 *   restricted   the provider said no, with evidence: refused (401/403/451), rate (429), login (a
 *                redirect to a sign-in), api-key (the provider needs a registration this build has not)
 *   unusable     what was given cannot be artwork: link, site, page (a link this build cannot read),
 *                redirect (left the provider's hosts), multiple (a post of several pictures), no-image,
 *                substitute (decoded dimensions differ from the provider's stated work),
 *                (the provider's answer names no readable picture), not-media (HTML, text, anything
 *                that is no picture), type (a picture type a project does not keep), animated,
 *                orientation (EXIF that decoders read differently), damaged (cut off, corrupt or too
 *                odd to decode), too-large and too-many-pixels (over the shared budgets), empty,
 *                insecure (no secure context to hash the bytes in)
 *   cancelled    the caller gave up
 */
export const ART_FAILURES = Object.freeze({
  unavailable: Object.freeze([
    'timeout', 'not-found', 'removed', 'server', 'unreadable', 'deviantart-page', 'unknown',
  ]),
  restricted: Object.freeze(['refused', 'rate', 'login', 'api-key']),
  unusable: Object.freeze([
    'link',
    'site',
    'page',
    'redirect',
    'multiple',
    'no-image',
    'substitute',
    'not-media',
    'type',
    'animated',
    'orientation',
    'damaged',
    'too-large',
    'too-many-pixels',
    'empty',
    'insecure',
  ]),
  cancelled: Object.freeze(['cancelled']),
});

// A deleted picture will not come back; everything else unavailable, and a rate limit, may.
const FINAL_REASONS = new Set(['not-found', 'removed']);

/**
 * Why a picture was not captured: `kind` and `reason` as ART_FAILURES lists them, `details` small
 * facts for wording (a status, a limit, a count; never an address), `retryable` whether the same
 * input may work a moment later.
 */
export class ArtSourceError extends Error {
  constructor(kind, reason, details = {}) {
    super(`${kind}: ${reason}`);
    this.name = 'ArtSourceError';
    this.kind = kind;
    this.reason = reason;
    this.details = Object.freeze({ ...details });
    this.retryable = (kind === 'unavailable' && !FINAL_REASONS.has(reason)) || reason === 'rate';
  }
}

const unavailable = (reason, details) => new ArtSourceError('unavailable', reason, details);
const restricted = (reason, details) => new ArtSourceError('restricted', reason, details);
const unusable = (reason, details) => new ArtSourceError('unusable', reason, details);
const cancelled = () => new ArtSourceError('cancelled', 'cancelled');

// ---------------------------------------------------------------------------------------------
// One attempt: cancel and deadline

/**
 * Runs work(signal) until it ends, the caller's signal aborts or timeoutMs passes (0: no deadline),
 * whichever is first. A late result of abandoned work is dropped.
 */
async function attempt(signal, timeoutMs, work) {
  if (signal?.aborted) throw cancelled();
  const controller = new AbortController();
  let stop;
  const stopped = new Promise((_, reject) => {
    stop = (error) => {
      reject(error); // first, so the abort's own failure does not win the race
      controller.abort();
    };
  });
  const onAbort = () => stop(cancelled());
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = timeoutMs ? setTimeout(() => stop(unavailable('timeout')), timeoutMs) : null;
  try {
    return await Promise.race([work(controller.signal), stopped]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------------------------------
// The check every source passes

/** Images are decoded one at a time, so the decoder never holds two full pictures. */
let decoding = Promise.resolve();

function inTurn(task) {
  const run = decoding.then(task);
  decoding = run.catch(() => {});
  return run;
}

const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));

/** A picture of a type a project does not keep, as against something that is not a picture. */
function isOtherImage(bytes) {
  const head = ascii(bytes, 0, Math.min(bytes.length, 256));
  return (
    /^(GIF8|BM|II\*\0|MM\0\*|\0\0\x01\0)/.test(head) ||
    (head.slice(4, 8) === 'ftyp' && /^(avif|avis|heic|heix|mif1)/.test(head.slice(8))) ||
    /<svg[\s>]/i.test(head)
  );
}

/** A refusal of js/project/attachments.js as an intake error. */
function fromProjectError(error, bytes) {
  if (!(error instanceof ProjectError)) return error;
  const { limit, max, reason } = error.details;
  if (error.code === 'limit') return unusable(limit === 'sourcePixels' ? 'too-many-pixels' : 'too-large', { max });
  if (reason === 'unsupported') return unusable(isOtherImage(bytes) ? 'type' : 'not-media');
  if (reason === 'animated' || reason === 'orientation' || reason === 'insecure') return unusable(reason);
  return unusable('damaged');
}

/** { id, mime, byteLength, widthPx, heightPx, bytes } of a whole, still, decodable picture. */
function checked(bytes, { signal, limits, decode }) {
  if (bytes.length === 0) return Promise.reject(unusable('empty'));
  return inTurn(async () => {
    if (signal.aborted) throw cancelled();
    try {
      return { ...(await describe(bytes, { limits, decode })), bytes };
    } catch (error) {
      throw fromProjectError(error, bytes);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Retrieval

const DEVIANTART_MEDIA = /^images-wixmp-[0-9a-f]+\.wixmp\.com$/;

/** The hosts a picture may come from, by provider. A redirect may not leave them. */
const MEDIA_HOSTS = {
  deviantart: (host) => DEVIANTART_MEDIA.test(host),
  imgur: (host) => host === 'i.imgur.com',
  catalog: (host) => host === 'images.ygoprodeck.com',
};

const isPlainHttps = (url) => url.protocol === 'https:' && !url.username && !url.password && !url.port;

/** Where the response came from in the end. */
function checkArrival(address, allowed) {
  const url = new URL(address);
  if (!isPlainHttps(url)) throw unusable('redirect');
  // Imgur answers a deleted picture with a redirect to a stand-in
  if (url.hostname === 'i.imgur.com' && url.pathname === '/removed.png') throw unavailable('removed');
  if (allowed(url.hostname)) return;
  const providerPage = /^(?:www\.|m\.)?imgur\.com$/.test(url.hostname) ||
    /^(?:[a-z0-9-]+\.)?deviantart\.com$/.test(url.hostname);
  if (providerPage && /\/(log-?in|sign-?in|join|register)(\/|$)/i.test(url.pathname)) throw restricted('login');
  throw unusable('redirect');
}

function checkStatus(status) {
  if (status >= 200 && status < 300) return;
  if (status === 401 || status === 403 || status === 451) throw restricted('refused', { status });
  if (status === 429) throw restricted('rate', { status });
  if (status === 404 || status === 410) throw unavailable('not-found', { status });
  throw unavailable(status >= 500 ? 'server' : 'unknown', { status });
}

/** The whole body, refused as soon as it passes maxBytes (equal is accepted). */
async function readCapped(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    response.body?.cancel().catch(() => {});
    throw unusable('too-large', { max: maxBytes });
  }
  if (!response.body) {
    // No stream to cap while reading (a stand-in response): read it, then refuse what is over
    let whole;
    try {
      whole = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw unavailable('unknown');
    }
    if (whole.length > maxBytes) throw unusable('too-large', { max: maxBytes });
    return whole;
  }
  const chunks = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      total += next.value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        throw unusable('too-large', { max: maxBytes });
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ArtSourceError) throw error;
    throw unavailable('unknown'); // the connection broke off
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** A readable, uncredentialed GET from an allowed host: its bytes. */
async function retrieve(address, { fetch: get, signal, allowed, maxBytes, headers }) {
  let requested;
  try {
    requested = new URL(address);
    requested.hash = ''; // fragments are not sent in an HTTP request
  } catch {
    throw unusable('redirect');
  }
  checkArrival(requested.href, allowed); // validate before issuing the request
  let response;
  try {
    response = await get(requested.href, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      cache: 'no-store',
      signal,
      ...(headers && { headers }),
    });
  } catch {
    // A browser reports a refused cross-origin read and a network failure alike, without a cause
    throw unavailable('unknown');
  }
  try {
    // Never accept a response from an already-followed redirect, even to an allowed host.
    if (response.redirected) throw unusable('redirect');
    if (response.url) {
      let actual;
      try {
        actual = new URL(response.url);
        actual.hash = '';
      } catch {
        throw unusable('redirect');
      }
      if (actual.href !== requested.href) throw unusable('redirect');
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      // Browsers usually hide cross-origin Location on manual redirects. Refuse every hop;
      // a readable location can only supply evidence for a login or removed classification.
      const location = response.headers?.get('location');
      if (location) {
        let target;
        try { target = new URL(location, requested); } catch { throw unusable('redirect'); }
        checkArrival(target.href, allowed);
      }
      throw unusable('redirect');
    }
    checkStatus(response.status);
  } catch (error) {
    response.body?.cancel().catch(() => {});
    throw error;
  }
  return readCapped(response, maxBytes);
}

function parseJson(bytes) {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw unusable('no-image');
  }
}

/** A provider's JSON answer about one public page. */
async function retrieveJson(address, options) {
  return parseJson(await retrieve(address, { ...options, maxBytes: METADATA_MAX_BYTES }));
}

/** The picture's address as a provider's answer names it, only on its own media host. */
function mediaAddress(value, provider) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw unusable('no-image');
  }
  if (!isPlainHttps(url) || !MEDIA_HOSTS[provider](url.hostname)) throw unusable('no-image');
  return url.href;
}

/** The size a provider states, for the record of an attempt; never a requirement. */
function statedSize(width, height) {
  const widthPx = Number(width);
  const heightPx = Number(height);
  return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null;
}

// ---------------------------------------------------------------------------------------------
// Links

const IMGUR_PAGE_HOSTS = new Set(['imgur.com', 'www.imgur.com', 'm.imgur.com']);
const IMGUR_ANIMATED = /^(gif|gifv|mp4|webm)$/i;

/** An Imgur page id: the last part of a slug such as "a-title-AbCdE12". */
function imgurId(segment) {
  const id = segment?.split('-').pop();
  return /^[A-Za-z0-9]{5,8}$/.test(id ?? '') ? id : null;
}

function imgurPage(parts) {
  const [first, second, third] = parts;
  if (parts.length === 1 && /^(?:upload|log-?in|sign-?in|join|register|gallery)$/i.test(first)) throw unusable('page');
  let api = null;
  let segment = null;
  if (parts.length === 1) [api, segment] = ['image', first];
  else if (parts.length === 2 && first === 'a') [api, segment] = ['album', second];
  else if (parts.length === 2 && first === 'gallery') [api, segment] = ['gallery', second];
  else if (parts.length === 3 && first === 't') [api, segment] = ['gallery', third];
  const id = imgurId(segment);
  if (!id) throw unusable('page');
  return { provider: 'imgur', form: 'page', origin: 'imgur-page', api, id };
}

/** A picture on Imgur's media host, as { provider, form: 'direct', origin, url }. */
function imgurDirect(id, extension) {
  if (extension && IMGUR_ANIMATED.test(extension)) throw unusable('animated');
  return {
    provider: 'imgur',
    form: 'direct',
    origin: 'imgur-direct',
    url: `https://i.imgur.com/${id}${extension ? `.${extension}` : ''}`,
  };
}

/**
 * What a pasted link is, without asking anyone: { provider, form: 'page' | 'direct', origin, url },
 * an Imgur page also { api, id }. Only https links to DeviantArt and Imgur pages and pictures pass.
 * Throws unusable (link, site, page, animated) for the rest.
 */
export function parseArtLink(text) {
  let url;
  try {
    url = new URL(String(text ?? '').trim());
  } catch {
    throw unusable('link');
  }
  if (!isPlainHttps(url)) throw unusable('link');
  url.hash = '';
  const host = url.hostname;
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'i.imgur.com') {
    // A picture, with or without its file extension; a size letter after the id is left to the provider
    const match = parts.length === 1 && /^([A-Za-z0-9]{5,8})(?:\.([A-Za-z0-9]+))?$/.exec(parts[0]);
    if (!match) throw unusable('page');
    return imgurDirect(match[1], match[2]);
  }
  if (DEVIANTART_MEDIA.test(host)) {
    return { provider: 'deviantart', form: 'direct', origin: 'deviantart-direct', url: url.href };
  }

  url.search = ''; // a page is named by its path; what follows may carry a token
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'; // a trailing slash is no part of the name
  if (IMGUR_PAGE_HOSTS.has(host)) {
    // imgur.com/AbCdE12.jpg is the picture itself
    const named = parts.length === 1 && /^([A-Za-z0-9]{5,8})\.([A-Za-z0-9]+)$/.exec(parts[0]);
    if (named) return imgurDirect(named[1], named[2]);
    return { ...imgurPage(parts), url: url.href };
  }
  const main = host === 'deviantart.com' || host === 'www.deviantart.com';
  const isPage =
    (main && parts.length === 3 && parts[1] === 'art') ||
    (main && parts.length === 2 && parts[0] === 'deviation' && /^\d+$/.test(parts[1])) ||
    (!main &&
      host !== 'backend.deviantart.com' &&
      host.endsWith('.deviantart.com') &&
      parts.length === 2 &&
      parts[0] === 'art') ||
    (host === 'fav.me' && parts.length === 1);
  if (isPage) return { provider: 'deviantart', form: 'page', origin: 'deviantart-page', url: url.href };
  if (main || /(^|\.)(deviantart\.com|imgur\.com)$|^(fav\.me|sta\.sh)$/.test(host)) throw unusable('page');
  throw unusable('site');
}

async function localDeviantartLookup(link, { fetch: get, signal }) {
  const location = globalThis.location;
  if (location?.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ||
      new URL(link.url).hostname === 'fav.me') return undefined;

  const address = new URL(LOCAL_DEVIANTART_LOOKUP, location.origin).href;
  let response;
  try {
    response = await get(address, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      // WebKit sends Origin: null for this POST when the referrer is empty.
      referrer: location.origin + '/',
      referrerPolicy: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: link.url }),
    });
  } catch {
    throw unavailable('unknown');
  }
  if (response.redirected || response.type === 'opaqueredirect' ||
      (response.url && response.url !== address) ||
      (response.status >= 300 && response.status < 400)) {
    response.body?.cancel().catch(() => {});
    throw unusable('redirect');
  }

  const bytes = await readCapped(response, METADATA_MAX_BYTES);
  if (response.status === 200) return parseJson(bytes);
  let reason;
  try {
    reason = parseJson(bytes)?.detail?.reason;
  } catch {
    // An older local app or a static development server can return an HTML 404.
  }
  if ([404, 405].includes(response.status) && reason !== 'not-found') return undefined;
  if (['page', 'no-image', 'redirect'].includes(reason)) throw unusable(reason);
  if (['timeout', 'unknown'].includes(reason)) throw unavailable(reason);
  checkStatus(response.status);
  throw unusable('no-image');
}

const PAGE_LOOKUPS = {
  // The documented oEmbed request (JSON, never JSONP). Its thumbnail is never used instead.
  async deviantart(link, options) {
    let data = await localDeviantartLookup(link, options);
    if (data === undefined) {
      const api = new URL('https://backend.deviantart.com/oembed');
      api.searchParams.set('url', link.url);
      api.searchParams.set('format', 'json');
      try {
        data = await retrieveJson(api.href, { ...options, allowed: (host) => host === 'backend.deviantart.com' });
      } catch (error) {
        if (error instanceof ArtSourceError && error.kind === 'unavailable' &&
            error.reason === 'unknown' && error.details.status === undefined) {
          throw unavailable('deviantart-page');
        }
        throw error;
      }
    }
    if (data?.type !== 'photo') throw unusable('no-image');
    return { address: mediaAddress(data.url, 'deviantart'), stated: statedSize(data.width, data.height) };
  },

  // Imgur's read API needs a registered application's Client-ID. The build bundles none.
  async imgur(link, options, { imgurClientId }) {
    if (!imgurClientId) throw restricted('api-key');
    const body = await retrieveJson(`https://api.imgur.com/3/${link.api}/${link.id}`, {
      ...options,
      allowed: (host) => host === 'api.imgur.com',
      headers: { Authorization: `Client-ID ${imgurClientId}` },
    });
    let image = body?.data;
    if (link.api === 'album' || image?.is_album) {
      const images = image?.images;
      const count = Math.max(Number(image?.images_count) || 0, images?.length ?? 0);
      if (count > 1) throw unusable('multiple', { count });
      image = images?.[0];
    }
    if (!image?.link) throw unusable('no-image');
    if (image.animated) throw unusable('animated');
    return { address: mediaAddress(image.link, 'imgur'), stated: statedSize(image.width, image.height) };
  },
};

// ---------------------------------------------------------------------------------------------
// Capture. Each resolves with { origin, id, mime, byteLength, widthPx, heightPx, bytes } or rejects
// with ArtSourceError. The caller owns bytes until a store holds them.

const defaultFetch = (address, init) => globalThis.fetch(address, init);

/** Bytes this page already holds (a Blob read elsewhere, a generated image): checked as any source. */
export function captureBytes(bytes, { origin = null, signal, limits = LIMITS, decode = defaultDecode } = {}) {
  return attempt(signal, 0, async (live) => {
    // The caller can change its view while this attempt waits for the decoder or hash.
    // Own one bounded, fixed-buffer copy before either asynchronous operation starts.
    if (!(bytes instanceof Uint8Array)) throw unusable('damaged');
    const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
    const buffer = Object.getOwnPropertyDescriptor(typedArray, 'buffer').get.call(bytes);
    const length = Object.getOwnPropertyDescriptor(typedArray, 'byteLength').get.call(bytes);
    const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
    if (!(buffer instanceof ArrayBuffer) || (resizable && resizable.call(buffer))) throw unusable('damaged');
    if (length > limits.sourceBytes) throw unusable('too-large', { max: limits.sourceBytes });
    const owned = new Uint8Array(bytes);
    return { origin, ...(await checked(owned, { signal: live, limits, decode })) };
  });
}

/** A file the user picked. */
export function captureFile(file, { signal, limits = LIMITS, decode = defaultDecode } = {}) {
  return attempt(signal, 0, async (live) => {
    if (file.size > limits.sourceBytes) throw unusable('too-large', { max: limits.sourceBytes });
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      throw unavailable('unreadable');
    }
    return { origin: 'upload', ...(await checked(bytes, { signal: live, limits, decode })) };
  });
}

// Keep the decoded MIME with the same original bytes used by the checked editor.
export async function captureUploadBlob(file, options) {
  const source = await captureFile(file, options);
  return new Blob([source.bytes], { type: source.mime });
}

export function artFailureKey(error) {
  const reasons = Object.hasOwn(ART_FAILURES, error?.kind) ? ART_FAILURES[error.kind] : [];
  const reason = reasons.includes(error?.reason) ? error.reason : 'unknown';
  if (reason === 'cancelled') return null;
  return 'artFail' + reason.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join('');
}

/**
 * A pasted DeviantArt or Imgur link, fetched once, when the user asks. `stated` is the size the
 * provider's page lookup names, or null.
 */
export function captureLink(text, {
  signal,
  fetch = defaultFetch,
  timeoutMs = ATTEMPT_TIMEOUT_MS,
  imgurClientId = '',
  limits = LIMITS,
  decode = defaultDecode,
} = {}) {
  return attempt(signal, timeoutMs, async (live) => {
    const link = parseArtLink(text);
    const options = { fetch, signal: live };
    const { address, stated } = link.form === 'page'
      ? await PAGE_LOOKUPS[link.provider](link, options, { imgurClientId })
      : { address: link.url, stated: null };
    const bytes = await retrieve(address, {
      ...options,
      allowed: MEDIA_HOSTS[link.provider],
      maxBytes: limits.sourceBytes,
    });
    const image = await checked(bytes, { signal: live, limits, decode });
    if (stated && (image.widthPx !== stated.widthPx || image.heightPx !== stated.heightPx)) {
      throw unusable('substitute');
    }
    return { origin: link.origin, stated, ...image };
  });
}

/**
 * The address of a card's chosen catalog artwork (C01 artworkId), as js/model.js draws it, or null
 * when the card no longer lists that artwork: never another one in its place.
 */
export function catalogArtAddress(cardJson, artworkId) {
  const image = (cardJson?.card_images ?? []).find((entry) => String(entry?.id) === String(artworkId));
  return image?.image_url_cropped || image?.image_url || null;
}

/** A current same-entry original could not be established; no catalog owner is inferred. */
export class UnresolvedOriginalError extends Error {
  constructor(code, tileId) {
    super(`Unresolved original: ${code}`);
    this.name = 'UnresolvedOriginalError';
    this.code = code;
    this.details = Object.freeze({ tileId, reason: code });
  }
}

/**
 * Check and copy the original retained by the live or restored source owner for one unlinked,
 * unresolved ordinary catalog tile. This does not establish a canonical owner, validate
 * the rest of the project, or authenticate a forged host/currentness predicate. The
 * caller must hold the returned source immediately and retain assertCurrent with the
 * publication, checking it again before transfer, capture and each new reader lease.
 */
export async function captureUnresolvedCatalogOriginal(doc, tile, base, {
  operation, signal, isCurrent, assertArchiveOriginal,
} = {}) {
  const fail = (code) => { throw new UnresolvedOriginalError(code, tile?.tileId); };
  const liveReceipt = base?.unresolvedSource;
  const archiveReceipt = base?.unresolvedArchiveSource;
  if (Boolean(liveReceipt) === Boolean(archiveReceipt)) fail('selected-original');
  const archived = Boolean(archiveReceipt);
  const receipt = archived ? archiveReceipt : liveReceipt;
  const archiveToken = archived ? receipt.stageOriginal : null;
  const check = () => {
    if (signal?.aborted) fail('cancelled');
    if (!doc || !Object.isFrozen(doc) || !Array.isArray(doc.copies) || !Object.isFrozen(doc.copies) ||
        !Object.isFrozen(doc.editGroups) || !tile || !Object.isFrozen(tile) ||
        !Array.isArray(tile.copyIds) || !Object.isFrozen(tile.copyIds) || !tile.copyIds.length ||
        tile.kind !== 'catalog' || tile.canonicalId !== null || tile.artLinkId !== null ||
        doc.editGroups[tile.editGroupId]?.defaultKey !== null ||
        !receipt || !Object.isFrozen(receipt) ||
        (archived ? base.unresolvedArchiveSource !== receipt || base.unresolvedSource != null
          : base.unresolvedSource !== receipt || base.unresolvedArchiveSource != null) ||
        !Array.isArray(receipt.copyIds) ||
        !Object.isFrozen(receipt.copyIds) || !base?.cardJson || typeof base.cardJson !== 'object' ||
        Array.isArray(base.cardJson) || !Object.isFrozen(base.cardJson) ||
        !Array.isArray(base.cardJson.card_images) || !Object.isFrozen(base.cardJson.card_images) ||
        operation === null || !['object', 'symbol'].includes(typeof operation) ||
        typeof signal?.aborted !== 'boolean' || typeof isCurrent !== 'function' ||
        receipt.doc !== doc || receipt.operation !== operation || receipt.signal !== signal ||
        receipt.kind !== 'catalog' || receipt.canonicalId !== null ||
        receipt.tileId !== tile.tileId || receipt.editGroupId !== tile.editGroupId ||
        typeof receipt.isCurrent !== 'function') fail('selected-original');
    const copies = doc.copies.filter((copy) => copy.tileId === tile.tileId);
    if (copies.length !== tile.copyIds.length || receipt.copyIds.length !== copies.length ||
        new Set(tile.copyIds).size !== copies.length || copies.some((copy, i) =>
          !Object.isFrozen(copy) || copy.copyId !== tile.copyIds[i] || receipt.copyIds[i] !== copy.copyId ||
          copy.editGroupId !== tile.editGroupId || copy.kind !== 'catalog' ||
          copy.canonicalId !== null || copy.artLinkId !== null || copy.artworkId !== tile.artworkId)) {
      fail('selected-original');
    }
    for (let i = 0; i < base.cardJson.card_images.length; i += 1) {
      const gallery = base.cardJson.card_images;
      if (!Object.hasOwn(gallery, i) || !gallery[i] || typeof gallery[i] !== 'object' ||
          Array.isArray(gallery[i]) || !Object.isFrozen(gallery[i])) fail('selected-original');
    }
    const serviceId = receipt.serviceCardId;
    const cardId = base.cardJson.id;
    if (typeof serviceId !== 'string' || !/^[1-9][0-9]*$/.test(serviceId) ||
        !(typeof cardId === 'string' || Number.isSafeInteger(cardId)) || String(cardId) !== serviceId ||
        receipt.cardJson !== base.cardJson || base.kind !== 'catalog' ||
        base.artworkId !== tile.artworkId || receipt.selectedId !== tile.artworkId ||
        base.selectedId !== tile.artworkId || typeof tile.artworkId !== 'string' ||
        !/^[1-9][0-9]*$/.test(tile.artworkId) || !(base.bytes instanceof Uint8Array)) {
      fail('selected-original');
    }
    let original;
    if (archived) {
      if (!archiveToken || receipt.stageOriginal !== archiveToken || !Object.isFrozen(archiveToken) ||
          typeof assertArchiveOriginal !== 'function' || assertArchiveOriginal(archiveToken, doc) !== archiveToken ||
          archiveToken.instance !== doc.instance || archiveToken.artworkId !== tile.artworkId ||
          !archiveToken.fact || !Object.isFrozen(archiveToken.fact) || archiveToken.fact.serviceCardId !== serviceId ||
          base.cardJson.card_images.length !== 1 ||
          String(base.cardJson.card_images[0].id) !== tile.artworkId ||
          !archiveToken.originalRow || !Object.isFrozen(archiveToken.originalRow)) {
        fail('selected-original');
      }
      original = archiveToken.originalRow;
    } else {
      if (typeof base.address !== 'string' || receipt.address !== base.address ||
          catalogArtAddress(base.cardJson, tile.artworkId) !== base.address) fail('selected-original');
      try {
        const selected = new URL(base.address);
        const response = new URL(receipt.responseAddress);
        selected.hash = '';
        response.hash = '';
        if (!isPlainHttps(selected) || !MEDIA_HOSTS.catalog(selected.hostname) || response.href !== selected.href) {
          fail('selected-original');
        }
      } catch {
        fail('selected-original');
      }
      original = { id: receipt.attachmentId, mime: receipt.mime, byteLength: receipt.byteLength,
        widthPx: receipt.widthPx, heightPx: receipt.heightPx };
    }
    if (typeof original.id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(original.id) ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(original.mime) ||
        ![original.byteLength, original.widthPx, original.heightPx].every((n) => Number.isSafeInteger(n) && n > 0)) {
      fail('selected-original');
    }
    if (isCurrent(doc, operation, signal) !== true || signal.aborted ||
        receipt.isCurrent() !== true || signal.aborted || isCurrent(doc, operation, signal) !== true || signal.aborted) {
      fail('changed');
    }
  };
  check();
  const source = await captureBytes(base.bytes, { signal });
  check();
  const original = archived ? archiveToken.originalRow : {
    id: receipt.attachmentId, mime: receipt.mime, byteLength: receipt.byteLength,
    widthPx: receipt.widthPx, heightPx: receipt.heightPx,
  };
  if (source.id !== original.id || source.mime !== original.mime ||
      source.byteLength !== original.byteLength || source.widthPx !== original.widthPx ||
      source.heightPx !== original.heightPx) fail('selected-original');
  return Object.freeze({ source: Object.freeze(source), assertCurrent: check });
}

/** The catalog artwork's own bytes, never the converting image proxy's. */
export function captureCatalog(address, {
  signal,
  fetch = defaultFetch,
  timeoutMs = ATTEMPT_TIMEOUT_MS,
  limits = LIMITS,
  decode = defaultDecode,
} = {}) {
  return attempt(signal, timeoutMs, async (live) => {
    let url;
    try {
      url = new URL(address);
    } catch {
      throw unusable('link');
    }
    if (!isPlainHttps(url) || !MEDIA_HOSTS.catalog(url.hostname)) throw unusable('site');
    const bytes = await retrieve(url.href, {
      fetch,
      signal: live,
      allowed: MEDIA_HOSTS.catalog,
      maxBytes: limits.sourceBytes,
    });
    return { origin: null, ...(await checked(bytes, { signal: live, limits, decode })) };
  });
}

/**
 * One checked converted response for a P04-owned selected request. The trusted P04 caller
 * owns direct-first eligibility, root-level attempt accounting and each subscriber's current
 * ordinary C02 owner; this function cannot authenticate its supplied currentness predicate.
 * `request` is a frozen pair snapshot with a unique requestId, frozen selected card/gallery,
 * artworkId and selectedIndex. `isCurrent(requestId)` must attest at least one independently
 * current admitted subscriber for this exact pair. It is checked before and after async work.
 * The returned Blob and copyBytes come from one owned response. This is acquisition only, not
 * a completed-draw receipt, genuine original, selected-owner proof or authority for A04.
 */
export async function captureConvertedCatalog(request, { signal, isCurrent } = {}) {
  if (!request || !Object.isFrozen(request) ||
      (typeof request.requestId !== 'symbol' &&
        (!request.requestId || typeof request.requestId !== 'object' || !Object.isFrozen(request.requestId))) ||
      typeof signal?.aborted !== 'boolean' || typeof isCurrent !== 'function' ||
      !request.cardJson || !Object.isFrozen(request.cardJson) ||
      !Array.isArray(request.cardJson.card_images) || !Object.isFrozen(request.cardJson.card_images) ||
      !Number.isSafeInteger(request.selectedIndex) || request.selectedIndex < 0 ||
      typeof request.artworkId !== 'string' || !/^[1-9][0-9]*$/.test(request.artworkId)) {
    throw unusable('link');
  }
  const selected = request.cardJson.card_images[request.selectedIndex];
  if (!selected || typeof selected !== 'object' || !Object.isFrozen(selected) ||
      String(selected.id) !== request.artworkId ||
      (selected.image_url_cropped || selected.image_url) !== request.selectedAddress ||
      typeof request.selectedAddress !== 'string' ||
      !/^https:\/\/images\.ygoprodeck\.com\/images\/(?:cards|cards_cropped)\/[1-9][0-9]*\.jpg$/.test(request.selectedAddress)) {
    throw unusable('link');
  }
  // The exact normal unresized api.js pair: no aliases, fragments, duplicate or extra keys.
  const expected = `https://wsrv.nl/?url=${encodeURIComponent(request.selectedAddress.slice(8))}&output=jpg&q=95`;
  if (request.requestAddress !== expected) throw unusable('link');
  const current = () => !signal.aborted && isCurrent(request.requestId) === true && !signal.aborted;
  const requireCurrent = (live) => {
    if (live?.aborted || !current() || live?.aborted) throw cancelled();
  };
  return attempt(signal, ATTEMPT_TIMEOUT_MS, async (live) => {
    requireCurrent(live);
    let response;
    try {
      response = await globalThis.fetch(expected, {
        mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
        redirect: 'manual', cache: 'no-store', signal: live,
      });
    } catch {
      requireCurrent(live);
      throw unavailable('unknown');
    }
    try {
      requireCurrent(live);
      if (response.redirected || response.url !== expected ||
          !['basic', 'cors'].includes(response.type) ||
          (response.status >= 300 && response.status < 400)) throw unusable('redirect');
      checkStatus(response.status);
      if (response.status !== 200 || !response.body ||
          !response.headers || response.headers.get('content-range') !== null) throw unavailable('unknown');
      const mime = response.headers.get('content-type');
      if (!mime || mime.split(';', 1)[0].trim().toLowerCase() !== 'image/jpeg') throw unusable('not-media');
      const encoding = response.headers.get('content-encoding');
      if (encoding && encoding.trim().toLowerCase() !== 'identity') throw unusable('damaged');
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^[0-9]+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
        throw unusable('damaged');
      }
      if (declared !== null && Number(declared) > LIMITS.sourceBytes) {
        throw unusable('too-large', { max: LIMITS.sourceBytes });
      }
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        for (;;) {
          const part = await reader.read();
          requireCurrent(live);
          if (part.done) break;
          if (!(part.value instanceof Uint8Array)) throw unusable('damaged');
          total += part.value.byteLength;
          if (total > LIMITS.sourceBytes) throw unusable('too-large', { max: LIMITS.sourceBytes });
          chunks.push(new Uint8Array(part.value));
        }
      } catch (error) {
        reader.cancel().catch(() => {});
        if (error instanceof ArtSourceError) throw error;
        requireCurrent(live);
        throw unavailable('unknown');
      } finally {
        reader.releaseLock();
      }
      if (declared !== null && Number(declared) !== total) throw unusable('damaged');
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      requireCurrent(live);
      const image = await checked(bytes, { signal: live, limits: LIMITS, decode: defaultDecode });
      requireCurrent(live);
      if (image.mime !== 'image/jpeg') throw unusable('not-media');
      const attachment = Object.freeze({ id: image.id, mime: image.mime, byteLength: image.byteLength,
        widthPx: image.widthPx, heightPx: image.heightPx });
      const blob = new Blob([bytes], { type: 'image/jpeg' });
      // Neither the checked mutable array nor a caller-supplied decoder escapes this closure.
      return Object.freeze({ requestId: request.requestId, selectedAddress: request.selectedAddress,
        requestAddress: expected, provenance: 'catalog-converted-jpeg', attachment, blob,
        isCurrent: current,
        copyBytes: () => current() ? new Uint8Array(bytes) : null });
    } catch (error) {
      response.body?.cancel().catch(() => {});
      throw error;
    }
  });
}

/** A picture made here as a base64 data URL, such as a blank Token's artwork. */
export function captureGenerated(dataUrl, { signal, limits = LIMITS, decode = defaultDecode } = {}) {
  return attempt(signal, 0, async (live) => {
    const match = /^data:image\/[a-z]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl ?? '');
    if (!match) throw unusable('damaged');
    let bytes;
    try {
      bytes = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
    } catch {
      throw unusable('damaged');
    }
    return { origin: null, ...(await checked(bytes, { signal: live, limits, decode })) };
  });
}

// ---------------------------------------------------------------------------------------------
// Lifetime of originals

/** A refused store admission, with a stable code and the affected attachment ID. */
export class ArtStoreError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'ArtStoreError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

/**
 * The originals in memory, one per sha256 ID, kept while at least one holder holds it: the live
 * deck, an editing draft, a preview, a PDF job, a project save. Each holder's object URLs are its
 * own, so revoking one leaves the bytes and everyone else's URLs alone.
 */
export function createArtStore({
  createUrl = (blob) => URL.createObjectURL(blob),
  revokeUrl = (url) => URL.revokeObjectURL(url),
} = {}) {
  const originals = new Map(); // id -> { row, bytes, blob, holds }
  const holders = new Set();

  const entryOf = (id) => {
    const entry = originals.get(id);
    if (!entry) throw new Error(`Unknown original ${id}`);
    return entry;
  };

  const blobOf = (entry) => (entry.blob ??= new Blob([entry.bytes], { type: entry.row.mime }));

  const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
  const bufferOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer').get;
  const byteLengthOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength').get;
  const resizableOf = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;

  // Take the exact view into store-owned memory. The checked caller must already own trusted,
  // inert record objects and a provenance-bound checked snapshot; this does not hash or decode.
  const copyOriginal = (source) => {
    if (!source || typeof source !== 'object') throw new TypeError('Invalid original');
    const fields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx', 'bytes'];
    const values = {};
    for (const field of fields) {
      const property = Object.getOwnPropertyDescriptor(source, field);
      if (!property || !Object.hasOwn(property, 'value')) throw new TypeError('Invalid original');
      values[field] = property.value;
    }
    const { id, mime, byteLength, widthPx, heightPx, bytes } = values;
    if (typeof id !== 'string' || !id || typeof mime !== 'string' || !mime ||
        ![byteLength, widthPx, heightPx].every((n) => Number.isSafeInteger(n) && n > 0) ||
        !(bytes instanceof Uint8Array)) {
      throw new TypeError('Invalid original');
    }
    // Use the real typed-array buffer and view length, not shadowable own properties.
    const buffer = bufferOf.call(bytes);
    if (!(buffer instanceof ArrayBuffer) || (resizableOf && resizableOf.call(buffer)) ||
        byteLengthOf.call(bytes) !== byteLength) throw new TypeError('Invalid original');
    const owned = new Uint8Array(bytes);
    if (owned.byteLength !== byteLength) throw new TypeError('Invalid original');
    return { row: Object.freeze({ id, mime, byteLength, widthPx, heightPx }), bytes: owned };
  };

  const sameOriginal = (left, right) => {
    const a = left.row;
    const b = right.row;
    if (a.id !== b.id || a.mime !== b.mime || a.byteLength !== b.byteLength ||
        a.widthPx !== b.widthPx || a.heightPx !== b.heightPx ||
        left.bytes.length !== right.bytes.length) return false;
    for (let i = 0; i < left.bytes.length; i += 1) {
      if (left.bytes[i] !== right.bytes[i]) return false;
    }
    return true;
  };

  const requireSame = (existing, incoming) => {
    if (!sameOriginal(existing, incoming)) {
      throw new ArtStoreError('conflicting-original', { attachmentId: incoming.row.id });
    }
  };

  const holder = (label) => {
    const held = new Map(); // id -> object URL or null
    let released = false;
    let closing = false;

    const hold = (id) => {
      if (released || closing) throw new Error(`Holder ${label} was released`);
      if (held.has(id)) return id;
      const entry = entryOf(id);
      held.set(id, null);
      entry.holds += 1;
      return id;
    };

    const revoke = (id) => {
      const url = held.get(id);
      if (!url) return;
      revokeUrl(url);
      held.set(id, null);
    };

    const drop = (id) => {
      if (!held.has(id)) return;
      revoke(id);
      held.delete(id);
      const entry = entryOf(id);
      entry.holds -= 1;
      if (entry.holds === 0) originals.delete(id);
    };

    const self = {
      label,
      /** Keeps a captured or restored original ({ id, mime, byteLength, widthPx, heightPx, bytes }). */
      add(source) {
        if (released || closing) throw new Error(`Holder ${label} was released`);
        const incoming = copyOriginal(source);
        const { id } = incoming.row;
        const existing = originals.get(id);
        if (existing) {
          requireSame(existing, incoming);
          return hold(id);
        }
        const entry = { ...incoming, blob: null, holds: 0 };
        originals.set(id, entry);
        try {
          return hold(id);
        } catch (error) {
          if (entry.holds === 0 && originals.get(id) === entry) originals.delete(id);
          throw error;
        }
      },
      /** Also holds an original another holder has. */
      keep: hold,
      drop,
      /** Holds exactly these, all of which must be in the store. */
      set(ids) {
        if (released || closing) throw new Error(`Holder ${label} was released`);
        const next = new Set(ids);
        for (const id of next) entryOf(id);
        for (const id of next) hold(id);
        for (const id of [...held.keys()]) if (!next.has(id)) drop(id);
      },
      has: (id) => held.has(id),
      ids: () => [...held.keys()],
      /** A view of one held original, the same until revoked or dropped. */
      url(id) {
        if (released || closing) throw new Error(`Holder ${label} was released`);
        if (!held.has(id)) throw new Error(`Holder ${label} does not hold ${id}`);
        if (!held.get(id)) held.set(id, createUrl(blobOf(entryOf(id))));
        return held.get(id);
      },
      revoke,
      release() {
        if (released) return;
        closing = true;
        const errors = [];
        for (const id of [...held.keys()]) {
          try {
            drop(id);
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length) throw new AggregateError(errors, `Holder ${label} cleanup failed`);
        released = true;
        holders.delete(self);
      },
    };
    holders.add(self);
    return self;
  };

  /**
   * Atomically preflights a complete batch before holding it. This checks exact bytes and
   * metadata, not the caller's hash, decode result or operation/stage provenance.
   */
  const checkedHolder = (entries, { label = 'checked' } = {}) => {
    if (!Array.isArray(entries)) throw new TypeError('Invalid original batch');
    const batch = new Map();
    for (const source of entries) {
      const incoming = copyOriginal(source);
      const previous = batch.get(incoming.row.id);
      if (previous) requireSame(previous, incoming);
      else batch.set(incoming.row.id, incoming);
    }
    // No holder, URL, hold count or original is changed until the entire batch has passed.
    for (const [id, incoming] of batch) {
      const existing = originals.get(id);
      if (existing) requireSame(existing, incoming);
    }
    const candidate = holder(label);
    try {
      for (const [id, incoming] of batch) {
        let entry = originals.get(id);
        let inserted = false;
        if (!entry) {
          // This copy was made during preflight and has never been exposed to a caller.
          entry = { ...incoming, blob: null, holds: 0 };
          originals.set(id, entry);
          inserted = true;
        }
        try {
          candidate.keep(id);
        } catch (error) {
          if (inserted && entry.holds === 0 && originals.get(id) === entry) originals.delete(id);
          throw error;
        }
      }
      return candidate;
    } catch (error) {
      try {
        candidate.release();
      } catch (cleanupError) {
        const failure = new AggregateError([error, cleanupError], 'Original batch and cleanup failed');
        let cleanupComplete = false;
        // The failed candidate remains private and closing. Retry is explicit and can
        // only release this candidate's remaining holds; it never reacquires or retries admission.
        Object.defineProperty(failure, 'retryCleanup', {
          value: () => {
            if (cleanupComplete) return false;
            candidate.release();
            cleanupComplete = true;
            return true;
          },
        });
        throw failure;
      }
      throw error;
    }
  };

  return {
    holder,
    checkedHolder,
    has: (id) => originals.has(id),
    /** The C03 attachment row. */
    row: (id) => entryOf(id).row,
    /** An independent copy of the original's bytes. */
    bytes: (id) => new Uint8Array(entryOf(id).bytes),
    blob: (id) => blobOf(entryOf(id)),
    /** Independent copies, as js/project/controller.js capture() hands to Save. */
    originals: (ids) => new Map([...ids].map((id) => [id, new Uint8Array(entryOf(id).bytes)])),
    stats() {
      const all = [...originals.values()];
      return {
        originals: all.length,
        bytes: all.reduce((sum, entry) => sum + entry.row.byteLength, 0),
        holders: [...holders].map((h) => ({ label: h.label, ids: h.ids() })),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// One editor opening

let openings = 0;

/**
 * The captures of one opening of the artwork editor. Each role ('foreground', 'background', 'base')
 * takes only its latest request: an older one that still ends, well or not, changes nothing. A
 * failure keeps the last good picture until it is retried, cleared or replaced. Make a new one for
 * each opening, and close it on Save (after the deck holds the IDs) or on dismissal.
 *
 * `binding` names what the opening edits (document instance, tile, group, revision: whatever the
 * editor compares); the opening adds its own unique `generation`. isCurrent(opening) says whether
 * the editor still shows that same target, and is asked when a request ends. onChange() runs after
 * every change of pending or failed.
 *
 * request(role, load) resolves with { status: 'ready', source, role, request }, { status: 'failed',
 * error, role, request } or { status: 'stale', role, request } (ignore it). `request` is the role's
 * request number, counting up from 1.
 */
export function createArtIntake(store, { binding = {}, isCurrent = () => true, onChange = () => {} } = {}) {
  const opening = Object.freeze({ ...binding, generation: (openings += 1) });
  const roles = new Map(); // role -> { serial, controller, load, error, cleanup, good, holder }
  let closed = false;

  const roleOf = (role) => {
    let state = roles.get(role);
    if (!state) {
      state = { serial: 0, controller: null, load: null, error: null, cleanup: null, good: null, holder: store.holder(`draft:${opening.generation}:${role}`) };
      roles.set(role, state);
    }
    return state;
  };

  /** Ends a running request and forgets a failure; the last good picture stays. */
  const cancel = (role) => {
    const state = roles.get(role);
    if (!state) return;
    state.serial += 1;
    state.controller?.abort();
    state.controller = null;
    state.load = null;
    // An unresolved new-hold cleanup remains owned and continues to block Save.
    state.error = state.cleanup;
    onChange();
  };

  const errorValue = (value) => value instanceof Error
    ? value : Object.assign(new Error('Artwork admission failed'), { cause: value });

  // The actual role holder has at most one last-good ID before this attempt. add either
  // holds the new ID or leaves the holder unchanged; set revokes the old URL before drop.
  // If set fails, the old ID remains. Remove only a newly acquired ID, never retry the
  // failed old revoke. Failed new-ID cleanup stays explicitly reachable for a later retry.
  const failedAdmission = (state, added, primary) => {
    if (added === null) return primary;
    try {
      state.holder.drop(added);
      return primary;
    } catch (cleanupError) {
      const failure = new AggregateError([primary, cleanupError], 'Artwork admission and cleanup failed');
      let cleanupPending = true;
      Object.defineProperty(failure, 'retryCleanup', {
        value: () => {
          if (!cleanupPending) return false;
          state.holder.drop(added);
          cleanupPending = false;
          if (state.cleanup === failure) state.cleanup = null;
          return true;
        },
      });
      state.cleanup = failure;
      return failure;
    }
  };

  /** load(signal) captures one picture. */
  const request = async (role, load) => {
    if (closed) return { status: 'stale', role, request: 0 };
    const state = roleOf(role);
    if (state.cleanup) return { status: 'failed', error: state.cleanup, role, request: state.serial };
    state.controller?.abort();
    const serial = (state.serial += 1);
    const controller = new AbortController();
    Object.assign(state, { controller, load, error: null });
    const latest = () => !closed && state.serial === serial;
    onChange();
    if (!latest()) return { status: 'stale', role, request: serial };

    let source = null;
    let error = null;
    try {
      source = await load(controller.signal);
    } catch (thrown) {
      error = thrown;
    }
    if (!latest()) return { status: 'stale', role, request: serial };
    const current = isCurrent(opening);
    if (!latest()) return { status: 'stale', role, request: serial };
    state.controller = null;
    if (!current) {
      state.load = null;
      onChange();
      return { status: 'stale', role, request: serial };
    }
    if (error) {
      state.error = error;
      onChange();
      return { status: 'failed', error, role, request: serial };
    }
    let added = null;
    try {
      const before = new Set(state.holder.ids());
      const id = state.holder.add(source);
      if (!before.has(id)) added = id;
      state.holder.set([id]);
      state.good = id;
    } catch (primary) {
      const failure = failedAdmission(state, added, errorValue(primary));
      state.error = failure;
      onChange();
      return { status: 'failed', error: failure, role, request: serial };
    }
    state.load = null;
    onChange();
    return { status: 'ready', source, role, request: serial };
  };

  return {
    opening,
    request,
    retry(role) {
      const load = roles.get(role)?.load;
      return load ? request(role, load) : Promise.resolve({ status: 'stale', role, request: 0 });
    },
    cancel,
    /** Cancels and lets the role's captured picture go (reset, or a changed selection). */
    reset(role) {
      cancel(role);
      const state = roles.get(role);
      if (!state) return;
      if (state.cleanup) throw state.cleanup;
      try {
        state.holder.set([]);
        state.good = null;
      } catch (error) {
        state.error = errorValue(error);
        onChange();
        throw state.error;
      }
    },
    /** The original this role holds now, or null. */
    held: (role) => roles.get(role)?.good ?? null,
    failure: (role) => roles.get(role)?.error ?? null,
    pending: (role) => Boolean(roles.get(role)?.controller),
    /** Why Save must wait: 'pending', 'failed' or null. */
    blocked() {
      const states = [...roles.values()];
      if (states.some((state) => state.controller)) return 'pending';
      return states.some((state) => state.error) ? 'failed' : null;
    },
    close() {
      if (closed) return;
      // Do not discard the only explicit recovery capability for a failed new hold.
      const unresolved = [...roles.values()].find((state) => state.cleanup);
      if (unresolved) throw unresolved.cleanup;
      closed = true;
      for (const state of roles.values()) {
        state.controller?.abort();
        state.holder.release();
      }
      roles.clear();
    },
  };
}
