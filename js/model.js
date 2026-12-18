/**
 * Normalized CardRenderModel & YGOPRODeck v7 Mapper
 * Decouples the Canvas renderer from raw API JSON.
 */

import {
  translateRace,
  translateSubtype,
  getSpellTrapHeader,
  translateAttribute,
} from './i18n.js';
import { buildCorsSafeImageUrls } from './api.js';
import { assignSetCode } from './catalog.js';
import { getEdisonErrataOverride } from './errata.js';
import { withTokenStats } from './tokens.js';

// Egyptian God cards with their own frames, by passcode
const GOD_FRAMES = {
  10000000: 'obelisk', // Obelisk the Tormentor
  10000010: 'ra', // The Winged Dragon of Ra
  10000020: 'slifer', // Slifer the Sky Dragon
};

// YGOPRODeck `linkmarkers` values -> arrow codes used in the Link frame file names
const LINK_MARKER_CODES = {
  'top-left': 'TL',
  top: 'T',
  'top-right': 'TR',
  left: 'L',
  right: 'R',
  'bottom-left': 'BL',
  bottom: 'B',
  'bottom-right': 'BR',
};

/**
 * Determines the frameType from YGOPRODeck `type` and `frameType` fields.
 * Pendulum frames are 'pendulum-<base>', e.g. 'pendulum-effect' or 'pendulum-xyz'.
 */
function resolveFrameType(cardJson) {
  const rawFrame = (cardJson.frameType || '').toLowerCase();
  const rawType = (cardJson.type || '').toLowerCase();

  if (rawFrame === 'spell' || rawType.includes('spell')) return 'spell';
  if (rawFrame === 'trap' || rawType.includes('trap')) return 'trap';
  if (rawFrame === 'skill' || rawType.includes('skill')) return 'skill';
  if (GOD_FRAMES[cardJson.id]) return GOD_FRAMES[cardJson.id];

  if (rawFrame.endsWith('_pendulum') || rawType.includes('pendulum')) {
    let base = 'effect';
    if (rawType.includes('xyz')) base = 'xyz';
    else if (rawType.includes('synchro')) base = 'synchro';
    else if (rawType.includes('fusion')) base = 'fusion';
    else if (rawType.includes('ritual')) base = 'ritual';
    else if (rawType.includes('normal')) base = 'normal';
    return `pendulum-${base}`;
  }

  if (rawFrame === 'link' || rawType.includes('link')) return 'link';
  if (rawFrame === 'xyz' || rawType.includes('xyz')) return 'xyz';
  if (rawFrame === 'synchro' || rawType.includes('synchro')) return 'synchro';
  if (rawFrame === 'fusion' || rawType.includes('fusion')) return 'fusion';
  if (rawFrame === 'ritual' || rawType.includes('ritual')) return 'ritual';
  if (rawFrame === 'token' || rawType.includes('token')) return 'token';
  if (rawFrame === 'normal' || rawType.startsWith('normal')) return 'normal';
  return 'effect';
}

/**
 * Maps YGOPRODeck `linkmarkers` (e.g. ["Top", "Bottom-Left"]) to arrow codes (["T", "BL"]).
 */
function resolveLinkArrows(cardJson) {
  const markers = Array.isArray(cardJson.linkmarkers) ? cardJson.linkmarkers : [];
  const codes = markers
    .map((m) => LINK_MARKER_CODES[String(m).toLowerCase().replace(/\s+/g, '')])
    .filter(Boolean);
  return [...new Set(codes)];
}

/**
 * Splits a Pendulum card's text into { pendDesc, monsterDesc }. Uses the API's
 * pend_desc / monster_desc fields when present, otherwise the "[ Pendulum Effect ]" /
 * "[ Monster Effect ]" (or "Flavor Text") markers inside `desc`.
 */
function splitPendulumText(cardJson, desc) {
  if (cardJson.pend_desc !== undefined || cardJson.monster_desc !== undefined) {
    return {
      pendDesc: cardJson.pend_desc || '',
      monsterDesc: cardJson.monster_desc || '',
    };
  }
  const text = String(desc || '');
  const m = text.match(/^\s*\[\s*Pendulum Effect\s*\]\s*([\s\S]*?)\s*-{3,}\s*\[\s*(?:Monster Effect|Flavor Text)\s*\]\s*([\s\S]*)$/i);
  if (m) return { pendDesc: m[1].trim(), monsterDesc: m[2].trim() };
  return { pendDesc: '', monsterDesc: text };
}

/**
 * Maps Spell/Trap `race` to icon filename key.
 */
function resolveSpellTrapIcon(cardJson) {
  const race = (cardJson.race || '').toLowerCase();
  switch (race) {
    case 'quick-play':
      return 'quick-play';
    case 'continuous':
      return 'continuous';
    case 'equip':
      return 'equip';
    case 'field':
      return 'field';
    case 'ritual':
      return 'ritual';
    case 'counter':
      return 'counter';
    default:
      return null;
  }
}

/**
 * Builds the localized monster type line, e.g. "[Drago / Effetto]" or "[Guerriero / Synchro / Tuner / Effetto]".
 * Printed cards list Normal ("[Dragon / Normal]"), but by default the line leaves it off, since the
 * frame already shows it ("[Dragon]", "[Dragon / Pendulum]"); `showNormal` puts it back.
 */
function buildMonsterTypeLine(cardJson, lang, showNormal) {
  const parts = [];
  if (cardJson.race) {
    parts.push(translateRace(cardJson.race, lang));
  }

  const rawType = (cardJson.type || '').toLowerCase();
  // YGOPRODeck's `typeline` lists the words the card prints. Its `type` leaves Effect out for
  // Extra Deck and ability monsters ("XYZ Monster", "Toon Monster", effect or not), so it only
  // stands in for card data without a `typeline` (Tokens, blank Tokens, custom cards).
  const typeWords = Array.isArray(cardJson.typeline)
    ? cardJson.typeline.map((word) => String(word).toLowerCase())
    : null;
  const hasWord = (word) => (typeWords ? typeWords.includes(word) : rawType.includes(word));
  const subtypeOrder = [
    'Fusion',
    'Ritual',
    'Synchro',
    'Xyz',
    'Pendulum',
    'Link',
    'Toon',
    'Spirit',
    'Union',
    'Gemini',
    'Flip',
    'Tuner',
    'Effect',
    'Normal',
  ];

  for (const sub of subtypeOrder) {
    if (sub === 'Normal' && !showNormal) continue;
    if (hasWord(sub.toLowerCase())) {
      parts.push(translateSubtype(sub, lang));
    }
  }

  // Tokens name neither Normal nor Effect but print as Normal monsters
  if (showNormal && parts.length === 1 && !rawType.includes('normal') && !rawType.includes('effect')) {
    parts.push(translateSubtype('Normal', lang));
  }

  return `[${parts.join(' / ')}]`;
}

