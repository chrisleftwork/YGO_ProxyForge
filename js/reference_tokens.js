/** Authenticated offline Token card source (P11).
 * The separately versioned projection retains the original catalog card and
 * gallery, the bundled registry facts, and their literal summoning-text evidence.
 * All input bytes are supplied by the checked local resource owner.
 */
import { CATALOG_SOURCE, CatalogSourceError, getReferenceState } from './reference.js';
import { parseStrictJson } from './project/archive.js';

const freeze = Object.freeze;

export const TOKEN_CATALOG_SOURCE = freeze({
  datasetId: 'pf-token-catalog-source',
  version: '2026-12-14.token-catalog-source.b03a-b11b3.1',
  path: 'assets/reference/token-catalog-source.json',
  sha256: '3b6de3fa3d34b63fc56ccec0fdc414848b98fb51ce340bb885027fe6583bed5c',
  bytes: 80813,
  registry: freeze({ path: 'token_stats.json', sha256: '585a5485404c7ce0a09509c23a47079ab27d0c75ec2e09bb2733cdb32a834cad', bytes: 12547 }),
  catalog: freeze({ datasetId: CATALOG_SOURCE.datasetId, version: CATALOG_SOURCE.version,
    path: CATALOG_SOURCE.path, sha256: CATALOG_SOURCE.sha256, bytes: CATALOG_SOURCE.bytes,
    sourceSha256: CATALOG_SOURCE.sourceSha256 }),
});

const ID = /^[1-9][0-9]{0,9}$/;
const ATTRIBUTES = new Set(['DARK', 'DIVINE', 'EARTH', 'FIRE', 'LIGHT', 'WATER', 'WIND']);
const STAT_KEYS = ['attribute', 'atk', 'level', 'def'];
const GALLERY_KEYS = ['id', 'image_url', 'image_url_small', 'image_url_cropped'];
const LITERAL_STATS = /^"([^"\r\n]+)"\s*\(([^()\r\n]*?)\/(LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE)\/(?:Level (\d+|\?)|(\d+) Stars?)\/ATK (\d+|\?)\/DEF (\d+|\?)\)$/i;

function refuse(reason, detail = null) {
  throw new CatalogSourceError(reason, detail);
}

