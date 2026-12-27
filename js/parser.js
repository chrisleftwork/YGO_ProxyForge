/**
 * Multi-format decklist parser:
 * 1. ydke:// URLs (Base64 little-endian Uint32 passcodes)
 * 2. .ydk deck files
 * 3. Free-form text lines (e.g. "3 Blue-Eyes White Dragon", "2 74677422", "1 Cyber Dragon [1]")
 *
 * The result keeps the order of the list and the deck section each card is listed under.
 */

/**
 * A list that cannot be read. `code` is 'ydke-base64', 'ydke-partial' or 'ydke-sections' (a
 * broken link), or 'quantity' (a count JavaScript cannot hold exactly, on line `line`, from 1).
 */
export class DeckInputError extends Error {
  constructor(code, message, line) {
    super(message);
    this.name = 'DeckInputError';
    this.code = code;
    if (line !== undefined) this.line = line;
  }
}

// The lookup key of a passcode: its digits without leading zeros
const passcodeKey = (digits) => digits.replace(/^0+(?=\d)/, '');

/**
 * Adds one passcode of a numeric list: it joins the entry before it when that row is the same
 * passcode in the same section, so A, A, B, A stays three entries. Each copy keeps the digits it was
 * written with: `raws` lists them (one for each copy) once they differ, as in "04031928" then
 * "4031928", and is null while every copy was written the same way (`raw`).
 */
function appendPasscode(entries, raw, section) {
  const query = passcodeKey(raw);
  const last = entries[entries.length - 1];
  if (last && last.query === query && last.section === section) {
    if (last.raws) last.raws.push(raw);
    else if (raw !== last.raw) last.raws = [...Array(last.qty).fill(last.raw), raw];
    last.qty++;
    return;
  }
  entries.push({
    query,
    isId: true,
    raw,
    raws: null,
    section,
    qty: 1,
    artIndex: 0,
    explicitArt: false,
  });
}

/**
 * Decodes a Base64 string into an array of uint32 passcodes (little-endian).
 */
function decodeYdkeSection(b64) {
  if (!b64) return [];
  let binary;
  try {
    binary = atob(b64);
  } catch {
    throw new DeckInputError('ydke-base64', 'Invalid ydke:// link: a section is not Base64');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  // Every passcode is four bytes: a section that ends partway through one is not a real link
  if (bytes.length % 4 !== 0) {
    throw new DeckInputError(
      'ydke-partial',
      'Invalid ydke:// link: a section ends partway through a passcode'
    );
  }
  const view = new DataView(bytes.buffer);
  const ids = [];
  for (let offset = 0; offset + 4 <= bytes.length; offset += 4) {
    ids.push(view.getUint32(offset, true));
  }
  return ids;
}

const YDKE_SECTIONS = ['main', 'extra', 'side'];

/**
 * Parses a ydke://<main>!<extra>!<side>! link.
 */
function parseYdke(raw, includeSide) {
  const trimmed = raw.trim();
  const payload = trimmed.slice('ydke://'.length);
  const sections = payload.split('!');
  // Only main, extra and side exist. Anything after the side section, other than the empty
  // text after a closing "!", means the link is not one we can read.
  if (sections.slice(3).some((section) => section !== '')) {
    throw new DeckInputError('ydke-sections', 'Invalid ydke:// link: more than three sections');
  }
  // Decode every section, the side too when it is left out, so a broken link fails before
  // anything is looked up or changed
  const decoded = sections.slice(0, 3).map(decodeYdkeSection);
  const entries = [];

  for (let i = 0; i < Math.min(decoded.length, includeSide ? 3 : 2); i++) {
    for (const id of decoded[i]) appendPasscode(entries, String(id), YDKE_SECTIONS[i]);
  }

  return entries;
}

/**
 * Parses .ydk content (ignores #comments and empty lines). Each passcode belongs to the section of
 * the last whole header before it; side deck passcodes count only when includeSide is set.
 * A list of bare passcodes also comes here, so the headers of a text list ("#side",
 * "## Side Deck", "# Main Deck") start a section too.
 */
function parseYdk(raw, includeSide) {
  const entries = [];
  let section = null;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    section = headingSection(trimmed) ?? section;
    if (!/^\d+$/.test(trimmed) || (section === 'side' && !includeSide)) continue;
    appendPasscode(entries, trimmed, section);
  }

  return entries;
}

