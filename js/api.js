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
const nameToIdCache = new Map();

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

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// The API answers 400 (or 404) when no card matches; anything else is the service failing
const isNoMatch = (err) => err?.status === 400 || err?.status === 404;

/**
 * Fetches a batch of cards by numeric IDs (max 40).
 * @param {Map<string, Error>} [failures] filled with the IDs whose lookup failed because the
 *   service did (offline, 429, 5xx), not because no card has that ID
 */
async function fetchByIds(ids, lang, failures) {
  if (ids.length === 0) return [];
  const results = [];
  const missing = [];

  for (const id of ids) {
    const cached = readLocalCache(lang, id);
    if (cached) {
      results.push(cached);
    } else {
      missing.push(id);
    }
  }

  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);
    const url = `${API_BASE}?id=${batch.map((id) => encodeURIComponent(id)).join(',')}${buildLangParam(lang)}`;
    try {
      const json = await fetchJson(url);
      if (Array.isArray(json.data)) {
        for (const card of json.data) {
          writeLocalCache(lang, card);
          results.push(card);
        }
      }
    } catch (err) {
      // Fallback: if batch failed (e.g. one invalid ID in batch), try individually
      if (batch.length > 1) {
        for (const singleId of batch) {
          try {
            const singleUrl = `${API_BASE}?id=${encodeURIComponent(singleId)}${buildLangParam(lang)}`;
            const singleJson = await fetchJson(singleUrl);
            if (Array.isArray(singleJson.data) && singleJson.data[0]) {
              writeLocalCache(lang, singleJson.data[0]);
              results.push(singleJson.data[0]);
            }
          } catch (singleErr) {
            // Card ID not found (handled by caller), or the service failed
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

/**
 * Fetches a single card by name with smart language fallback:
 * 1. Try exact name in active language
 * 2. If 400/404 and lang !== 'en', try exact name in English to get ID, then fetch ID in active language
 * 3. If still not found, try fuzzy name (fname) in active lang then English
 */
async function fetchByName(name, lang) {
  const cacheKey = `${lang}:${name.toLowerCase()}`;
  if (nameToIdCache.has(cacheKey)) {
    const cachedId = nameToIdCache.get(cacheKey);
    const cachedCard = readLocalCache(lang, cachedId);
    if (cachedCard) return cachedCard;
  }

  const encoded = encodeURIComponent(name);

  // 1. Direct query in target language
  try {
    const json = await fetchJson(`${API_BASE}?name=${encoded}${buildLangParam(lang)}`);
    if (Array.isArray(json.data) && json.data[0]) {
      const card = json.data[0];
      writeLocalCache(lang, card);
      nameToIdCache.set(cacheKey, card.id);
      return card;
    }
  } catch (err) {
    if (err.status !== 400 && err.status !== 404) {
      throw err;
    }
  }

  // 2. Fallback: query in English (no language param) to resolve ID, then fetch localized by ID
  if (lang !== 'en') {
    try {
      const enJson = await fetchJson(`${API_BASE}?name=${encoded}`);
      if (Array.isArray(enJson.data) && enJson.data[0]) {
        const cardId = enJson.data[0].id;
        nameToIdCache.set(cacheKey, cardId);
        const localized = await fetchByIds([cardId], lang);
        if (localized[0]) return localized[0];
        // If localized unavailable, return English fallback
        writeLocalCache(lang, enJson.data[0]);
        return enJson.data[0];
      }
    } catch {
      // Continue to fuzzy fallback
    }
  }

  // 3. Fuzzy fallback (fname)
  try {
    const fnameJson = await fetchJson(`${API_BASE}?fname=${encoded}${buildLangParam(lang)}`);
    if (Array.isArray(fnameJson.data) && fnameJson.data[0]) {
      const card = fnameJson.data[0];
      writeLocalCache(lang, card);
      nameToIdCache.set(cacheKey, card.id);
      return card;
    }
  } catch {
    if (lang !== 'en') {
      try {
        const enFname = await fetchJson(`${API_BASE}?fname=${encoded}`);
        if (Array.isArray(enFname.data) && enFname.data[0]) {
          const cardId = enFname.data[0].id;
          nameToIdCache.set(cacheKey, cardId);
          const localized = await fetchByIds([cardId], lang);
          if (localized[0]) return localized[0];
          return enFname.data[0];
        }
      } catch {
        // Not found
      }
    }
  }

  return null;
}

/**
 * Resolves parsed deck entries into YGOPRODeck card objects.
 * @param {{ query: string, isId: boolean, qty: number, artIndex: number }[]} entries
 * @param {string} lang
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<{ resolved: Array<{ entry: object, cardJson: object }>, notFound: string[],
 *   failed: Array<{ query: string, error: Error }> }>} failed: the entries of notFound whose
 *   lookup failed because the service did, which says nothing about whether the card exists
 */
export async function resolveDeckCards(entries, lang, onProgress) {
  const idEntries = entries.filter((e) => e.isId);
  const nameEntries = entries.filter((e) => !e.isId);

  const total = entries.length;
  let done = 0;
  const report = () => {
    if (onProgress) onProgress(done, total);
  };
  report();

  const resolvedMap = new Map();
  const notFound = [];
  const failed = [];
  const failures = new Map();

  // Batch fetch all ID entries
  if (idEntries.length > 0) {
    const uniqueIds = [...new Set(idEntries.map((e) => e.query))];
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

    for (const entry of idEntries) {
      const card = byId.get(String(parseInt(entry.query, 10))) || byId.get(entry.query);
      if (card) {
        resolvedMap.set(entry, card);
      } else {
        notFound.push(entry.query);
        const error = failures.get(entry.query);
        if (error) failed.push({ query: entry.query, error });
      }
      done++;
      report();
    }
  }

  // Resolve name entries sequentially with gentle rate-limit spacing
  for (let i = 0; i < nameEntries.length; i++) {
    const entry = nameEntries[i];
    const card = await fetchByName(entry.query, lang);
    if (card) {
      resolvedMap.set(entry, card);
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
  for (const entry of entries) {
    const cardJson = resolvedMap.get(entry);
    if (cardJson) {
      resolved.push({ entry, cardJson });
    }
  }

  return { resolved, notFound, failed };
}

/**
 * Gives cards loaded by passcode, and cards with a single image, their full list of artworks,
 * looked up by name: the loaded passcode's artwork first, then the others by passcode. Cards
 * loaded by name with several artworks keep the API's order, so "[N]" keeps its meaning.
 * A failed lookup leaves a card as it was.
 * @param {Array<{ entry: object, cardJson: object }>} resolved from resolveDeckCards
 * @param {string} lang
 * @returns {Promise<object[]>} the card of each resolved entry, in the same order
 */
export async function fetchAllArtworks(resolved, lang) {
  const ownPasscode = ({ entry, cardJson }) => (entry.isId ? Number(entry.query) : cardJson.id);
  const needsLookUp = ({ entry, cardJson }) => entry.isId || cardJson.card_images?.length === 1;
  const toLookUp = resolved.filter(needsLookUp);
  const names = [...new Set(toLookUp.map((r) => r.cardJson.name))];
  const enriched = new Map();

  for (let i = 0; i < names.length; i += NAME_BATCH_SIZE) {
    const batch = names.slice(i, i + NAME_BATCH_SIZE);
    try {
      const query = encodeURIComponent(batch.join('|'));
      const json = await fetchJson(`${API_BASE}?name=${query}${buildLangParam(lang)}`);
      for (const r of toLookUp) {
        const own = ownPasscode(r);
        if (!batch.includes(r.cardJson.name) || enriched.has(own)) continue;
        const match = json.data.find((c) => c.card_images.some((img) => img.id === own));
        if (!match || match.card_images.length < 2) continue;
        const others = match.card_images.filter((img) => img.id !== own).sort((a, b) => a.id - b.id);
        const ownImage = match.card_images.find((img) => img.id === own);
        enriched.set(own, { ...r.cardJson, card_images: [ownImage, ...others] });
      }
    } catch (err) {
      console.warn('Artwork lookup failed:', err);
    }
    if (i + NAME_BATCH_SIZE < names.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  return resolved.map((r) => (needsLookUp(r) && enriched.get(ownPasscode(r))) || r.cardJson);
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