function check(condition, detail) {
  if (!condition) refuse('source-invalid', detail);
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function exactRecord(value, expected) {
  return exactKeys(value, Object.keys(expected)) &&
    Object.entries(expected).every(([key, field]) => value[key] === field);
}

function currentReference(reference, captured = null) {
  const ready = getReferenceState();
  if (!reference || ready.state !== 'ready' || ready.view !== reference ||
      (captured !== null && ready !== captured)) refuse('reference-not-current');
  const { descriptor, resources } = reference;
  if (descriptor.contract !== 'C02' || descriptor.version !== 1 || descriptor.datasetId !== 'pf-reference' ||
      descriptor.datasetVersion !== CATALOG_SOURCE.referenceVersion || descriptor.sha256 !== CATALOG_SOURCE.indexSha256 ||
      resources.manifest.path !== 'manifest.json' || resources.manifest.sha256 !== CATALOG_SOURCE.manifestSha256 ||
      resources.index.path !== 'index.json' || resources.index.sha256 !== CATALOG_SOURCE.indexSha256) {
    refuse('reference-incompatible');
  }
  return ready;
}

function idOf(value) {
  return Number.isSafeInteger(value) && ID.test(String(value)) ? String(value) : null;
}

const statValue = (value) => value === '?' ? '?' : Number(value);
const knownStat = (value) => value === '?' || (Number.isSafeInteger(value) && value >= 0);

function verifyEvidence(row, card, stats, reference) {
  check(exactKeys(row, ['sourceId', 'sourceName', 'literal']) && typeof row.sourceId === 'string' &&
    ID.test(row.sourceId) && typeof row.sourceName === 'string' && row.sourceName !== '' &&
    typeof row.literal === 'string', 'token summoning source');
  const source = reference.resolve(row.sourceId);
  check(source.match === 'primary' && source.canonicalId === row.sourceId &&
    reference.tokenStatus(row.sourceId) === 'nonToken', 'token summoning source owner');
  const matched = LITERAL_STATS.exec(row.literal);
  check(matched && (matched[1] === card.name || matched[1] === `${card.name}s`) &&
    (matched[2] === card.race || matched[2] === `${card.race}-Type`) &&
    matched[3].toUpperCase() === stats.attribute && statValue(matched[4] ?? matched[5]) === stats.level &&
    statValue(matched[6]) === stats.atk && statValue(matched[7]) === stats.def, 'token literal stats');
}

function validateTokenSource(payload, reference) {
  check(exactKeys(payload, ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'catalog',
    'registry', 'reference', 'cards']) && payload.contract === 'P11-TOKEN-CATALOG-SOURCE' &&
    payload.version === 1 && payload.datasetId === TOKEN_CATALOG_SOURCE.datasetId &&
    payload.datasetVersion === TOKEN_CATALOG_SOURCE.version && payload.asOf === reference.descriptor.asOf,
    'token source identity');
  check(exactRecord(payload.catalog, TOKEN_CATALOG_SOURCE.catalog) &&
    exactRecord(payload.registry, TOKEN_CATALOG_SOURCE.registry), 'token source input pins');
  check(exactKeys(payload.reference, ['descriptor', 'manifestSha256', 'indexSha256']) &&
    exactRecord(payload.reference.descriptor, reference.descriptor) &&
    payload.reference.manifestSha256 === reference.resources.manifest.sha256 &&
    payload.reference.indexSha256 === reference.resources.index.sha256, 'token source reference pins');
  check(Array.isArray(payload.cards) && payload.cards.length === reference.counts.tokens, 'token source coverage');

  const cards = new Map();
  let previousId = 0;
  let galleryCount = 0;
  let statsCount = 0;
  let evidenceCount = 0;
  for (const row of payload.cards) {
    check(exactKeys(row, ['card', 'stats', 'evidence']), 'token source row');
    const { card, stats, evidence } = row;
    check(exactKeys(card, ['id', 'name', 'race', 'type', 'frameType', 'desc', 'card_images']) &&
      card.type === 'Token' && card.frameType === 'token' && ['name', 'race', 'desc'].every((key) =>
        typeof card[key] === 'string' && card[key] !== ''), 'token raw card');
    const canonicalId = idOf(card.id);
    check(canonicalId !== null && card.id > previousId, 'token primary order');
    const owner = reference.resolve(canonicalId);
    check(owner.match === 'primary' && owner.canonicalId === canonicalId &&
      reference.tokenStatus(canonicalId) === 'token', 'token primary owner');

    check(Array.isArray(card.card_images) && card.card_images.length > 0, 'token gallery');
    const gallery = new Set();
    for (const image of card.card_images) {
      check(exactKeys(image, GALLERY_KEYS), 'token gallery fields');
      const artworkId = idOf(image.id);
      check(artworkId !== null && !gallery.has(artworkId) && reference.artwork(canonicalId, artworkId) === artworkId &&
        image.image_url === `https://images.ygoprodeck.com/images/cards/${artworkId}.jpg` &&
        image.image_url_small === `https://images.ygoprodeck.com/images/cards_small/${artworkId}.jpg` &&
        image.image_url_cropped === `https://images.ygoprodeck.com/images/cards_cropped/${artworkId}.jpg`, 'token artwork provenance');
      gallery.add(artworkId);
      freeze(image);
    }
    check(gallery.has(canonicalId), 'token primary artwork');
    galleryCount += gallery.size;
    freeze(card.card_images);

    check(Array.isArray(evidence), 'token source evidence');
    if (stats === null) {
      check(evidence.length === 0, 'token absent stats');
    } else {
      check(exactKeys(stats, STAT_KEYS) && ATTRIBUTES.has(stats.attribute) && knownStat(stats.atk) && knownStat(stats.def) &&
        (stats.level === '?' || (Number.isInteger(stats.level) && stats.level >= 0 && stats.level <= 13)) &&
        evidence.length > 0, 'token stats fields');
      const sources = new Set();
      for (const literal of evidence) {
        verifyEvidence(literal, card, stats, reference);
        check(!sources.has(literal.sourceId), 'token duplicate summoning source');
        sources.add(literal.sourceId);
        freeze(literal);
      }
      statsCount++;
      evidenceCount += evidence.length;
      freeze(stats);
    }
    const cardJson = freeze({ ...card, ...stats });
    cards.set(canonicalId, freeze({ cardJson, stats, evidence: freeze(evidence) }));
    previousId = card.id;
  }
  check(galleryCount === 120 && statsCount === 102 && evidenceCount === 133, 'token source record counts');
  return cards;
}