const MAIN_HEADERS = ['main', 'main deck', 'maindeck'];
const EXTRA_HEADERS = ['extra', 'extra deck', 'extradeck'];
const SIDE_HEADERS = ['side', 'side deck', 'sidedeck'];

// The deck section a header starts, or null: type headers such as "Monsters" or "Fusion" start none
function sectionOf(header) {
  if (MAIN_HEADERS.includes(header)) return 'main';
  if (EXTRA_HEADERS.includes(header)) return 'extra';
  return SIDE_HEADERS.includes(header) ? 'side' : null;
}

/**
 * The section started by a "#main", "## Side Deck (15)" or "!side" line, or null. Only a whole
 * header counts: "#extra notes" and "!sideways" are comments.
 */
function headingSection(line) {
  if (line.startsWith('#')) return sectionOf(readSectionHeader(line));
  if (line.startsWith('!')) return sectionOf(readSectionHeader(line.slice(1))) === 'side' ? 'side' : null;
  return null;
}

const SECTION_HEADER_KEYWORDS = new Set([
  // Deck sections
  ...MAIN_HEADERS,
  ...EXTRA_HEADERS,
  ...SIDE_HEADERS,
  'deck', 'total', 'cards', 'carte',
  // Monster headers (IT, EN, FR, DE, PT)
  'monster', 'monsters', 'monster card', 'monster cards',
  'mostro', 'mostri', 'carta mostro', 'carte mostro',
  'monstre', 'monstres', 'carte monstre', 'cartes monstre',
  'monstro', 'monstros', 'monsterkarte', 'monsterkarten',
  // Spell headers
  'spell', 'spells', 'spell card', 'spell cards',
  'magia', 'magie', 'magias', 'carta magia', 'carte magia',
  'carte magie', 'cartes magie', 'zauber', 'zauberkarte', 'zauberkarten',
  // Trap headers
  'trap', 'traps', 'trap card', 'trap cards',
  'trappola', 'trappole', 'carta trappola', 'carte trappola',
  'piège', 'pièges', 'piege', 'pieges', 'carte piège', 'cartes piège',
  'falle', 'fallenkarte', 'fallenkarten', 'armadilha', 'armadilhas',
  // Extra / subtype section headers
  'fusion', 'fusions', 'fusione', 'fusioni',
  'synchro', 'synchros', 'xyz', 'link', 'pendulum',
  'ritual', 'rituali', 'tuner',
]);

/**
 * If a free-text line is a decklist section header (e.g. "Main Deck (40)", "=== Extra ===", "Mostri:")
 * rather than a card name, returns the header in lower case ("main deck", "extra", "mostri"),
 * or '' for a decorative separator. Returns null for a card line.
 */