/**
 * Formats ATK/DEF values (handles 0, null, and '?' represented as -1 or '?').
 */
function formatStat(val) {
  if (val === null || val === undefined) return null;
  if (val === -1 || val === '?') return '?';
  return String(val);
}

/**
 * Maps a raw YGOPRODeck card object into a normalized CardRenderModel.
 * @param {object} cardJson
 * @param {string} lang
 * @param {number} [artIndex=0]
 * @param {boolean} [useEdisonErrata=true]
 * @param {boolean} [useMagicWording=false] English Spell cards say "Magic" (older card wording)
 * @param {boolean} [showNormal=false] Normal monsters say "Normal" on their type line
 * @returns {object} CardRenderModel
 */
export function mapYgoProToRenderModel(
  cardJson,
  lang,
  artIndex = 0,
  useEdisonErrata = true,
  useMagicWording = false,
  showNormal = false
) {
  // Tokens come from the API without Attribute/Level/ATK/DEF; fill them from token_stats.json
  cardJson = withTokenStats(cardJson);
  // "Magic" wording only changes English text; other languages already use their own word for Magic
  const magicWording = useMagicWording && lang === 'en';
  const frameType = resolveFrameType(cardJson);
  const cardCategory =
    frameType === 'spell' || frameType === 'trap' || frameType === 'skill' ? frameType : 'monster';

  const attribute =
    cardCategory === 'spell'
      ? 'SPELL'
      : cardCategory === 'trap'
        ? 'TRAP'
        : cardCategory === 'skill'
          ? null
          : (cardJson.attribute || 'DARK').toUpperCase();

  const isPendulum = frameType.startsWith('pendulum-');
  const isLink = frameType === 'link';
  const isXyz = frameType === 'xyz' || frameType === 'pendulum-xyz';

  const isNormalMonster =
    cardCategory === 'monster' &&
    (frameType === 'normal' || frameType === 'pendulum-normal') &&
    !(cardJson.type || '').toLowerCase().includes('effect');

  let typeLine;
  if (cardCategory === 'monster') {
    typeLine = buildMonsterTypeLine(cardJson, lang, showNormal);
  } else if (cardCategory === 'skill') {
    // Skill cards: "[Character / Skill]"; the API keeps the character name in `race`
    const character = cardJson.race ? `${cardJson.race} / ` : '';
    typeLine = `[${character}${translateSubtype('Skill', lang)}]`;
  } else {
    typeLine =
      magicWording && cardCategory === 'spell'
        ? '[Magic Card]'
        : `[${getSpellTrapHeader(cardCategory, lang)}]`;
  }

  const spellTrapIcon =
    cardCategory === 'monster' ? null : resolveSpellTrapIcon(cardJson);

  const images = Array.isArray(cardJson.card_images) ? cardJson.card_images : [];
  const safeArtIndex = images.length > 0 ? Math.max(0, Math.min(artIndex, images.length - 1)) : 0;
  const chosenImage = images[safeArtIndex] || {};
  const rawArtUrl = chosenImage.image_url_cropped || chosenImage.image_url || '';
  const { primary: artworkUrl, fallback: artworkFallbackUrl } = buildCorsSafeImageUrls(rawArtUrl);

  const displayId = chosenImage.id || cardJson.id || 0;
  const passcode = String(displayId).padStart(8, '0');
  const errataOverride = useEdisonErrata ? getEdisonErrataOverride(cardJson.id, lang) : null;
  const fullDesc = errataOverride?.desc ?? (cardJson.desc || '');
  // An errata override replaces the whole text, so split that instead of the API's fields
  const pendulumText = isPendulum
    ? splitPendulumText(errataOverride ? {} : cardJson, fullDesc)
    : { pendDesc: '', monsterDesc: fullDesc };
  const desc = pendulumText.monsterDesc;
  const pendDesc = pendulumText.pendDesc;
  const linkArrows = isLink ? resolveLinkArrows(cardJson) : [];

  return {
    id: cardJson.id,
    name: cardJson.name || '',
    cardCategory,
    frameType,
    attribute,
    attributeLabel:
      magicWording && attribute === 'SPELL' ? 'MAGIC' : translateAttribute(attribute, lang),
    // Level, or Rank for Xyz monsters (YGOPRODeck keeps Rank in `level`); Link monsters have none
    level: cardCategory === 'monster' && !isLink ? (cardJson.level ?? null) : null,
    levelStyle: isXyz ? 'rank' : 'level',
    typeLine,
    spellTrapIcon,
    isNormalMonster,
    desc,
    isPendulum,
    pendDesc,
    pendScale: isPendulum ? (cardJson.scale ?? null) : null,
    linkArrows,
    linkRating: isLink ? (cardJson.linkval ?? linkArrows.length) : null,
    atk: cardCategory === 'monster' ? formatStat(cardJson.atk) : null,
    def: cardCategory === 'monster' && !isLink ? formatStat(cardJson.def) : null,
    artworkUrl,
    artworkFallbackUrl,
    artworkCount: Math.max(1, images.length),
    artIndex: safeArtIndex,
    passcode,
    setCode: assignSetCode(cardJson, lang),
  };
}

// ---------------------------------------------------------------------------------------------
// C05 v1 · Card composition (pure: no DOM, no assets). One upright 813 x 1185 logical card. Both
// renderers, the edit dialog, project restore (C03 slot `composition`) and the asset requirement
// list (C04) use these rules, so a choice means the same thing everywhere. server/renderer.py
// mirrors the parts the local server needs (composition_sources, validate_composition_model).
// ---------------------------------------------------------------------------------------------

export const COMPOSITION_VERSION = 1;

