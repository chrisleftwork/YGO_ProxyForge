/**
 * Set Catalog Registry (Fixed prefix: GPRX)
 * Assigns a persistent incremental set code per unique card ID:
 *   e.g. GPRX-IT001, GPRX-EN001, GPRX-FR001, GPRX-DE001, GPRX-PT001
 *
 * Persistence:
 * - Loads static seed from ./catalog.json
 * - Merges & persists incremental updates in localStorage
 * - Optional remote sync via Google Apps Script Web App URL (GOOGLE_SHEET_ENDPOINT)
 * - Supports exporting/importing catalog.json from the UI
 *
 * NOTE: SET_PREFIX is intentionally hardcoded here and cannot be modified from the UI.
 */

const SET_PREFIX = 'GPRX';
const STORAGE_KEY = 'gprx_set_catalog_v1';
const SEED_CATALOG_URL = './catalog.json';

// Optional: paste your deployed Google Apps Script Web App URL here to sync with Google Sheets
const GOOGLE_SHEET_ENDPOINT = 'https://script.google.com/macros/s/AKfycbyDWmahrpvpgsKas_E97EtAN16OAh6tSfdDriQly1jZuxeL0Zt3Frl5zNd4C7KpraLgoA/exec';

let catalog = {
  prefix: SET_PREFIX,
  nextNumber: 1,
  cards: {},
};

let initPromise = null;

function readLocalStorageCatalog() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.cards && typeof parsed.cards === 'object') {
      return parsed;
    }
  } catch {
    // Ignore invalid storage data
  }
  return null;
}

function saveLocalStorageCatalog() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(catalog));
  } catch (err) {
    console.warn('[Catalog] Unable to save catalog to localStorage:', err);
  }
}

/**
 * Merges incoming card entries into the active catalog without overwriting existing numbers.
 */
function mergeCatalogData(source, reassignCollisions = false) {
  if (!source || typeof source !== 'object' || !source.cards || typeof source.cards !== 'object') {
    return;
  }

  const usedNumbers = new Set(
    Object.values(catalog.cards)
      .map((entry) => Number(entry.number))
      .filter((n) => Number.isInteger(n) && n > 0)
  );

  let maxNum = 0;
  for (const n of usedNumbers) {
    if (n > maxNum) maxNum = n;
  }

  const pendingCollisions = [];

  for (const [cardId, entry] of Object.entries(source.cards)) {
    const num = Number(entry?.number);
    if (!Number.isInteger(num) || num <= 0) continue;

    if (!catalog.cards[cardId]) {
      if (!usedNumbers.has(num)) {
        catalog.cards[cardId] = {
          number: num,
          passcode: entry.passcode || String(cardId).padStart(8, '0'),
          name: entry.name || '',
          addedAt: entry.addedAt || new Date().toISOString(),
        };
        usedNumbers.add(num);
        if (num > maxNum) maxNum = num;
      } else if (reassignCollisions) {
        pendingCollisions.push([cardId, entry]);
      }
    }
  }

  const sourceNext = Number(source.nextNumber) || 1;
  catalog.nextNumber = Math.max(catalog.nextNumber, sourceNext, maxNum + 1);

  for (const [cardId, entry] of pendingCollisions) {
    const newNum = catalog.nextNumber++;
    catalog.cards[cardId] = {
      number: newNum,
      passcode: entry.passcode || String(cardId).padStart(8, '0'),
      name: entry.name || '',
      addedAt: entry.addedAt || new Date().toISOString(),
    };
  }

  catalog.prefix = SET_PREFIX;
}

async function fetchJsonSafe(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

let pendingRemoteBatch = [];
let remoteFlushTimer = null;

async function flushRemoteBatch() {
  remoteFlushTimer = null;
  if (!GOOGLE_SHEET_ENDPOINT || pendingRemoteBatch.length === 0) {
    pendingRemoteBatch = [];
    return;
  }

  const batch = pendingRemoteBatch;
  pendingRemoteBatch = [];

  try {
    const res = await fetch(GOOGLE_SHEET_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'registerBatch',
        prefix: SET_PREFIX,
        items: batch,
      }),
    });
    if (res.ok) {
      const remoteData = await res.json().catch(() => null);
      if (remoteData && remoteData.cards) {
        catalog = { prefix: SET_PREFIX, nextNumber: 1, cards: {} };
        mergeCatalogData(remoteData);
        saveLocalStorageCatalog();
      }
    }
  } catch (err) {
    console.warn('[Catalog] Remote Google Sheet sync failed:', err);
  }
}

function queueCardForRemote(cardId, entry) {
  if (!GOOGLE_SHEET_ENDPOINT) return;
  pendingRemoteBatch.push({
    cardId,
    number: entry.number,
    passcode: entry.passcode,
    name: entry.name,
    addedAt: entry.addedAt,
  });
  if (!remoteFlushTimer) {
    remoteFlushTimer = setTimeout(flushRemoteBatch, 350);
  }
}

