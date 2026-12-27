/**
 * YGOPRODeck v7 API Client
 * - Language-aware queries (?language=it|fr|de|pt, omitted for en)
 * - ID batching (max 40 IDs per request, 120ms delay between batches)
 * - Smart fallback for English/cross-language card names
 * - localStorage caching with QuotaExceededError handling
 * - CORS-safe image URL builder via wsrv.nl
 */

const API_BASE = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';
const BATCH_SIZE = 40;
const BATCH_DELAY_MS = 120;
const NAME_BATCH_SIZE = 20;

const memoryCache = new Map();
// What each name lookup gave ({ card, untranslated, inEnglish }), by language and name, so a name
// looked up again gives the same card with its artworks in the same order (the card cache by ID
// can hold another order since). A lookup the card service failed for, even in part (inEnglish),
// is not kept, so it is tried again.
const nameCache = new Map();
// The cards a lookup of one name answered, by language and name: the artworks of a card loaded by
// name, in that answer's order (see fetchAllArtworks)
const artworkCache = new Map();

// Card records stored by earlier versions can hold a card's English text under another language
// (CL-Q08): they are all discarded once, on the first start of this version, and fetched again as
// needed. The mark is not a ygopro_ key, so making room in the storage never removes it.
const CARD_CACHE_MARK = 'gprx_card_cache';
const CARD_CACHE_VERSION = '2';

function discardOldCardCache() {
  try {
    if (localStorage.getItem(CARD_CACHE_MARK) === CARD_CACHE_VERSION) return;
    const old = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('ygopro_')) old.push(key);
    }
    for (const key of old) localStorage.removeItem(key);
    localStorage.setItem(CARD_CACHE_MARK, CARD_CACHE_VERSION);
  } catch {
    // Storage unavailable: nothing was kept from before either
  }
}
discardOldCardCache();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCacheKey(lang, id) {
  return `ygopro_${lang}_${id}`;
}

function readLocalCache(lang, id) {
  const key = getCacheKey(lang, id);
  if (memoryCache.has(key)) {
    return memoryCache.get(key);
  }
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      memoryCache.set(key, parsed);
      return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeLocalCache(lang, cardJson) {
  if (!cardJson || !cardJson.id) return;
  const key = getCacheKey(lang, cardJson.id);
  memoryCache.set(key, cardJson);
  try {
    localStorage.setItem(key, JSON.stringify(cardJson));
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22)) {
      // Evict older ygopro_ keys to make room
      try {
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('ygopro_')) {
            keysToRemove.push(k);
          }
        }
        const half = Math.ceil(keysToRemove.length / 2);
        for (let i = 0; i < half; i++) {
          localStorage.removeItem(keysToRemove[i]);
        }
        localStorage.setItem(key, JSON.stringify(cardJson));
      } catch {
        // Still full; keep in memoryCache only
      }
    }
  }
}

function buildLangParam(lang) {
  return lang && lang !== 'en' ? `&language=${encodeURIComponent(lang)}` : '';
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// The API answers 400 (or 404) when no card matches; anything else is the service failing
const isNoMatch = (err) => err?.status === 400 || err?.status === 404;

function canonicalCatalogTextId(id) {
  const value = Number.isSafeInteger(id) ? String(id) : id;
  return typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) ? value : null;
}

// Keep only unambiguous matches to the IDs of this particular request.
function exactCurrentCatalogRows(rows, requestedIds) {
  const matches = new Map();
  for (const row of rows) {
    const id = canonicalCatalogTextId(row?.id);
    if (!requestedIds.includes(id)) continue;
    matches.set(id, matches.has(id) ? null : row);
  }
  return [...matches.values()].filter(Boolean);
}

/**
 * Fetches a batch of cards by numeric IDs (max 40).
 * @param {Map<string, Error>} [failures] filled with the IDs whose lookup failed because the
 *   service did (offline, 429, 5xx), not because no card has that ID
 */