/** Open the exact reviewed Token projection with the installed C02 lifetime. */
export async function openTokenCatalogSource({ reference, bytes } = {}) {
  const captured = currentReference(reference);
  let raw;
  try {
    if (bytes instanceof ArrayBuffer) raw = new Uint8Array(bytes).slice();
    else if (ArrayBuffer.isView(bytes)) raw = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
    else refuse('source-invalid', 'token source bytes');
  } catch {
    refuse('source-invalid', 'token source bytes');
  }
  if (raw.byteLength !== TOKEN_CATALOG_SOURCE.bytes) refuse('source-digest-mismatch');
  let digest;
  try {
    const result = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', raw));
    digest = Array.from(result, (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    refuse('source-invalid', 'token source digest unavailable');
  }
  if (digest !== TOKEN_CATALOG_SOURCE.sha256) refuse('source-digest-mismatch');
  currentReference(reference, captured);

  let payload;
  try {
    payload = parseStrictJson(raw);
  } catch (error) {
    refuse('source-invalid', error.code ?? String(error));
  }
  const cards = validateTokenSource(payload, reference);
  currentReference(reference, captured);
  const provenance = freeze({ datasetId: payload.datasetId, version: payload.datasetVersion, asOf: payload.asOf,
    resource: freeze({ path: TOKEN_CATALOG_SOURCE.path, sha256: digest, bytes: raw.length }),
    catalog: TOKEN_CATALOG_SOURCE.catalog, registry: TOKEN_CATALOG_SOURCE.registry,
    referenceDescriptor: reference.descriptor, referenceResources: reference.resources });

  function lookup({ canonicalId, artworkId } = {}) {
    currentReference(reference, captured);
    const row = typeof canonicalId === 'string' && ID.test(canonicalId) ? cards.get(canonicalId) : null;
    if (!row) refuse('card-identity-unavailable', canonicalId ?? null);
    if (typeof artworkId !== 'string' || !ID.test(artworkId) || reference.artwork(canonicalId, artworkId) !== artworkId) {
      refuse('artwork-identity-unavailable', artworkId ?? null);
    }
    const { cardJson, stats, evidence } = row;
    const artIndex = cardJson.card_images.findIndex((image) => String(image.id) === artworkId);
    if (artIndex < 0) refuse('artwork-identity-unavailable', artworkId);
    if (!stats || stats.level === '?') {
      // A variable Level cannot supply an editable numeric Level base.
      const fields = freeze(stats ? ['level'] : [...STAT_KEYS]);
      refuse('card-fields-missing', freeze({ canonicalId, fields }));
    }
    const selected = cardJson.card_images[artIndex];
    return freeze({ reference, provenance, cardJson, canonicalId, artworkId, artIndex, selected,
      address: selected.image_url_cropped || selected.image_url, tokenStats: stats, tokenStatsEvidence: evidence });
  }

  function lookupRestored({ canonicalId, artworkId, current, literalBase, requestedLocale } = {}) {
    const result = lookup({ canonicalId, artworkId });
    const locales = ['en', 'it', 'fr', 'de', 'pt'];
    if (!current || !locales.includes(requestedLocale) || !locales.includes(current.locale) ||
        !['ok', 'untranslated', 'lookup-error'].includes(current.status) ||
        (current.status === 'ok' && current.locale !== requestedLocale) ||
        (current.status === 'untranslated' && current.locale === requestedLocale)) refuse('current-locale-unavailable');
    if (literalBase?.name !== result.cardJson.name || current.desc !== result.cardJson.desc || current.pendDesc !== '') {
      refuse('current-text-mismatch', canonicalId);
    }
    // The matched strings retain the checked archive's locale and status claim.
    return freeze({ ...result, textLocale: freeze({ cardId: canonicalId, requestedLocale,
      locale: current.locale, status: current.status }), localeProvenance: 'checked-current-text-match' });
  }

  return freeze({ reference, provenance, lookup, lookupRestored,
    isCurrent: () => getReferenceState() === captured && getReferenceState().view === reference });
}