/**
 * Initializes the catalog from ./catalog.json, localStorage, and optional Google Sheet endpoint.
 */
export function initCatalog() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const localData = readLocalStorageCatalog();

    const [seedData, remoteData] = await Promise.all([
      fetchJsonSafe(SEED_CATALOG_URL),
      GOOGLE_SHEET_ENDPOINT ? fetchJsonSafe(GOOGLE_SHEET_ENDPOINT) : Promise.resolve(null),
    ]);

    // Authoritative priority: Remote Google Sheet > static ./catalog.json > localStorage
    catalog = { prefix: SET_PREFIX, nextNumber: 1, cards: {} };
    if (remoteData) mergeCatalogData(remoteData);
    if (seedData) mergeCatalogData(seedData, Boolean(remoteData));
    if (localData) mergeCatalogData(localData, true);

    // Push any local/seed cards missing from the remote Sheet
    if (GOOGLE_SHEET_ENDPOINT && remoteData && remoteData.cards) {
      for (const [cardId, entry] of Object.entries(catalog.cards)) {
        if (!remoteData.cards[cardId]) {
          queueCardForRemote(cardId, entry);
        }
      }
    }

    saveLocalStorageCatalog();
    return catalog;
  })();

  return initPromise;
}

/**
 * Formats a set code like GPRX-IT001.
 */
export function formatSetCode(number, lang = 'it') {
  const langCode = String(lang || 'it').trim().slice(0, 2).toUpperCase() || 'IT';
  const padded = String(Math.max(1, Number(number) || 1)).padStart(3, '0');
  return `${SET_PREFIX}-${langCode}${padded}`;
}

/**
 * Perform the ordinary assignment once and retain the raw number used to format that result.
 * The optional receipt is available only for a canonical source ID, supported language and
 * positive safe integer actually present on the assigned catalog row. It is not reconstructed
 * from the formatted string. A null receipt means unavailable, not a known blank.
 */
export function assignSetCodeWithReceipt(cardJson, lang = 'it') {
  const sourceId = cardJson?.id;
  if (!sourceId) return Object.freeze({ setCode: '', receipt: null });

  // Ensure localStorage was loaded even if called before initCatalog() resolves
  if (!initPromise) {
    const localData = readLocalStorageCatalog();
    if (localData) mergeCatalogData(localData);
  }

  const cardId = String(sourceId);
  let entry = catalog.cards[cardId];

  if (!entry) {
    const num = catalog.nextNumber++;
    entry = {
      number: num,
      passcode: cardId.padStart(8, '0'),
      name: cardJson.name || '',
      addedAt: new Date().toISOString(),
    };
    catalog.cards[cardId] = entry;
    saveLocalStorageCatalog();
    queueCardForRemote(cardId, entry);
  }

  const number = entry.number;
  const setCode = formatSetCode(number, lang);
  const validId = (typeof sourceId === 'string' && /^[1-9]\d*$/.test(sourceId)) ||
    (typeof sourceId === 'number' && Number.isSafeInteger(sourceId) && sourceId > 0);
  const rowProperty = Object.getOwnPropertyDescriptor(catalog.cards, cardId);
  const numberProperty = Object.getOwnPropertyDescriptor(entry, 'number');
  const receipt = validId && ['it', 'en', 'fr', 'de', 'pt'].includes(lang) &&
    Number.isSafeInteger(number) && number > 0 && rowProperty?.value === entry &&
    numberProperty && Object.hasOwn(numberProperty, 'value') && numberProperty.value === number
    ? Object.freeze({ cardId, number, language: lang, setCode }) : null;
  return Object.freeze({ setCode, receipt });
}

/**
 * Looks up or assigns a persistent incremental number for a unique card ID,
 * returning the formatted set code for the active language.
 */
export function assignSetCode(cardJson, lang = 'it') {
  return assignSetCodeWithReceipt(cardJson, lang).setCode;
}

/**
 * Returns summary stats for the UI (prefix is read-only).
 */
export function getCatalogStats() {
  return {
    prefix: SET_PREFIX,
    count: Object.keys(catalog.cards).length,
    nextNumber: catalog.nextNumber,
  };
}

/**
 * Exports the full catalog as a formatted JSON string for saving/updating catalog.json.
 */
export function exportCatalogJson() {
  return JSON.stringify(
    {
      prefix: SET_PREFIX,
      nextNumber: catalog.nextNumber,
      cards: catalog.cards,
    },
    null,
    2
  );
}

/**
 * Imports and merges an external catalog JSON string into the active catalog.
 */
export function importCatalogJson(rawJson) {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object' || !parsed.cards || typeof parsed.cards !== 'object') {
    throw new Error('Invalid catalog JSON format.');
  }
  mergeCatalogData(parsed);
  saveLocalStorageCatalog();
  return getCatalogStats();
}