// Link markers in C05 order (the order of LINK_ARROW_ORDER in js/assets.js and the Link frame names)
export const LINK_MARKER_ORDER = Object.freeze(['TL', 'T', 'TR', 'L', 'R', 'BL', 'B', 'BR']);
export const FRAME_STYLE_KEYS = Object.freeze(['auto', 'raviel', 'uria', 'hamon', 'zarc', 'rebirth']);
export const BORDER_KEYS = Object.freeze(['normal', 'foil', 'platinum']);
export const MONSTER_ATTRIBUTE_KEYS = Object.freeze(['DARK', 'LIGHT', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE']);
export const EXTRA_ATTRIBUTE_KEYS = Object.freeze(['LAUGH', 'MAGIC', 'BOSS-1', 'BOSS-2', 'BOSS-3', 'BOSS-START']);
// Every attribute a card can show; null (None) shows neither orb nor label
export const ATTRIBUTE_KEYS = Object.freeze([...MONSTER_ATTRIBUTE_KEYS, 'SPELL', 'TRAP', ...EXTRA_ATTRIBUTE_KEYS]);
// The extras are prelettered badges: their picture carries the word, so no separate label prints
export const PRELETTERED_ATTRIBUTE_KEYS = EXTRA_ATTRIBUTE_KEYS;
// Spell/Trap icons; null is a Normal Spell or Trap (no icon)
export const SPELL_TRAP_ICON_KEYS = Object.freeze(['quick-play', 'continuous', 'equip', 'field', 'ritual', 'counter']);
// The icons each category can print. An icon its category cannot take (a Field Trap) stays a
// dormant choice: never drawn, measured or asked for, and back when the type takes it again
export const SPELL_TRAP_ICONS_BY_CATEGORY = Object.freeze({
  spell: Object.freeze(['quick-play', 'continuous', 'equip', 'field', 'ritual']),
  trap: Object.freeze(['continuous', 'counter']),
});
/** Whether a Spell/Trap icon can print on a card category (null, a Normal one, always can) */
export function spellTrapIconFits(icon, cardCategory) {
  return icon === null || icon === undefined || Boolean(SPELL_TRAP_ICONS_BY_CATEGORY[cardCategory]?.includes(icon));
}
export const CARD_CATEGORIES = Object.freeze(['monster', 'spell', 'trap', 'skill', 'token']);
// Semantic frame keys only. Style, size and layered Link resource IDs are resolved later.
const SEMANTIC_FRAMES = Object.freeze({
  monster: ['normal', 'effect', 'ritual', 'fusion', 'synchro', 'xyz', 'link', 'token',
    'dark-synchro', 'legendary', 'legendary-stats', 'obelisk', 'slifer', 'ra',
    'pendulum-normal', 'pendulum-effect', 'pendulum-ritual', 'pendulum-fusion',
    'pendulum-synchro', 'pendulum-xyz'],
  spell: ['spell', 'spell-icon'],
  trap: ['trap', 'trap-icon'],
  skill: ['skill'],
  token: ['token-no-stats'],
});
export const MAX_LEVEL = 13;
export const MAX_SCALE = 13;
export const MAX_MANUAL_LINK_RATING = 8;

// Type properties: a custom type change regenerates them; visual choices never change them
export const COMPOSITION_TYPE_KEYS = Object.freeze(['cardCategory', 'frameType', 'isPendulum', 'isNormalMonster', 'levelStyle']);
// Editable fields, in base and in overrides
export const COMPOSITION_FIELDS = Object.freeze([
  'frameStyle',
  'border',
  'attribute',
  'level',
  'levelSide',
  'pendScaleLeft',
  'pendScaleRight',
  'atk',
  'def',
  'spellTrapIcon',
  'linkArrows',
  'hiddenLinkArrows',
  'linkRating',
]);
// The marker arrays and the rating are one unit: stored, reset and validated together
export const LINK_UNIT_KEYS = Object.freeze(['linkArrows', 'hiddenLinkArrows', 'linkRating']);

/**
 * A composition value that breaks C05: `field` is the model key, `reason` one of 'unknown-key',
 * 'type', 'range', 'not-integer', 'duplicate', 'order', 'overlap', 'rating-zero-lit',
 * 'rating-with-lit', 'unit-incomplete', 'hidden-marker', 'version', 'group'.
 */
export class CompositionError extends Error {
  constructor(field, reason, message) {
    super(message || `Invalid composition value for ${field}: ${reason}`);
    this.name = 'CompositionError';
    this.field = field;
    this.reason = reason;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const cloneValue = (v) => (Array.isArray(v) ? [...v] : v);

// Marker codes in C05 order, unknown codes and repeats left out
function canonicalMarkers(codes) {
  const set = new Set(Array.isArray(codes) ? codes : []);
  return LINK_MARKER_ORDER.filter((c) => set.has(c));
}

// An integer in [min, max], or null for anything else (old generated values are normalized with it)
function integerOrNull(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

const statOrNull = (v) => (v === null || v === undefined ? null : String(v));

/**
 * The generated composition of a card before any edit (C05 `base`), from the model the mapper
 * made for it (mapYgoProToRenderModel, a custom card type's defaults or a blank Token): its type
 * properties and every editable field, nulls included, so an offline Reset needs nothing else.
 */
export function compositionBase(model) {
  const frameType = String(model?.frameType || 'effect');
  const frameCategory = Object.keys(SEMANTIC_FRAMES).find((key) => SEMANTIC_FRAMES[key].includes(frameType));
  const cardCategory = frameCategory ?? (CARD_CATEGORIES.includes(model?.cardCategory) ? model.cardCategory : 'monster');
  const isMonster = cardCategory === 'monster';
  const isLink = frameType === 'link';
  const isPendulum = Boolean(model?.isPendulum ?? frameType.startsWith('pendulum-'));
  const attribute = String(model?.attribute ?? '').toUpperCase();
  const lit = isLink ? canonicalMarkers(model.linkArrows) : [];
  let linkRating = null;
  if (isLink) {
    const mapped = integerOrNull(model.linkRating, 1, MAX_MANUAL_LINK_RATING);
    linkRating = lit.length === 0 ? 0 : (mapped ?? lit.length);
  }
  const scale = (side) => (isPendulum ? integerOrNull(model[side] ?? model.pendScale, 0, MAX_SCALE) : null);
  return {
    cardCategory,
    frameType,
    isPendulum,
    isNormalMonster: Boolean(model?.isNormalMonster ?? (frameType === 'normal' || frameType === 'pendulum-normal')),
    levelStyle: frameType === 'xyz' || frameType === 'pendulum-xyz' ? 'rank' : 'level',
    frameStyle: 'auto',
    border: 'normal',
    attribute: ATTRIBUTE_KEYS.includes(attribute) ? attribute : null,
    level: isMonster && !isLink ? integerOrNull(model.level, 0, MAX_LEVEL) : null,
    levelSide: model?.levelSide === 'left' ? 'left' : 'right',
    pendScaleLeft: scale('pendScaleLeft'),
    pendScaleRight: scale('pendScaleRight'),
    atk: isMonster ? statOrNull(model.atk) : null,
    def: isMonster && !isLink ? statOrNull(model.def) : null,
    spellTrapIcon:
      SPELL_TRAP_ICON_KEYS.includes(model?.spellTrapIcon) && spellTrapIconFits(model.spellTrapIcon, cardCategory)
        ? model.spellTrapIcon
        : null,
    linkArrows: lit,
    hiddenLinkArrows: [],
    linkRating,
  };
}

/**
 * Whether an editable field is active for a card type (C05 base): shown and checked in the dialog,
 * applied to the rendered model, measured and asked for. An inactive field keeps its override as a
 * dormant choice that comes back when the type shows the field again.
 */
export function compositionFieldApplies(key, base) {
  const monster = base.cardCategory === 'monster';
  const link = base.frameType === 'link';
  switch (key) {
    case 'frameStyle':
    case 'attribute':
      return monster;
    case 'border':
      return true;
    case 'level':
      return monster && !link;
    case 'levelSide':
      return base.frameType === 'dark-synchro';
    case 'pendScaleLeft':
    case 'pendScaleRight':
      return Boolean(base.isPendulum);
    case 'atk':
      return monster && base.atk !== null && base.atk !== undefined;
    case 'def':
      return monster && !link && base.def !== null && base.def !== undefined;
    case 'spellTrapIcon':
      return base.cardCategory === 'spell' || base.cardCategory === 'trap';
    case 'linkArrows':
    case 'hiddenLinkArrows':
    case 'linkRating':
      return link;
    default:
      return false;
  }
}

export function activeCompositionFields(base) {
  return COMPOSITION_FIELDS.filter((key) => compositionFieldApplies(key, base));
}

/**
 * Whether an override reaches the rendered model: it exists, its field is active for the type
 * (base) and its value can print there. A Spell/Trap icon the category cannot take (Field on a
 * Trap) stays dormant and the base icon prints instead.
 */
export function compositionOverrideApplies(key, base, overrides = {}) {
  if (!hasOwn(overrides, key) || !compositionFieldApplies(key, base)) return false;
  return key !== 'spellTrapIcon' || spellTrapIconFits(overrides[key], base.cardCategory);
}

const fail = (field, reason) => ({ field, reason });

function integerFieldError(key, value, max) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(key, 'type');
  if (!Number.isInteger(value)) return fail(key, 'not-integer');
  return value < 0 || value > max ? fail(key, 'range') : null;
}

function markerArrayError(key, value) {
  if (!Array.isArray(value)) return fail(key, 'type');
  if (value.some((c) => !LINK_MARKER_ORDER.includes(c))) return fail(key, 'type');
  if (new Set(value).size !== value.length) return fail(key, 'duplicate');
  const ordered = canonicalMarkers(value);
  return ordered.every((c, i) => c === value[i]) ? null : fail(key, 'order');
}

/**
 * Checks one editable field against its own domain only (whatever the card type): null when it is
 * valid, else { field, reason }. The Link unit's arrays and rating are checked together by
 * validateLinkUnit.
 */
export function validateCompositionValue(key, value) {
  switch (key) {
    case 'frameStyle':
      return FRAME_STYLE_KEYS.includes(value) ? null : fail(key, 'range');
    case 'border':
      return BORDER_KEYS.includes(value) ? null : fail(key, 'range');
    case 'attribute':
      return value === null || ATTRIBUTE_KEYS.includes(value) ? null : fail(key, 'range');
    case 'level':
      return integerFieldError(key, value, MAX_LEVEL);
    case 'pendScaleLeft':
    case 'pendScaleRight':
      return integerFieldError(key, value, MAX_SCALE);
    case 'levelSide':
      return value === 'left' || value === 'right' ? null : fail(key, 'range');
    case 'atk':
    case 'def':
      return value === null || typeof value === 'string' ? null : fail(key, 'type');
    case 'spellTrapIcon':
      return value === null || SPELL_TRAP_ICON_KEYS.includes(value) ? null : fail(key, 'range');
    case 'linkArrows':
    case 'hiddenLinkArrows':
      return markerArrayError(key, value);
    case 'linkRating':
      return integerFieldError(key, value, MAX_MANUAL_LINK_RATING);
    default:
      return fail(key, 'unknown-key');
  }
}

/**
 * Checks a Link marker unit { linkArrows, hiddenLinkArrows, linkRating }: two disjoint arrays of
 * known codes in C05 order without repeats; with no lit marker the rating is exactly 0 (LINK-0, no
 * manual zero), with one or more it is an integer 1..8 (a manual rating may differ from the count).
 * @returns {{ field: string, reason: string }[]}
 */
export function validateLinkUnit(unit) {
  const errors = [];
  for (const key of ['linkArrows', 'hiddenLinkArrows']) {
    const err = markerArrayError(key, unit?.[key]);
    if (err) errors.push(err);
  }
  if (errors.length) return errors;
  if (unit.linkArrows.some((c) => unit.hiddenLinkArrows.includes(c))) return [fail('hiddenLinkArrows', 'overlap')];
  const rating = unit.linkRating;
  if (typeof rating !== 'number' || !Number.isInteger(rating)) return [fail('linkRating', 'not-integer')];
  if (unit.linkArrows.length === 0) return rating === 0 ? [] : [fail('linkRating', 'rating-zero-lit')];
  if (rating === 0) return [fail('linkRating', 'rating-with-lit')];
  return rating < 1 || rating > MAX_MANUAL_LINK_RATING ? [fail('linkRating', 'range')] : [];
}

/**
 * Checks a sparse override map: known keys only, each value in its own domain, and the Link unit
 * all or nothing and consistent. Dormant keys are checked the same way as active ones.
 * @returns {{ field: string, reason: string }[]} empty when valid
 */
export function validateCompositionOverrides(overrides) {
  if (!isPlainObject(overrides)) return [fail('overrides', 'type')];
  const errors = [];
  for (const [key, value] of Object.entries(overrides)) {
    if (!COMPOSITION_FIELDS.includes(key)) {
      errors.push(fail(key, 'unknown-key'));
      continue;
    }
    if (LINK_UNIT_KEYS.includes(key)) continue;
    const err = validateCompositionValue(key, value);
    if (err) errors.push(err);
  }
  const unitKeys = LINK_UNIT_KEYS.filter((k) => hasOwn(overrides, k));
  if (unitKeys.length > 0 && unitKeys.length < LINK_UNIT_KEYS.length) {
    errors.push(fail(LINK_UNIT_KEYS.find((k) => !hasOwn(overrides, k)), 'unit-incomplete'));
  } else if (unitKeys.length > 0) {
    errors.push(...validateLinkUnit(overrides));
  }
  return errors;
}

/**
 * Checks a generated base: its type properties, every editable field in its domain, no other key,
 * and a Link unit that matches the frame (non-Link cards hold [], [] and null).
 */
export function validateCompositionBase(base) {
  if (!isPlainObject(base)) return [fail('base', 'type')];
  const errors = [];
  for (const key of Object.keys(base)) {
    if (!COMPOSITION_TYPE_KEYS.includes(key) && !COMPOSITION_FIELDS.includes(key)) errors.push(fail(key, 'unknown-key'));
  }
  errors.push(...compositionTypeErrors(base));
  for (const key of COMPOSITION_FIELDS) {
    if (!hasOwn(base, key)) {
      errors.push(fail(key, 'unit-incomplete'));
      continue;
    }
    const err = validateCompositionValue(key, base[key]);
    if (err) errors.push(err);
  }
  if (errors.length) return errors;
  if (base.frameType === 'link') return validateLinkUnit(base);
  return [
    ...(base.linkArrows.length ? [fail('linkArrows', 'range')] : []),
    ...(base.hiddenLinkArrows.length ? [fail('hiddenLinkArrows', 'range')] : []),
    ...(base.linkRating !== null ? [fail('linkRating', 'range')] : []),
  ];
}

/** Semantic type properties must agree with the registered stock frame. */
function compositionTypeErrors(model, allowOmitted = false) {
  const errors = [];
  const present = (field) => !allowOmitted || model[field] !== undefined && model[field] !== null;
  const frame = model.frameType;
  const category = Object.keys(SEMANTIC_FRAMES).find((key) => SEMANTIC_FRAMES[key].includes(frame));
  if (present('frameType') && !category) errors.push(fail('frameType', typeof frame === 'string' ? 'range' : 'type'));
  if (present('cardCategory') && (!CARD_CATEGORIES.includes(model.cardCategory) || category && model.cardCategory !== category)) {
    errors.push(fail('cardCategory', 'range'));
  }
  for (const key of ['isPendulum', 'isNormalMonster']) {
    if (present(key) && typeof model[key] !== 'boolean') errors.push(fail(key, 'type'));
  }
  if (category && present('isPendulum') && model.isPendulum !== frame.startsWith('pendulum-')) {
    errors.push(fail('isPendulum', 'range'));
  }
  if (category && model.isNormalMonster === true && frame !== 'normal' && frame !== 'pendulum-normal') {
    errors.push(fail('isNormalMonster', 'range'));
  }
  if (present('levelStyle')) {
    const expected = frame === 'xyz' || frame === 'pendulum-xyz' ? 'rank' : 'level';
    if (!['level', 'rank'].includes(model.levelStyle) || category && model.levelStyle !== expected) {
      errors.push(fail('levelStyle', 'range'));
    }
  }
  return errors;
}

/**
 * Validate a serialized active model before any draw plan or source is selected. Legacy models
 * may omit newer fields. The persisted C05 base and override validators are stricter than this
 * boundary, which also accepts old numeric stats and lowercase attribute names.
 */
export function validateCompositionModel(model) {
  if (!isPlainObject(model)) throw new CompositionError('model', 'type');
  const errors = compositionTypeErrors(model, true);
  for (const key of ['frameStyle', 'border', 'levelSide', 'level', 'pendScaleLeft', 'pendScaleRight']) {
    if (model[key] == null) continue;
    const err = validateCompositionValue(key, model[key]);
    if (err) errors.push(err);
  }
  if (model.pendScale != null) {
    const err = integerFieldError('pendScale', model.pendScale, MAX_SCALE);
    if (err) errors.push(err);
  }
  if (model.pendulumSize != null && (typeof model.pendulumSize !== 'string' || !Object.hasOwn(PENDULUM_SIZE_OFFSETS, model.pendulumSize))) {
    errors.push(fail('pendulumSize', 'range'));
  }
  if (model.attribute != null && model.attribute !== '') {
    const err = typeof model.attribute === 'string'
      ? validateCompositionValue('attribute', model.attribute.toUpperCase()) : fail('attribute', 'type');
    if (err) errors.push(err);
  }
  if (model.spellTrapIcon != null && model.spellTrapIcon !== '') {
    const err = validateCompositionValue('spellTrapIcon', model.spellTrapIcon);
    if (err) errors.push(err);
  }
  for (const key of ['atk', 'def']) {
    const value = model[key];
    if (value != null && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
      errors.push(fail(key, 'type'));
    }
  }
  if (model.frameType === 'link') {
    const lit = model.linkArrows ?? [];
    const hidden = model.hiddenLinkArrows ?? [];
    // Older baked Link models omitted the rating and hidden array. A supplied rating must be valid.
    const rating = model.linkRating == null && Array.isArray(lit) && lit.length && Array.isArray(hidden) && !hidden.length
      ? lit.length : model.linkRating;
    errors.push(...validateLinkUnit({ linkArrows: lit, hiddenLinkArrows: hidden, linkRating: rating }));
  } else {
    for (const key of ['linkArrows', 'hiddenLinkArrows']) {
      const markers = model[key] ?? [];
      const err = markerArrayError(key, markers);
      if (err) errors.push(err);
      else if (markers.length) errors.push(fail(key, 'range'));
    }
    if (model.linkRating != null) errors.push(fail('linkRating', 'range'));
  }
  if (errors.length) throw new CompositionError(errors[0].field, errors[0].reason);
}

/**
 * Checks one C05 row { editGroupId, base, overrides } of a project's composition slot.
 * @returns {{ field: string, reason: string }[]}
 */
export function validateCompositionRow(row) {
  if (!isPlainObject(row)) return [fail('row', 'type')];
  const extra = Object.keys(row).filter((k) => !['editGroupId', 'base', 'overrides'].includes(k));
  const errors = extra.map((k) => fail(k, 'unknown-key'));
  if (typeof row.editGroupId !== 'string' || row.editGroupId === '') errors.push(fail('editGroupId', 'type'));
  errors.push(...validateCompositionBase(row.base), ...validateCompositionOverrides(row.overrides));
  return errors;
}

/**
 * Checks a whole C05 record `{ v: 1, data: { byEdit: [...] } }`: version 1, valid rows and, when the
 * deck's edit group IDs are given, exactly one row per group (no missing, extra or repeated ID).
 * Nothing is repaired: a caller rejects the whole candidate on any error.
 * @returns {{ field: string, reason: string, editGroupId?: string }[]}
 */
export function validateCompositionRecord(record, editGroupIds = null) {
  if (!isPlainObject(record) || record.v !== COMPOSITION_VERSION) return [fail('v', 'version')];
  const extra = Object.keys(record).filter((k) => k !== 'v' && k !== 'data');
  if (extra.length) return extra.map((k) => fail(k, 'unknown-key'));
  const data = record.data;
  if (!isPlainObject(data) || !Array.isArray(data.byEdit)) return [fail('data', 'type')];
  if (Object.keys(data).some((k) => k !== 'byEdit')) return [fail('data', 'unknown-key')];
  const errors = [];
  const seen = new Set();
  for (const row of data.byEdit) {
    const id = isPlainObject(row) ? row.editGroupId : undefined;
    for (const err of validateCompositionRow(row)) errors.push({ ...err, editGroupId: id });
    if (typeof id !== 'string') continue;
    if (seen.has(id)) errors.push({ field: 'editGroupId', reason: 'duplicate', editGroupId: id });
    seen.add(id);
  }
  if (editGroupIds) {
    const wanted = new Set(editGroupIds);
    for (const id of seen) if (!wanted.has(id)) errors.push({ field: 'editGroupId', reason: 'group', editGroupId: id });
    for (const id of wanted) if (!seen.has(id)) errors.push({ field: 'editGroupId', reason: 'group', editGroupId: id });
  }
  return errors;
}

/**
 * Every editable field's value with the overrides laid over the base, dormant ones included: what
 * the dialog shows for a field once the type shows it.
 */
export function effectiveComposition(base, overrides = {}) {
  const values = {};
  for (const key of COMPOSITION_FIELDS) {
    values[key] = cloneValue(hasOwn(overrides, key) ? overrides[key] : base[key]);
  }
  return values;
}

/**
 * The Attribute label a model prints beside its orb: the localized word, MAGIC for an English
 * Spell in Magic wording, and nothing for None or a prelettered badge.
 */
export function attributeLabelFor(attribute, lang, magicWording = false) {
  if (!attribute || PRELETTERED_ATTRIBUTE_KEYS.includes(attribute)) return '';
  return magicWording && attribute === 'SPELL' ? 'MAGIC' : translateAttribute(attribute, lang);
}

/**
 * The active render projection: sets each editable field of `model` from the overrides where the
 * field is active for the card's type (base), else from the base, so a dormant choice never
 * reaches the picture, the fit or the asset requests. Type properties come from the base. The
 * Attribute label follows an explicit Attribute; otherwise the label the mapper wrote stays (Magic
 * wording, a Token's), except that None and a prelettered badge print none. Mutates and returns
 * model.
 * @param {{ lang?: string, magicWording?: boolean }} [opts] magicWording: English "Magic" wording
 */
export function applyComposition(model, base, overrides = {}, { lang = 'en', magicWording = false } = {}) {
  for (const key of COMPOSITION_TYPE_KEYS) model[key] = base[key];
  for (const key of COMPOSITION_FIELDS) {
    const explicit = compositionOverrideApplies(key, base, overrides);
    model[key] = cloneValue(explicit ? overrides[key] : base[key]);
  }
  const explicitAttribute = compositionFieldApplies('attribute', base) && hasOwn(overrides, 'attribute');
  if (!model.attribute || PRELETTERED_ATTRIBUTE_KEYS.includes(model.attribute)) model.attributeLabel = '';
  else if (explicitAttribute || typeof model.attributeLabel !== 'string' || !model.attributeLabel) {
    model.attributeLabel = attributeLabelFor(model.attribute, lang, magicWording && lang === 'en');
  }
  return model;
}

// ---------------------------------------------------------------------------------------------
// Link marker unit transitions. Each takes the current unit and returns a new one; no stale array
// can relight a marker. Any marker change sets the rating to the lit count.
// ---------------------------------------------------------------------------------------------

function markerUnit(unit) {
  return {
    linkArrows: canonicalMarkers(unit?.linkArrows),
    hiddenLinkArrows: canonicalMarkers(unit?.hiddenLinkArrows),
    linkRating: unit?.linkRating ?? null,
  };
}

function checkMarkerCode(code) {
  if (!LINK_MARKER_ORDER.includes(code)) throw new CompositionError('linkArrows', 'type', `Unknown Link marker: ${code}`);
}

/** 'on' (lit), 'off' (visible, not lit) or 'hidden' (no marker drawn, counted off) */
export function linkMarkerState(unit, code) {
  if ((unit?.hiddenLinkArrows || []).includes(code)) return 'hidden';
  return (unit?.linkArrows || []).includes(code) ? 'on' : 'off';
}

/** Turns a visible marker on or off. A hidden marker cannot be toggled (Unhide it first). */
export function toggleLinkMarker(unit, code) {
  checkMarkerCode(code);
  const u = markerUnit(unit);
  if (u.hiddenLinkArrows.includes(code)) throw new CompositionError('linkArrows', 'hidden-marker');
  const lit = new Set(u.linkArrows);
  if (lit.has(code)) lit.delete(code);
  else lit.add(code);
  const linkArrows = canonicalMarkers([...lit]);
  return { linkArrows, hiddenLinkArrows: u.hiddenLinkArrows, linkRating: linkArrows.length };
}

/** Hides a marker from either visible state: it leaves the lit set and prints nothing. */
export function hideLinkMarker(unit, code) {
  checkMarkerCode(code);
  const u = markerUnit(unit);
  const linkArrows = u.linkArrows.filter((c) => c !== code);
  const hiddenLinkArrows = canonicalMarkers([...u.hiddenLinkArrows, code]);
  return { linkArrows, hiddenLinkArrows, linkRating: linkArrows.length };
}

/** Shows a hidden marker again, visible and off. */
export function unhideLinkMarker(unit, code) {
  checkMarkerCode(code);
  const u = markerUnit(unit);
  const hiddenLinkArrows = u.hiddenLinkArrows.filter((c) => c !== code);
  return { linkArrows: u.linkArrows, hiddenLinkArrows, linkRating: u.linkArrows.length };
}

/** A manual Link Rating 1..8, only while at least one marker is lit (zero lit prints LINK-0). */
export function setManualLinkRating(unit, rating) {
  const u = markerUnit(unit);
  if (u.linkArrows.length === 0) throw new CompositionError('linkRating', 'rating-zero-lit');
  if (!Number.isInteger(rating)) throw new CompositionError('linkRating', 'not-integer');
  if (rating < 1 || rating > MAX_MANUAL_LINK_RATING) throw new CompositionError('linkRating', 'range');
  return { ...u, linkRating: rating };
}

/** Whether a unit's rating differs from its lit count (a manual rating) */
export function linkRatingIsManual(unit) {
  return (unit?.linkRating ?? null) !== (unit?.linkArrows || []).length;
}

// ---------------------------------------------------------------------------------------------
// C05 geometry. Rectangles are [x, y, width, height] in card pixels, right and bottom excluded;
// fractions are kept until rasterization (roundEdge). Preview scaling and PDF imposition come
// after composition and are never stored.
// ---------------------------------------------------------------------------------------------

export const C05_CARD = Object.freeze({ width: 813, height: 1185 });
export const ART_RECT = Object.freeze([92, 214, 629, 622]);
export const OVERFRAME_RECT = Object.freeze([0, 0, 813, 1185]);
export const ATTRIBUTE_RECT = Object.freeze([680, 53, 77, 77]);
export const ATTRIBUTE_LABEL = Object.freeze({ centerX: 718.5, centerY: 67, maxWidth: 80 });
export const LINK_RATING_RECT = Object.freeze([710, 1074, 46, 42]);
export const LINK_MARKER_RECTS = Object.freeze({
  TL: Object.freeze([55, 175, 100, 100]),
  T: Object.freeze([323, 165, 170, 80]),
  TR: Object.freeze([655, 175, 100, 100]),
  L: Object.freeze([45, 442, 70, 170]),
  R: Object.freeze([700, 442, 70, 170]),
  BL: Object.freeze([55, 775, 100, 100]),
  B: Object.freeze([323, 810, 170, 80]),
  BR: Object.freeze([655, 775, 100, 100]),
});
// Pendulum box sizes (C08 pendulumSize): the window grows and the panel's top edge moves down by d
export const PENDULUM_SIZE_OFFSETS = Object.freeze({ large: 0, medium: 24, small: 48 });

/** floor(value + 0.5): how C05 rounds an edge when integer coordinates are needed */
export function roundEdge(value) {
  return Math.floor(value + 0.5);
}

/** The Level/Rank star rectangles a model prints: none for null or 0, at most 13. */
export function starRects(model) {
  if (model.cardCategory !== 'monster' || model.frameType === 'link') return [];
  const n = integerOrNull(model.level, 0, MAX_LEVEL);
  if (!n) return [];
  const fromLeft = model.levelStyle === 'rank' || model.levelSide === 'left';
  return Array.from({ length: n }, (_, i) => [fromLeft ? 83 + 51 * i : 684 - 51 * i, 148, 46, 46]);
}

/**
 * The Pendulum art window and Pendulum Effect box for a C08 pendulumSize (large when absent,
 * including legacy cards): large/medium/small give art heights 533/557/581 and boxes 120/96/72.
 */
export function pendulumGeometry(size = 'large') {
  const d = PENDULUM_SIZE_OFFSETS[size] ?? 0;
  return { art: [48, 210, 717, 533 + d], pendDesc: [130, 752 + d, 553, 120 - d], scaleBaselineY: 862 };
}

/** The art destination of a model in normal mode (C07 overframe uses OVERFRAME_RECT on every type) */
export function artRect(model) {
  return model.isPendulum ? pendulumGeometry(model.pendulumSize).art : [...ART_RECT];
}

/** Whether a Monster or Skill model prints a type line (one with only spaces prints nothing) */
function printsTypeLineFor(model) {
  const typed = model.cardCategory === 'monster' || model.cardCategory === 'skill';
  return typed && String(model.typeLine ?? '').trim() !== '';
}

/** The main effect box ([x, y, w, h]) a model measures, approves and draws against */
export function descRect(model) {
  let rect;
  if (model.cardCategory === 'monster') rect = model.isPendulum ? [62, 899, 689, 160] : [62, 893, 689, 166];
  else rect = [62, 893, 689, 218];
  if (printsTypeLineFor(model)) rect = [rect[0], rect[1] + 33, rect[2], rect[3] - 33];
  return rect;
}

// ---------------------------------------------------------------------------------------------
// Draw plan and required sources (C04 asset IDs). One plan for both renderers: a hidden marker,
// zero stars, a None attribute or the normal border asks for nothing, and nothing is substituted.
// ---------------------------------------------------------------------------------------------

const PENDULUM_LAYOUT = 'pendulum';

/**
 * How a model's Link frame is drawn: 'baked' (the stock frame for its lit set, with a donor frame
 * for a manual rating, only where that is equivalent) or 'layered' (a marker-free base, one sprite
 * per visible marker and the independent rating digit) for hidden markers, zero lit or a frame
 * style; null for other frames.
 */
export function linkDrawMode(model) {
  if (model.frameType !== 'link') return null;
  const lit = canonicalMarkers(model.linkArrows);
  const hidden = canonicalMarkers(model.hiddenLinkArrows);
  const style = model.frameStyle ?? 'auto';
  return lit.length > 0 && hidden.length === 0 && style === 'auto' ? 'baked' : 'layered';
}

/** The marker codes of a lit set's donor frame for a manual rating, or null when none is needed */
export function linkRatingDonorCodes(model) {
  if (linkDrawMode(model) !== 'baked') return null;
  const count = canonicalMarkers(model.linkArrows).length;
  const rating = integerOrNull(model.linkRating, 1, MAX_MANUAL_LINK_RATING);
  if (rating === null || rating === count) return null;
  return LINK_MARKER_ORDER.slice(0, rating);
}

/**
 * The frame surface source of a model: the stock frame, a Link lit set or marker-free base, or a
 * frame style's surface for the model's layout. Pendulum sizes other than large use their own
 * surface (the panel edge moves).
 */
export function frameSourceId(model) {
  const style = model.cardCategory === 'monster' ? (model.frameStyle ?? 'auto') : 'auto';
  const link = linkDrawMode(model);
  if (style !== 'auto') {
    const layout = link ? 'link' : model.isPendulum ? PENDULUM_LAYOUT : 'monster';
    const size = model.isPendulum && model.pendulumSize && model.pendulumSize !== 'large' ? `/${model.pendulumSize}` : '';
    return `frame:style/${style}/${layout}${size}`;
  }
  if (link === 'baked') return `frame:link/${canonicalMarkers(model.linkArrows).join('-')}`;
  if (link === 'layered') return 'frame:link/base';
  if (model.isPendulum && model.pendulumSize && model.pendulumSize !== 'large') {
    return `frame:${model.frameType}/${model.pendulumSize}`;
  }
  return `frame:${model.frameType ?? 'effect'}`;
}

/** The star icon source of a monster with stars, else null */
function starSourceId(model) {
  if (starRects(model).length === 0) return null;
  if (model.frameType === 'dark-synchro') return 'icon:dark-synchro';
  return model.levelStyle === 'rank' ? 'icon:rank' : 'icon:level';
}

/**
 * The ordered draw plan of a model (C05 draw order): which source each pass draws and where.
 * Passes: frame (opacity applies here only), border, Link markers and digit, attribute and label,
 * stars or header icon, then the text passes (no source). Art and C07 layers come before them.
 * @returns {{ frame: string, donor: { assetId: string, rect: number[] } | null,
 *   markers: { code: string, state: 'on' | 'off', assetId: string, rect: number[] }[],
 *   digit: { assetId: string, rect: number[] } | null, border: string | null,
 *   attribute: { assetId: string, rect: number[], label: string } | null,
 *   stars: { assetId: string, rects: number[][] } | null, spellTrapIcon: string | null,
 *   logo: string | null }}
 */
export function compositionDrawPlan(model, watermark = null) {
  validateCompositionModel(model);
  const link = linkDrawMode(model);
  const donorCodes = linkRatingDonorCodes(model);
  const lit = canonicalMarkers(model.linkArrows);
  const hidden = canonicalMarkers(model.hiddenLinkArrows);
  const markers =
    link === 'layered'
      ? LINK_MARKER_ORDER.filter((c) => !hidden.includes(c)).map((code) => {
          const state = lit.includes(code) ? 'on' : 'off';
          return { code, state, assetId: `marker:link/${code}/${state}`, rect: [...LINK_MARKER_RECTS[code]] };
        })
      : [];
  const rating = link === 'layered' ? (lit.length === 0 ? 0 : integerOrNull(model.linkRating, 1, 8) ?? lit.length) : null;
  const attribute = String(model.attribute ?? '').toUpperCase();
  const starId = starSourceId(model);
  const icon = SPELL_TRAP_ICON_KEYS.includes(model.spellTrapIcon) ? model.spellTrapIcon : null;
  return {
    frame: frameSourceId(model),
    donor: donorCodes ? { assetId: `frame:link/${donorCodes.join('-')}`, rect: [...LINK_RATING_RECT] } : null,
    markers,
    digit: rating === null ? null : { assetId: `icon:link-rating/${rating}`, rect: [...LINK_RATING_RECT] },
    border: model.border && model.border !== 'normal' ? `border:${model.border}` : null,
    attribute: ATTRIBUTE_KEYS.includes(attribute)
      ? {
          assetId: `attribute:${attribute}`,
          rect: [...ATTRIBUTE_RECT],
          label: PRELETTERED_ATTRIBUTE_KEYS.includes(attribute) ? '' : model.attributeLabel || attribute,
        }
      : null,
    stars: starId ? { assetId: starId, rects: starRects(model) } : null,
    spellTrapIcon: icon && spellTrapIconFits(icon, model.cardCategory) ? `icon:${icon}` : null,
    logo: watermark?.effectLogo ? 'logo:effect' : null,
  };
}

/**
 * The C04 sources a front needs with the part each one is, in requirement order, each once:
 * roles frame, donor, marker, digit, border, attribute, stars, icon (Spell/Trap) and logo. The
 * tile warning and the PDF disclosure name the part from the role.
 * @returns {{ assetId: string, role: string }[]}
 */
export function compositionSourceEntries(model, watermark = null) {
  const plan = compositionDrawPlan(model, watermark);
  const entries = [
    [plan.frame, 'frame'],
    [plan.donor?.assetId, 'donor'],
    ...plan.markers.map((m) => [m.assetId, 'marker']),
    [plan.digit?.assetId, 'digit'],
    [plan.border, 'border'],
    [plan.attribute?.assetId, 'attribute'],
    [plan.stars?.assetId, 'stars'],
    [plan.spellTrapIcon, 'icon'],
    [plan.logo, 'logo'],
  ];
  const seen = new Set();
  const out = [];
  for (const [assetId, role] of entries) {
    if (!assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    out.push({ assetId, role });
  }
  return out;
}

/**
 * The C04 source IDs a front needs, in requirement order (frame, donor, markers, digit, border,
 * attribute, stars, Spell/Trap icon, logo), each once. Mirrors composition_sources in
 * server/renderer.py.
 */
export function compositionSources(model, watermark = null) {
  return compositionSourceEntries(model, watermark).map((e) => e.assetId);
}