function readSectionHeader(line) {
  if (/^[-=*_~.:#\s]+$/.test(line)) return '';

  const normalized = line
    .replace(/^[-=*_~#\s]+|[-=*_~:\s]+$/g, '')
    .replace(/(?:\(\s*\d+\s*\)|\[\s*\d+\s*\]|:\s*\d+)\s*$/g, '')
    .replace(/^[-=*_~#\s]+|[-=*_~:\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  return SECTION_HEADER_KEYWORDS.has(normalized) ? normalized : null;
}

/**
 * Parses free-form text lines into card query descriptors.
 * Supports:
 * - "3 Drago Bianco Occhi Blu"
 * - "2x 74677422"
 * - "1 Cyber Drago [1]" (1-based or 0-based? Prompt example says "[1]" -> we treat [N] as 0-based artIndex if 0, or 1-based? Let's treat [N] as 1-based user-facing or clamp cleanly; wait: if someone writes [1] for 2nd art or 1st art: let's parse integer N >= 0, and if N >= 1 treat as 0-based? Wait: in UI preview it says "< 1/N >", so 1-based [1] = first art, [2] = second art -> artIndex = Math.max(0, N - 1) if N >= 1, or 0 if [0].)
 */
function parseFreeText(raw, includeSide) {
  const entries = [];
  const lines = raw.split(/\r?\n/);
  // The section of the last whole deck header (type headers such as "Monsters" do not end it);
  // null before the first one
  let section = null;

  for (const [index, line] of lines.entries()) {
    let trimmed = line.trim();
    if (!trimmed) continue;

    // The .ydk side deck header, and other "!" lines, which are not cards
    if (trimmed.startsWith('!')) {
      section = headingSection(trimmed) ?? section;
      continue;
    }
    // Read headers before skipping "#" comments: "## Side Deck" and "#side" are headers
    const header = readSectionHeader(trimmed);
    if (header !== null) {
      section = sectionOf(header) ?? section;
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    let qty = 1;
    let artIndex = 0;

    // Optional trailing artwork selector [N]
    const artMatch = trimmed.match(/\[(\d+)\]\s*$/);
    if (artMatch) {
      const n = parseInt(artMatch[1], 10);
      artIndex = n > 0 ? n - 1 : 0;
      trimmed = trimmed.slice(0, artMatch.index).trim();
    }

    // Optional leading quantity: "3 ", "3x ", "x3 "
    const qtyMatch = trimmed.match(/^(\d+)\s*[xX×]?\s+(.+)$/);
    if (qtyMatch) {
      qty = readQuantity(qtyMatch[1], index + 1);
      trimmed = qtyMatch[2].trim();
    }

    // A side card left out is read all the same, so a count that is too large fails either way
    if (!trimmed || (section === 'side' && !includeSide)) continue;

    const isId = /^\d{4,10}$/.test(trimmed);
    entries.push({
      query: isId ? passcodeKey(trimmed) : trimmed,
      isId,
      raw: isId ? trimmed : null,
      raws: null,
      section,
      qty,
      artIndex,
      explicitArt: Boolean(artMatch),
    });
  }

  return entries;
}

// The count written before a card, at least 1. A count past the safe integers is refused rather
// than rounded; how many copies a deck can hold is the deck's to check.
function readQuantity(digits, line) {
  const qty = Math.max(1, Number(digits));
  if (!Number.isSafeInteger(qty)) {
    throw new DeckInputError('quantity', `Count too large: ${digits}`, line);
  }
  return qty;
}

/**
 * Auto-detects format (ydke://, .ydk, or free text) and returns normalized entries.
 * @param {string} rawText
 * @param {{ includeSide?: boolean }} [options] includeSide: false leaves out the cards listed under
 *   the side deck
 * @returns {{ query: string, isId: boolean, raw: string|null, raws: string[]|null,
 *   section: 'main'|'extra'|'side'|null, qty: number, artIndex: number, explicitArt: boolean }[]}
 *   in the order listed. query: the card's name, or its passcode without leading zeros. raw: that
 *   passcode as written, null for a name. raws: when the copies of a numeric list's entry were
 *   written with different digits, each copy's own (raws.length === qty), else null. section: null
 *   before the first deck header. explicitArt: the line ended in "[N]", an artwork chosen in the
 *   decklist. A numeric list joins only neighbouring rows of one passcode in one section.
 * @throws {DeckInputError} for a broken ydke:// link or a count too large to hold
 */
export function parseDeckInput(rawText, { includeSide = true } = {}) {
  if (!rawText || !rawText.trim()) return [];
  const trimmed = rawText.trim();

  if (trimmed.startsWith('ydke://')) {
    return parseYdke(trimmed, includeSide);
  }

  // Detect .ydk format: has a marked deck-section header / #created by and only numbers otherwise, or all
  // non-comment lines are pure numeric passcodes. A list with any other line under such headers
  // (card names, quantities) is read as text, where the same headers mark the sections.
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hasYdkHeader = lines.some((l) => headingSection(l) !== null || /^#created/i.test(l));
  const nonCommentLines = lines.filter((l) => !l.startsWith('#') && !l.startsWith('!'));
  const allNumeric = nonCommentLines.length > 0 && nonCommentLines.every((l) => /^\d{4,10}$/.test(l));
  // Full-line // comments do not change a marked numeric list into free text.
  // Keep allNumeric unchanged so unmarked lists retain their existing routing.
  const onlyNumbers = nonCommentLines.every((l) => l.startsWith('//') || /^\d+$/.test(l));

  // Both read the text as given, so a reported line number is the user's own
  if ((hasYdkHeader && onlyNumbers) || (allNumeric && nonCommentLines.length >= 2)) {
    return parseYdk(rawText, includeSide);
  }

  return parseFreeText(rawText, includeSide);
}