async function fetchByIds(ids, lang, failures, online = null) {
  if (ids.length === 0) return [];
  const results = [];
  const missing = [];

  for (const id of ids) {
    const cached = online ? null : readLocalCache(lang, id);
    if (cached) {
      results.push(cached);
    } else {
      missing.push(id);
    }
  }

  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    if (online?.signal?.aborted) break;
    const batch = missing.slice(i, i + BATCH_SIZE);
    const url = `${API_BASE}?id=${batch.map((id) => encodeURIComponent(id)).join(',')}${buildLangParam(lang)}`;
    try {
      const json = await fetchJson(url, online ?? undefined);
      if (Array.isArray(json.data)) {
        const rows = online ? exactCurrentCatalogRows(json.data, batch) : json.data;
        for (const card of rows) {
          if (!online) writeLocalCache(lang, card);
          results.push(card);
        }
      }
    } catch (err) {
      // An online refresh can isolate a missing ID, while an outage stops
      // the remaining work without issuing per-card retries.
      if (online && (online.signal?.aborted || !isNoMatch(err))) break;
      if (batch.length > 1) {
        for (const singleId of batch) {
          if (online?.signal?.aborted) break;
          try {
            const singleUrl = `${API_BASE}?id=${encodeURIComponent(singleId)}${buildLangParam(lang)}`;
            const singleJson = await fetchJson(singleUrl, online ?? undefined);
            if (Array.isArray(singleJson.data)) {
              if (online) {
                results.push(...exactCurrentCatalogRows(singleJson.data, [singleId]));
              } else if (singleJson.data[0]) {
                writeLocalCache(lang, singleJson.data[0]);
                results.push(singleJson.data[0]);
              }
            }
          } catch (singleErr) {
            // Card ID not found (handled by caller), or the service failed
            if (online && !isNoMatch(singleErr)) return results;
            if (failures && !isNoMatch(singleErr)) failures.set(String(singleId), singleErr);
          }
          await sleep(60);
        }
      } else {
        console.warn(`Card ID not found: ${batch[0]}`, err);
        if (failures && !isNoMatch(err)) failures.set(String(batch[0]), err);
      }
    }

    if (i + BATCH_SIZE < missing.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  return results;
}


// Check once per canonical ID without using the import cache or English fallback.
// The caller receives only text fields from exact IDs and requested-language replies.
export async function fetchCurrentCatalogText(ids, lang, signal) {
  if (!['en', 'it', 'fr', 'de', 'pt'].includes(lang) || globalThis.navigator?.onLine === false ||
      signal?.aborted) return new Map();
  const requested = [...new Set(ids.map(canonicalCatalogTextId).filter(Boolean))];
  const rows = await fetchByIds(requested, lang, null, { cache: 'no-store', signal });
  const found = new Map();
  if (signal?.aborted) return found;
  for (const row of rows) {
    const id = String(row.id);
    if ((row.language !== undefined && row.language !== lang) ||
        (row.lang !== undefined && row.lang !== lang) || row.untranslated === true ||
        (row.textLocale !== undefined && (row.textLocale?.status !== 'ok' || row.textLocale.locale !== lang))) continue;
    found.set(id, Object.freeze({ name: row.name, desc: row.desc, monster_desc: row.monster_desc,
      pend_desc: row.pend_desc, locale: lang }));
  }
  return found;
}

/**
 * Fetches a single card by name with smart language fallback:
 * 1. Try exact name in active language
 * 2. If 400/404 and lang !== 'en', try exact name in English to get ID, then fetch ID in active language
 * 3. If still not found, try fuzzy name (fname) in active lang then English
 * A name looked up again in the same language gives the card it gave the first time.
 * @returns {Promise<{ card: object, untranslated: boolean, inEnglish: Error|null }|null>} the
 *   card, or null when every lookup answered that no card matches. A card found by its English
 *   name can be the English card (never stored as the card in lang): untranslated when it has no
 *   text in lang; inEnglish, the service's error, when the lookup in lang failed (CL-Q07).
 * @throws the error of the first lookup the service failed (offline, 429, 5xx) before any card was
 *   found: whether the card exists is then unknown, so a later fallback cannot call it missing
 */
async function fetchByName(name, lang) {
  const cacheKey = `${lang}:${name.toLowerCase()}`;
  if (nameCache.has(cacheKey)) return nameCache.get(cacheKey);
  const found = await lookUpName(name, lang);
  if (found && !found.inEnglish) nameCache.set(cacheKey, found);
  return found;
}

/**
 * The card in lang of a card found by its English name: looked up by its passcode. With no text
 * in lang, the English card, marked untranslated. When the service fails for the lookup in lang,
 * the English card too, marked inEnglish with that error (CL-Q07): it is not a translation, and
 * nothing is kept, so a later lookup asks again.
 */
async function inLanguage(englishCard, lang) {
  const originalId = englishCard?.id;
  const validOriginal = (typeof originalId === 'string' && /^[1-9]\d*$/.test(originalId)) ||
    (typeof originalId === 'number' && Number.isSafeInteger(originalId) && originalId > 0);
  if (!validOriginal) {
    const error = new Error('English card identity is unavailable');
    error.code = 'identity-unavailable';
    return { card: englishCard, untranslated: false, inEnglish: error };
  }
  const expectedId = String(originalId);
  let localized = readLocalCache(lang, originalId);
  let fetched = false;
  if (!localized) {
    try {
      const url = `${API_BASE}?id=${encodeURIComponent(originalId)}${buildLangParam(lang)}`;
      const json = await fetchJson(url);
      localized = Array.isArray(json.data) ? json.data[0] : null;
      fetched = Boolean(localized);
    } catch (error) {
      console.warn(`Card ID not found: ${originalId}`, error);
      return { card: englishCard, untranslated: isNoMatch(error), inEnglish: isNoMatch(error) ? null : error };
    }
  }
  if (!localized) return { card: englishCard, untranslated: true, inEnglish: null };

  const localizedId = localized.id;
  const validLocalized = (typeof localizedId === 'string' && /^[1-9]\d*$/.test(localizedId)) ||
    (typeof localizedId === 'number' && Number.isSafeInteger(localizedId) && localizedId > 0);
  const actualId = validLocalized ? String(localizedId) : null;
  // A service may use an artwork passcode as one record's ID. Only admit a different ID when
  // both genuine image lists independently relate the two IDs; a one-sided match is ambiguous.
  const originalImages = englishCard.card_images;
  const localizedImages = localized.card_images;
  const reciprocal = actualId !== null && Array.isArray(originalImages) && Array.isArray(localizedImages) &&
    originalImages.some((image) => image?.id === actualId ||
      (typeof image?.id === 'number' && Number.isSafeInteger(image.id) && image.id > 0 && String(image.id) === actualId)) &&
    localizedImages.some((image) => image?.id === expectedId ||
      (typeof image?.id === 'number' && Number.isSafeInteger(image.id) && image.id > 0 && String(image.id) === expectedId));
  if (actualId !== expectedId && !reciprocal) {
    const error = new Error('Localized card identity could not be verified');
    error.code = 'identity-mismatch';
    return { card: englishCard, untranslated: false, inEnglish: error };
  }
  if (fetched) writeLocalCache(lang, localized);
  return { card: localized, untranslated: false, inEnglish: null };
}

async function lookUpName(name, lang) {
  const encoded = encodeURIComponent(name);
  const found = (card) => ({ card, untranslated: false, inEnglish: null });

  // 1. Direct query in target language
  try {
    const json = await fetchJson(`${API_BASE}?name=${encoded}${buildLangParam(lang)}`);
    if (Array.isArray(json.data) && json.data[0]) {
      const card = json.data[0];
      writeLocalCache(lang, card);
      return found(card);
    }
  } catch (err) {
    if (!isNoMatch(err)) throw err;
  }

  // 2. Fallback: query in English (no language param) to resolve ID, then fetch localized by ID
  if (lang !== 'en') {
    let english = null;
    try {
      const enJson = await fetchJson(`${API_BASE}?name=${encoded}`);
      if (Array.isArray(enJson.data)) english = enJson.data[0] ?? null;
    } catch (err) {
      // No English card of that name: continue to the fuzzy fallback
      if (!isNoMatch(err)) throw err;
    }
    if (english) return inLanguage(english, lang);
  }

  // 3. Fuzzy fallback (fname)
  try {
    const fnameJson = await fetchJson(`${API_BASE}?fname=${encoded}${buildLangParam(lang)}`);
    if (Array.isArray(fnameJson.data) && fnameJson.data[0]) {
      const card = fnameJson.data[0];
      writeLocalCache(lang, card);
      return found(card);
    }
  } catch (err) {
    if (!isNoMatch(err)) throw err;
    if (lang !== 'en') {
      let english = null;
      try {
        const enFname = await fetchJson(`${API_BASE}?fname=${encoded}`);
        if (Array.isArray(enFname.data)) english = enFname.data[0] ?? null;
      } catch (enErr) {
        if (!isNoMatch(enErr)) throw enErr;
      }
      if (english) return inLanguage(english, lang);
    }
  }

  return null;
}

/**
 * The card with the artwork of `passcode` first and its other artworks after it by passcode: a
 * copy, so the cached card keeps the API's order. A card without that artwork, or with one
 * artwork, is given as it is.
 */
function withArtworkFirst(card, passcode) {
  const images = card.card_images || [];
  const own = images.find((img) => img.id === passcode);
  if (!own || images.length < 2) return card;
  const others = images.filter((img) => img !== own).sort((a, b) => a.id - b.id);
  return { ...card, card_images: [own, ...others] };
}

/**
 * Resolves parsed deck entries into YGOPRODeck card objects. A card loaded by passcode shows that
 * passcode's artwork first, even when the API answers one card for several requested passcodes.
 * @param {{ query: string, isId: boolean, qty: number, artIndex: number }[]} entries
 * @param {string} lang
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<{ resolved: Array<{ entry: object, cardJson: object, textLocale: object|null }>, notFound: string[],
 *   failed: Array<{ query: string, error: Error }>, untranslated: string[],
 *   inEnglish: Array<{ query: string, error: Error }> }>} failed: the entries of notFound whose
 *   lookup failed because the service did, which says nothing about whether the card exists;
 *   untranslated: the names in resolved found only by their English name, whose card has no text
 *   in lang and is the English card; inEnglish: the names in resolved found by their English name
 *   that are the English card because the service failed for lang. Each resolved occurrence also
 *   carries its own frozen { cardId, requestedLocale, locale, status } describing the exact card
 *   returned for that occurrence. textLocale is null when the identity or locale is not known.
 *   The query-keyed notice arrays remain summaries and must not be used to infer per-entry status.
 */
export async function resolveDeckCards(entries, lang, onProgress) {
  const indexed = entries.map((entry, index) => ({ entry, index }));
  const idEntries = indexed.filter(({ entry }) => entry.isId);
  const nameEntries = indexed.filter(({ entry }) => !entry.isId);
  const requestedLocale = ['it', 'en', 'fr', 'de', 'pt'].includes(lang) ? lang : null;

  const total = entries.length;
  let done = 0;
  const report = () => {
    if (onProgress) onProgress(done, total);
  };
  report();

  const resolvedMap = new Map();
  const notFound = [];
  const failed = [];
  const untranslated = [];
  const inEnglish = [];
  const failures = new Map();

  // Batch fetch all ID entries
  if (idEntries.length > 0) {
    const uniqueIds = [...new Set(idEntries.map(({ entry }) => entry.query))];
    const cards = await fetchByIds(uniqueIds, lang, failures);
    const byId = new Map();
    for (const c of cards) {
      byId.set(String(c.id), c);
    }
    // Also index card_images IDs in case passcode in .ydk is an alternate art ID. A card's own
    // passcode wins: cards with every artwork listed contain each other's passcodes.
    for (const c of cards) {
      for (const img of c.card_images || []) {
        if (!byId.has(String(img.id))) byId.set(String(img.id), c);
      }
    }

    for (const { entry, index } of idEntries) {
      const card = byId.get(String(parseInt(entry.query, 10))) || byId.get(entry.query);
      if (card) {
        const cardJson = withArtworkFirst(card, Number(entry.query));
        const id = cardJson.id;
        const validId = (typeof id === 'string' && /^[1-9]\d*$/.test(id)) ||
          (typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
        const cardId = validId ? String(id) : null;
        const textLocale = requestedLocale && cardId !== null
          ? Object.freeze({ cardId, requestedLocale, locale: requestedLocale, status: 'ok' }) : null;
        resolvedMap.set(index, { cardJson, textLocale });
      } else {
        notFound.push(entry.query);
        const error = failures.get(entry.query);
        if (error) failed.push({ query: entry.query, error });
      }
      done++;
      report();
    }
  }

  // Resolve name entries sequentially with gentle rate-limit spacing. A name the service failed
  // for is not loaded, like a passcode it failed for, and the other names keep loading.
  for (let i = 0; i < nameEntries.length; i++) {
    const { entry, index } = nameEntries[i];
    let found = null;
    try {
      found = await fetchByName(entry.query, lang);
    } catch (error) {
      failed.push({ query: entry.query, error });
    }
    if (found) {
      const cardJson = found.card;
      const id = cardJson.id;
      const validId = (typeof id === 'string' && /^[1-9]\d*$/.test(id)) ||
        (typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
      const cardId = validId ? String(id) : null;
      const fallback = found.untranslated || found.inEnglish;
      const trustworthy = requestedLocale && cardId !== null &&
        !(found.untranslated && found.inEnglish) && (!fallback || requestedLocale !== 'en');
      const textLocale = trustworthy ? Object.freeze({
        cardId, requestedLocale, locale: fallback ? 'en' : requestedLocale,
        status: found.inEnglish ? 'lookup-error' : found.untranslated ? 'untranslated' : 'ok',
      }) : null;
      resolvedMap.set(index, { cardJson, textLocale });
      if (found.untranslated) untranslated.push(entry.query);
      if (found.inEnglish) inEnglish.push({ query: entry.query, error: found.inEnglish });
    } else {
      notFound.push(entry.query);
    }
    done++;
    report();
    if (i < nameEntries.length - 1) {
      await sleep(80);
    }
  }

  const resolved = [];
  for (const { entry, index } of indexed) {
    const result = resolvedMap.get(index);
    if (result) {
      resolved.push({ entry, ...result });
    }
  }

  return { resolved, notFound, failed, untranslated, inEnglish };
}

/**
 * The cards a lookup of `name` alone answers in lang, or null when the lookup fails. Answers are
 * kept, so the same name gives the same artworks in the same order again.
 */
async function cardsOfName(name, lang) {
  const cacheKey = `${lang}:${name.toLowerCase()}`;
  if (artworkCache.has(cacheKey)) return artworkCache.get(cacheKey);
  try {
    const json = await fetchJson(`${API_BASE}?name=${encodeURIComponent(name)}${buildLangParam(lang)}`);
    const cards = Array.isArray(json.data) ? json.data : [];
    artworkCache.set(cacheKey, cards);
    return cards;
  } catch (err) {
    console.warn('Artwork lookup failed:', err);
    return null;
  }
}

/**
 * Gives cards loaded by passcode, and cards with a single image, their full list of artworks,
 * looked up by name. A card loaded by passcode shows that passcode's artwork first, then the others
 * by passcode. A card loaded by name keeps the API's order for a lookup of its name alone, the
 * same as a lookup by name that answers every artwork, so "[N]" means the same artwork however the
 * card was found and whatever else is loaded with it (a lookup of several names can answer
 * another order). A failed lookup leaves a card as it was.
 * @param {Array<{ entry: object, cardJson: object }>} resolved from resolveDeckCards
 * @param {string} lang
 * @returns {Promise<object[]>} the card of each resolved entry, in the same order
 */
export async function fetchAllArtworks(resolved, lang) {
  const ownPasscode = ({ entry, cardJson }) => (entry.isId ? Number(entry.query) : cardJson.id);
  // Cards loaded by passcode and by name order their artworks differently
  const keyOf = (r) => `${r.entry.isId ? 'id' : 'name'}:${ownPasscode(r)}`;
  const needsLookUp = ({ entry, cardJson }) => entry.isId || cardJson.card_images?.length === 1;
  const toLookUp = resolved.filter(needsLookUp);
  const names = [...new Set(toLookUp.map((r) => r.cardJson.name))];
  const enriched = new Map();
  // Cards loaded by name that have more artworks: their order comes from their name alone
  const byName = new Map();

  for (let i = 0; i < names.length; i += NAME_BATCH_SIZE) {
    const batch = names.slice(i, i + NAME_BATCH_SIZE);
    try {
      const query = encodeURIComponent(batch.join('|'));
      const json = await fetchJson(`${API_BASE}?name=${query}${buildLangParam(lang)}`);
      // A lookup of one name is that name's own answer
      if (batch.length === 1 && Array.isArray(json.data)) {
        artworkCache.set(`${lang}:${batch[0].toLowerCase()}`, json.data);
      }
      for (const r of toLookUp) {
        const own = ownPasscode(r);
        if (!batch.includes(r.cardJson.name) || enriched.has(keyOf(r))) continue;
        const match = json.data.find((c) => c.card_images.some((img) => img.id === own));
        if (!match || match.card_images.length < 2) continue;
        if (r.entry.isId) {
          const images = withArtworkFirst(match, own).card_images;
          enriched.set(keyOf(r), { ...r.cardJson, card_images: images });
        } else {
          byName.set(keyOf(r), r);
        }
      }
    } catch (err) {
      console.warn('Artwork lookup failed:', err);
    }
    if (i + NAME_BATCH_SIZE < names.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  for (const r of byName.values()) {
    const own = ownPasscode(r);
    const cached = artworkCache.has(`${lang}:${r.cardJson.name.toLowerCase()}`);
    if (!cached) await sleep(80);
    const cards = await cardsOfName(r.cardJson.name, lang);
    const match = cards?.find((c) => c.card_images?.some((img) => img.id === own));
    if (match && match.card_images.length > 1) {
      enriched.set(keyOf(r), { ...r.cardJson, card_images: match.card_images });
    }
  }

  return resolved.map((r) => (needsLookUp(r) && enriched.get(keyOf(r))) || r.cardJson);
}

/**
 * Returns CORS-safe proxy URL (wsrv.nl) and direct fallback URL for an artwork. With `width`,
 * the proxy scales the image down to that many pixels wide.
 */
export function buildCorsSafeImageUrls(rawUrl, width) {
  if (!rawUrl) return { primary: '', fallback: '' };
  const withoutProtocol = rawUrl.replace(/^https?:\/\//i, '');
  const resize = width ? `&w=${width}` : '';
  const primary = `https://wsrv.nl/?url=${encodeURIComponent(withoutProtocol)}${resize}&output=jpg&q=95`;
  return { primary, fallback: rawUrl };
}

