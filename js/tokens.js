/**
 * Token Stats Registry
 * YGOPRODeck returns Token cards without Attribute, Level, ATK or DEF; those are printed
 * on the card that summons the Token. ./token_stats.json holds them by Token passcode.
 * Rebuild it with: python tools/gen_token_stats.py
 */

const TOKEN_STATS_URL = './token_stats.json';
const API_BASE = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';
// Source card names per request, to keep the URL short
const NAME_BATCH = 20;

// (Race[/Tuner]/ATTRIBUTE/Level N/ATK x/DEF y); old texts write "3 Stars" for the Level.
// Same pattern as tools/gen_token_stats.py.
const STATS_RE =
  /\(([^()]*?)\/(LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE)\/(?:Level (\d+|\?)|(\d+) Stars?)\/ATK (\d+|\?)\/DEF (\d+|\?)\)/gi;
const SOURCE_RE = /Special Summoned with the effect of "([^"]+)"/;

let tokenStats = {};
let loadPromise = null;

export function initTokenStats() {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const res = await fetch(TOKEN_STATS_URL, { cache: 'no-store' });
      if (!res.ok) return tokenStats;
      const data = await res.json();
      if (data && typeof data === 'object') {
        tokenStats = data;
      }
    } catch (err) {
      console.warn('[Tokens] Unable to load token_stats.json:', err);
    }
    return tokenStats;
  })();

  return loadPromise;
}

/**
 * Returns the card JSON with the Token's Attribute / Level / ATK / DEF filled in where the
 * API left them out. Non-Token cards and Tokens with variable stats are returned unchanged.
 */
export function withTokenStats(cardJson) {
  const isToken =
    (cardJson?.frameType || '').toLowerCase() === 'token' ||
    (cardJson?.type || '').toLowerCase() === 'token';
  const stats = isToken ? tokenStats[String(cardJson.id)] : null;
  if (!stats) return cardJson;

  const filled = { ...cardJson };
  if (filled.attribute == null && stats.attribute) filled.attribute = stats.attribute;
  if (filled.level == null && typeof stats.level === 'number') filled.level = stats.level;
  if (filled.atk == null && stats.atk != null) filled.atk = stats.atk;
  if (filled.def == null && stats.def != null) filled.def = stats.def;
  return filled;
}

function statValue(raw) {
  return raw === '?' ? '?' : Number(raw);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fetchCards(query) {
  const res = await fetch(`${API_BASE}?${query}`);
  if (res.status === 400) return []; // YGOPRODeck answers 400 when nothing matches
  if (!res.ok) throw new Error(`YGOPRODeck HTTP ${res.status}`);
  const json = await res.json();
  return Array.isArray(json?.data) ? json.data : [];
}

/**
 * Finds the stats block printed right after the Token's quoted name in a card's text.
 */
function findStatsInText(tokenName, desc) {
  const before = new RegExp(`"${escapeRegExp(tokenName)}s?"\\s*$`, 'i');
  for (const m of String(desc || '').matchAll(STATS_RE)) {
    if (!before.test(desc.slice(Math.max(0, m.index - 120), m.index))) continue;
    return {
      attribute: m[2].toUpperCase(),
      level: statValue(m[3] ?? m[4]),
      atk: statValue(m[5]),
      def: statValue(m[6]),
    };
  }
  return null;
}

/**
 * Re-fetches every Token from YGOPRODeck and reads its stats from the card that summons it
 * (the one its own text names). Live results replace the bundled table; Tokens whose source
 * card can't be found keep their bundled stats. Always reads English text, since the
 * pattern is English.
 * @returns {Promise<{ tokens: number, updated: number }>}
 */
export async function refetchTokenStats() {
  await initTokenStats();
  const tokens = await fetchCards('type=Token');

  const sourceOf = new Map();
  for (const tok of tokens) {
    const src = SOURCE_RE.exec(tok.desc || '');
    if (src) sourceOf.set(tok.id, src[1]);
  }

  const sourceNames = [...new Set(sourceOf.values())];
  const sourceDesc = new Map();
  for (let i = 0; i < sourceNames.length; i += NAME_BATCH) {
    const batch = sourceNames.slice(i, i + NAME_BATCH);
    const cards = await fetchCards(`name=${encodeURIComponent(batch.join('|'))}`);
    for (const card of cards) sourceDesc.set(card.name, card.desc || '');
  }

  const next = { ...tokenStats };
  let updated = 0;
  for (const tok of tokens) {
    const source = sourceOf.get(tok.id);
    const stats = source ? findStatsInText(tok.name, sourceDesc.get(source)) : null;
    if (!stats) continue;
    const prev = next[String(tok.id)];
    const entry = { name: tok.name, ...stats };
    if (JSON.stringify(prev) !== JSON.stringify(entry)) updated++;
    next[String(tok.id)] = entry;
  }
  tokenStats = next;
  return { tokens: tokens.length, updated };
}
