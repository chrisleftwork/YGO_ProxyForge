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
import { assignSetCodeWithReceipt, formatSetCode } from './catalog.js';
import { FRAME_REGIONS, STYLED_BACKGROUND_FRAME_IDS, framePlanningOpacity, isBackgroundFrame, isFrameRegionOpacity, isOpacity } from './art_placement.js';
import { baseTextOf, effectiveTextOf, literalTextOf } from './history_controls.js';
import {
  OrdinaryTextUnavailable, ordinaryFacePolicy, parseEffectText, planOrdinaryRoles, resolveEdition,
  ordinarySmallCapsAccentPaint, smallCapsAccentCapital, SMALL_CAPS_ACCENT_STYLE, NAME_STYLE_FIELDS,
} from './typography.js';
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

// Use the checked owner's Pendulum shape, independent of any provider frame or stats.
export function currentCatalogText(card, isPendulum) {
  const usable = (value) => typeof value === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(value);
  if (!usable(card?.name) || !card.name.trim() || /[\r\n]/.test(card.name)) return null;
  if (!isPendulum) return usable(card.desc) ? Object.freeze({ name: card.name, desc: card.desc, pendDesc: '' }) : null;
  if (card.monster_desc !== undefined || card.pend_desc !== undefined) {
    return usable(card.monster_desc) && usable(card.pend_desc)
      ? Object.freeze({ name: card.name, desc: card.monster_desc, pendDesc: card.pend_desc }) : null;
  }
  if (!usable(card.desc)) return null;
  const { monsterDesc, pendDesc } = splitPendulumText(card, card.desc);
  return monsterDesc !== card.desc
    ? Object.freeze({ name: card.name, desc: monsterDesc, pendDesc }) : null;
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

/** Localize the generated type text without mapping artwork or assigning a set number. */
export function generatedTypeLine(cardJson, lang, useMagicWording, showNormal, frameType = resolveFrameType(cardJson)) {
  if (frameType === 'skill') {
    const character = cardJson.race ? `${cardJson.race} / ` : '';
    return `[${character}${translateSubtype('Skill', lang)}]`;
  }
  if (frameType === 'spell' || frameType === 'trap') {
    return useMagicWording && lang === 'en' && frameType === 'spell'
      ? '[Magic Card]'
      : `[${getSpellTrapHeader(frameType, lang)}]`;
  }
  return buildMonsterTypeLine(cardJson, lang, showNormal);
}

/**
 * Formats ATK/DEF values (handles 0, null, and '?' represented as -1 or '?').
 */
function formatStat(val) {
  if (val === null || val === undefined) return null;
  if (val === -1 || val === '?') return '?';
  return String(val);
}

// Same-call catalog evidence is bound to the actual generated model, including
// direct mapper callers that require an enumerable plain record for editing.
const setCodeReceipts = new WeakMap();

/** The frozen catalog receipt (or null) from this particular mapping.
 * Copies and records not returned by this mapper have no entry (undefined).
 */
export function setCodeReceiptOf(model) {
  return setCodeReceipts.get(model);
}

// A selected artwork is a fact of the generated source model, separate from
// its formatted passcode, edited fields and any foreground replacement.
const catalogArtworkSelections = new WeakMap();

export function catalogArtworkSelectionOf(model) {
  return catalogArtworkSelections.get(model);
}

function canonicalCatalogId(id) {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id;
  return null;
}

/**
 * Maps a raw YGOPRODeck card object into a normalized CardRenderModel.
 * @param {object} cardJson
 * @param {string} lang
 * @param {number} [artIndex=0]
 * @param {boolean} [useEdisonErrata=true]
 * @param {boolean} [useMagicWording=false] English Spell cards say "Magic" (older card wording)
 * @param {boolean} [showNormal=false] Normal monsters say "Normal" on their type line
 * @param {?object} [setCodeSource=null] Actual catalog source of a sourced custom card;
 *   its synthetic type/default data still determines the rest of the model.
 * @returns {object} CardRenderModel
 */
export function mapYgoProToRenderModel(
  cardJson,
  lang,
  artIndex = 0,
  useEdisonErrata = true,
  useMagicWording = false,
  showNormal = false,
  setCodeSource = null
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

  const typeLine = generatedTypeLine(cardJson, lang, useMagicWording, showNormal, frameType);

  const spellTrapIcon =
    cardCategory === 'monster' ? null : resolveSpellTrapIcon(cardJson);

  const images = Array.isArray(cardJson.card_images) ? cardJson.card_images : [];
  const safeArtIndex = images.length > 0 ? Math.max(0, Math.min(artIndex, images.length - 1)) : 0;
  const chosenImage = images[safeArtIndex] || {};
  const selectedImageId = chosenImage.id;
  const rawArtUrl = chosenImage.image_url_cropped || chosenImage.image_url || '';
  const { primary: artworkUrl, fallback: artworkFallbackUrl } = buildCorsSafeImageUrls(rawArtUrl);

  const displayId = selectedImageId || cardJson.id || 0;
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

  const model = {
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
  };
  const catalogSource = setCodeSource ?? cardJson;
  const cardId = canonicalCatalogId(catalogSource.id);
  const { setCode, receipt } = assignSetCodeWithReceipt(catalogSource, lang);
  model.setCode = setCode;
  // Spreads for edited models and JSON sent to renderers have no receipt.
  setCodeReceipts.set(model, receipt);
  const selectedId = canonicalCatalogId(selectedImageId);
  if (cardId !== null && selectedId !== null && (!receipt || receipt.cardId === cardId) &&
      typeof rawArtUrl === 'string' && rawArtUrl !== '') {
    catalogArtworkSelections.set(model, Object.freeze({
      cardId, selectedId, artIndex: safeArtIndex, address: rawArtUrl, artworkUrl,
    }));
  }
  return model;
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
  // The legacy shared scale supplies an omitted side; an explicit null is absent.
  const scale = (side) => (isPendulum
    ? integerOrNull(model[side] === undefined ? model.pendScale : model[side], 0, MAX_SCALE)
    : null);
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
export const PENDULUM_SCALE_FONT_SIZE = 57;
export const PENDULUM_SCALE_INK_DESCENT = 1;
const PENDULUM_PANEL_TOP = Object.freeze({ large: 737, medium: 759, small: 787 });
const PENDULUM_TEXT_INSET = Object.freeze({ large: 15, medium: 16, small: 19 });
// The 41px gem, 2px gap and 37px digit envelope form an 80px stack.
const PENDULUM_SCALE_BASELINE = Object.freeze({ large: 850, medium: 861, small: 875 });
const PENDULUM_SCALE_X = Object.freeze([84, 729]);
const STYLED_PENDULUM_SCALE_X = Object.freeze([81, 733]);
export const PENDULUM_PANEL_SOURCE = 'border:pendulum-panel';

/** floor(value + 0.5): how C05 rounds an edge when integer coordinates are needed */
export function roundEdge(value) {
  return Math.floor(value + 0.5);
}

/** The Level/Rank star rectangles a model prints: none for null or 0, at most 13. */
export function starRects(model) {
  if (model.cardCategory !== 'monster' || model.frameType === 'link') return [];
  const n = integerOrNull(model.level, 0, MAX_LEVEL);
  if (!n) return [];
  const fromLeft = model.levelStyle === 'rank' ||
    (model.frameType === 'dark-synchro' && model.levelSide === 'left');
  return Array.from({ length: n }, (_, i) => [fromLeft ? 83 + 51 * i : 684 - 51 * i, 148, 46, 46]);
}

/**
 * The text fits between the scale columns while the surface extends under
 * both of them. Keep the artwork placement coordinates of existing projects.
 */
export function pendulumGeometry(size = 'large', style = 'auto') {
  const matchingSize = Object.hasOwn(PENDULUM_SIZE_OFFSETS, size) ? size : 'large';
  const panelTop = PENDULUM_PANEL_TOP[matchingSize];
  const y = panelTop + PENDULUM_TEXT_INSET[matchingSize];
  return {
    art: [48, 210, 717, 533 + PENDULUM_SIZE_OFFSETS[matchingSize]],
    pendDesc: [129, y, 555, 872 - y],
    panelTop,
    scaleBaselineY: PENDULUM_SCALE_BASELINE[matchingSize],
    scaleCenters: style == null || style === 'auto' ? PENDULUM_SCALE_X : STYLED_PENDULUM_SCALE_X,
  };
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

// Generated from the exact local C08 recipe source and the approved font Unicode cmap
// intersections. Each sparse BMP page is a 32-byte bitset (bit 0 is the lowest scalar).
// See P05 selected-title source evidence for input hashes and regeneration. No host fonts.
const TITLE_RECIPES = {
  "auto": {
    "font": "Auto",
    "pattern": "none"
  },
  "commonB": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#000000"
  },
  "commonW": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#ffffff"
  },
  "skillDefault": {
    "hasGradient": false,
    "hasOutline": true,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#ffffff",
    "lineWidth": 6,
    "lineColor": "#000"
  },
  "skillArial": {
    "hasGradient": false,
    "hasOutline": true,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Arial",
    "fillStyle": "#ffffff",
    "lineWidth": 6,
    "lineColor": "#000",
    "lineOffsetX": 1
  },
  "rare": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#cfc6de"
  },
  "secretGradient": {
    "hasGradient": true,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "gradientAngle": 180,
    "gradientColor": "0.000|#7a71a6,1.000|#a8c1e5"
  },
  "secret": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#8a8381"
  },
  "platinum2": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#a49f9e"
  },
  "ultra": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#dbb473"
  },
  "ultra2": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#fee002"
  },
  "platinum": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#CCCCCC",
    "shadowColor": "#FFFFFF",
    "shadowOffsetY": 1,
    "shadowOffsetX": 0,
    "shadowBlur": 1
  },
  "gold": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#b88c43",
    "shadowColor": "#FCC400",
    "shadowOffsetY": 1,
    "shadowOffsetX": 0,
    "shadowBlur": 1
  },
  "animeRed": {
    "hasGradient": true,
    "hasOutline": true,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "gradientAngle": 180,
    "gradientColor": "0.000|#d81961,0.220|#b81654,0.270|#9e1348,0.330|#95093e,0.380|#95093e,0.450|#ba3264,0.530|#ff5e99,0.620|#ffa0c3,0.690|#ffffff,0.770|#ff5e99,0.870|#d81961,1.000|#b81654",
    "lineColor": "#333333",
    "lineOffsetX": 1,
    "lineOffsetY": 0,
    "lineWidth": 3,
    "shadowBlur": 2,
    "shadowColor": "#383838",
    "shadowOffsetX": 2,
    "shadowOffsetY": 3
  },
  "animeSilver": {
    "hasGradient": true,
    "hasOutline": true,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "shadowColor": "#383838",
    "shadowOffsetY": 3,
    "shadowOffsetX": 2,
    "shadowBlur": 2,
    "lineColor": "#333333",
    "lineWidth": 3,
    "lineOffsetX": 1,
    "lineOffsetY": 0,
    "gradientAngle": 180,
    "gradientColor": "0.000|#cecbb8,0.220|#b0ad9b,0.270|#94917e,0.330|#797768,0.380|#797768,0.450|#d9d9d9,0.610|#ffffff,0.700|#ffffff,0.870|#d6d7c7,1.000|#c9cbb6"
  },
  "animeGold": {
    "hasGradient": true,
    "hasOutline": true,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "shadowColor": "#383838",
    "shadowOffsetY": 3,
    "shadowOffsetX": 2,
    "shadowBlur": 2,
    "lineColor": "#333333",
    "lineWidth": 3,
    "lineOffsetX": 1,
    "lineOffsetY": 0,
    "gradientAngle": 180,
    "gradientColor": "0.000|#eee317,0.220|#dbbe15,0.270|#d0920c,0.330|#b57f0b,0.380|#d0920c,0.450|#ffff6b,0.610|#ffffff,0.700|#ffffff,0.870|#e5dd2d,1.000|#e3da23"
  },
  "promo": {
    "hasGradient": false,
    "hasOutline": true,
    "hasShadow": true,
    "hasEmboss": false,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#c7080b",
    "shadowColor": "#333333",
    "shadowOffsetY": 0,
    "shadowOffsetX": 0,
    "shadowBlur": 1,
    "lineColor": "#8a1801",
    "lineWidth": 3,
    "lineOffsetX": 0,
    "lineOffsetY": 0
  },
  "embossGold": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": true,
    "hasEmboss": true,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#d09b0e",
    "embossPitch": 90,
    "embossYaw": 90,
    "shadowBlur": 2,
    "shadowColor": "#333333",
    "shadowOffsetX": -1,
    "shadowOffsetY": 1
  },
  "embossPlatinum": {
    "hasGradient": false,
    "hasOutline": false,
    "hasShadow": true,
    "hasEmboss": true,
    "pattern": "none",
    "font": "Auto",
    "fillStyle": "#c0c0c0",
    "embossPitch": 90,
    "embossYaw": 90,
    "shadowBlur": 2,
    "shadowColor": "#4d4d4d",
    "shadowOffsetX": -1,
    "shadowOffsetY": 1
  },
  "rainbowSecretRare": {
    "hasGradient": false,
    "hasOutline": true,
    "hasShadow": false,
    "hasEmboss": false,
    "pattern": "type2",
    "font": "Auto",
    "lineColor": "#333333",
    "lineOffsetX": 0,
    "lineOffsetY": 0,
    "lineWidth": 6
  }
};

const TITLE_FACES = {
  "font:title": {
    "key": "title",
    "family": "YGOSelectedTitle",
    "weight": "400",
    "size": 80,
    "sha256": "6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62",
    "path": "assets/fonts/card-title.ttf",
    "pages": {
      "0": "AAAAAP//////////////fwAAAAD///GN//9///////8=",
      "1": "AAAAAAAAAgAGAAwAAAAAAQAABAAAAAAAAAAAAAAAAAA=",
      "2": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAIAPwAAAAA=",
      "3": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAQAQAAAAAAAAA=",
      "32": "AAAZd0cAAQYQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "33": "AAAAAEQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "34": "BAAEQgAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "240": "BwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    }
  },
  "font:arial_bold": {
    "key": "arial_bold",
    "family": "YGOArialBold",
    "weight": "700",
    "size": 61,
    "sha256": "766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69",
    "path": "assets/typography/arial-bold.ttf",
    "pages": {
      "0": "AAAAAP//////////////fwAAAAD///////////////8=",
      "1": "//////////////////////////////////////////8=",
      "2": "//////////////////////////////////////////8=",
      "3": "/////////////////////PDX///7//////////////8=",
      "4": "//////////////////////////////////////////8=",
      "5": "/////////v///3/+/v/////m/v///////wD///8HHwA=",
      "6": "////3/////////////////////////////////////8=",
      "7": "AAAAAAAAAAAAAP///////wAAAAAAAAAAAAAAAAAAAAA=",
      "8": "AAAAAAAAAAAAAAAAAAAAAAAAAAD//98/AADw//////8=",
      "29": "/////////////////////////////////wcAAAAAAMA=",
      "30": "//////////////////////////////////////////8=",
      "31": "//8/P/////8/P/+q////P////////9//3//P7///3H8=",
      "32": "///8/0f8HXYQAABAAPzxgwAAHwD/////AAAAAAAAAQA=",
      "33": "IADIAERAAAAAYBh4AAAAABAAPwAAAQAAAAAAAAAAAAA=",
      "34": "RIAmxgAKAAAAAQAAMwAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "35": "BAABAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "37": "BRARERAQEBAAAP///x8AABERDwADHAQUEJwAA0AAAAA=",
      "38": "AAAAAAAAABwFAAAAaYwAAAAAAAAAAAAAAAAAAAAAAAA=",
      "44": "AAAAAAAAAAAAAAAA/////wAAAAAAAAAAAAAAAAAAAAA=",
      "46": "AACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "167": "AACA////////////////////////f/8AAAAAAAAAgP8=",
      "171": "AAAAAAAA////////PwAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "243": "AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "251": "fwD44P//f1/b////////////////////AwD4//////8=",
      "252": "AAAAAAAAAAAAAADADwAAAAAAAAAAAAAAAAAAAAAAHAA=",
      "253": "AAAAAAAAAPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFDw=",
      "254": "AAAAAA8AAAAAAAAAAADf/////////////////////x8=",
      "255": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABA="
    }
  },
  "font:ocg": {
    "key": "ocg",
    "family": "YGOOCG",
    "weight": "400",
    "size": 64,
    "sha256": "01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91",
    "path": "assets/typography/ocg-df-leisho-3.ttf",
    "pages": {
      "0": "/v//////////////////fwAAAACAAVMA3///f9////8=",
      "1": "DwAPAAAPAAAAMAwAAA8AAUBAAAADgAEAAAAAAAAAAAA=",
      "2": "AAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "3": "AAAAAAAAAAAAAAAAAAAAAAAA/v/7A/7/+wMAAAAAAAA=",
      "4": "AgD//////////wIAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "5": "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "30": "AAAAAAAAAAAAAAAAAAAAAAAAAAD//////////////wM=",
      "32": "AAAhM2MADQgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "33": "CABAAAIIBAAKAAAA/wP/AwAADwAAAAAAAAAUAAAAAAA=",
      "34": "rQkC5KFfMCAAAAQAwwwAAMwAAAAgAACAAAAAAAAAAAA=",
      "35": "AAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "36": "AAAAAAAAAAAAAAAA//8PAAAAAAAAAAAAAAAAAAAAAAA=",
      "37": "D5CZOTmZmZkECAAAAAAAAAAAAAADAAwwwMgAAACAAAA=",
      "38": "YAAAAAAAAAAFAAAAAKQAAAAAAAAAAAAAAAAAAAAAAAA=",
      "44": "AAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "48": "7/8/oAAAAAD+////////////D3j+////////////f3g=",
      "50": "AAAAAAAABgIAAAAAAAAAAAAAAADwAQAAAAAAAAAAAAA=",
      "51": "CCAQAcwIQAgAJoIAAAAAeADAAHACAAAAECAAAAAAAAA=",
      "78": "i2/zQ0IlRpss6ODjBAAKQGVfNtt3eUkE1+zw4zpgxRg=",
      "79": "C+YDNACAUTfI4Ot+AIJpmEitVi0D6GCAHGaTrTrAaMU=",
      "80": "YKpWxn4/QALNg2EUIBB1ISEgEgcAMLxAJKZiRahgMAo=",
      "81": "FwJ0hQIEhJz7fxUUNH/iEWW27yJ1H/9gcDpAOMM2Y2c=",
      "82": "2U2yILBGyQ+YvFBIOIY/oIgjFphJvjJSqyKk690ALMc=",
      "83": "56HhJhuECo/rJ55VQcK/iRQASIVhY00IDH/Qqj7/zwU=",
      "84": "Gv8DqEF6QHtFRwKAAAXrOFHcBRA0mwxxlwMAAWZjBKQ=",
      "85": "0IBRAADACkNxkMgwCAAAWNkOAPeAX0EAsAAQlBgAgGI=",
      "86": "QALQCQCCVgEEUAEIEB0QBcGEEAAlQFAQD0GKTQlADaY=",
      "87": "GatMkcAhgQmFxAMCcgYAgAQLCAAdFAkAyUlckAkAkBY=",
      "88": "ZQwgIhKEMyQDDJZHBAolQigAiNAASQxPohSq0zDYhz4=",
      "89": "BI5hH6R+hkGQw7strVcYIR4kSCo4EQROQAobFmANQIg=",
      "90": "CgIClSGCYBBDAgAERBQAgAAABAwAAABwBhrBAEoCAAw=",
      "91": "ABpAAAQURUApAPO9eAorBam7oL98QHmD/RId6fZbacU=",
      "92": "9u9KRBUhAv9j7StAM9BCAgAQEwBCG8pdoAAAAgOnYSw=",
      "93": "gEjyj4QCAAAEWA0QALJIAJQYASAEUIA3ADJNaOpJvmg=",
      "94": "TBhCLiCoySG5ULCAHgB8/5qE4BTBKOABDodJrA8T290=",
      "95": "Gr77ieKislEiVcoyxj6Lkr8dj0MDZ5gyKDDAcxEII6k=",
      "96": "AMBlOuOPAgROLCWmPb+hADo+1IzJBnwx4AAq1YsB3w4=",
      "97": "S+MijIMRkfCUfSinrMn7QIREUweQWkREyD8BAEgA1PU=",
      "98": "AXdf7ELEHYmDayhJCUFC0h0G/llAGCI65LefOwPw6sA=",
      "99": "hhMCgoCJAOQAsqEQgEvEDAnTRImvHzRIWYJFDApCcAQ=",
      "100": "QKDIEEAxUEQEQAABgYJABQgBLGQwagUapmAUBc+QVmQ=",
      "101": "IQAAMRic8Msg4eJjTBC1AYxTg5qyuIEyepiECuczAgw=",
      "102": "zdY40LHhcpgeioTi9MNZBJpDwiNFSBTTkgJANkECvf8=",
      "103": "Cevw6MB90qVCwkvSf6Sv0KAaoTRHgtgLU8QbZZTSOsg=",
      "104": "HgDIQAYOFDNfYR+yiADQwCqgmKjFoWsWUK+0hYvABAY=",
      "105": "M/kEHm4FUaIABDh2B+24cwZEMhmBQBbIinwJY4QpBKo=",
      "106": "JBycyg5OYSfQCQCDRggMwRFggRANVAgJDgAKzBQFAAw=",
      "107": "MAREoIsAhGeIUhmKXoYYi1kuYEEQjL6cYWhciQCYCAA=",
      "108": "AIGaCBgAkMEHQKH0BYUNZE4xTQ4GSAr/MhaoLi6FCwA=",
      "109": "EBiEyiAObGkyAAAWWNaQA6BRaBoAkCQR4ZgmQ1Jdrh8=",
      "110": "oA8orvv6AFcIZECZgMhEwAWQQbEkhMSkNBo6YACQlME=",
      "111": "RoI6AA0YBsEiABCZUOARFVdBggAaBCoCTwAwiRPYakQ=",
      "112": "oooi7cARBUAAEAIBCIgBMSBGBAIA+AgPAIkAogAAAiI=",
      "113": "EIIQFkIAQBDAUmAS9FIAIBCFMIIAEQJCCkO1gOFwINo=",
      "114": "QCABCAA1ZfzBGQSrhgIUYocARACFkEZCXECFCgcygDM=",
      "115": "AATAuDDO0MAwwIAACAWlDZAKQAAAAgwoBWdEQClkIkE=",
      "116": "6AIAAGRGfIQCACDeHYZJQAgKAMCEAAEgAIQQEM1CxwE=",
      "117": "OnAq1WiZjx1QvhI+9a7ZgcTOEiQoCC5zrCQ0SwwCHdQ=",
      "118": "AioAgJcAEQjEEUQRhhdFfd1JSV5AQJGHTCXE2LpEFEk=",
      "119": "khsAyHECgBXBAAAMagkAwgBIAkAhMEm6gCCAHKziCBA=",
      "120": "BBA0AOMAFIQgQAAgEJgUFMJwqgSIhiBUYgwTBICRECA=",
      "121": "gkAGAkAcAVSDA+nkJSGAhDPkECjARAnmAwomgdoSAQg=",
      "122": "AWmQlwFAhvhN4oEADgpRphoB7IEAxkGEuK0utu+sQYc=",
      "123": "VI0CS2ERaAJgu1cgoFAzBMCotPcCJBIB05oAIHEiyAA=",
      "124": "gSCegIoMgOEJsFGBMRAoQA4qpYm2aQ5iJURE0YWAVE0=",
      "125": "dSyxHwfYLYZ82UFYTkFuIgCCCJ4N+LftgIxmdROTFAg=",
      "126": "Mg4EyE5Ipm5KLHRmwCYBugzXXRgAAAAAAAAAAAAAAAA=",
      "127": "AAAAAAAAQAWgcDOBgU+lA+xVEGQaw0QjYhQ0AEMKCRo=",
      "128": "exilEwIBSKhABETFBoHd4vAaSC0mthYEWFBAbjKAEjE=",
      "129": "5AcADAiCCkJASDuAYEgThw2FKDQZAynlRSMKh6klGFw=",
      "130": "pnfF2QBe6AOBAACnVM3GQQAoBKJguAorIACe2uoIGg4=",
      "131": "fkLAEQiJdgMhhgUBBAComKBGSMQFDSIgolRIkQGK1yg=",
      "132": "mHgIAAUWIjFAQ4AITvqiBhQIEZICIBSbUi5DFgBQEJA=",
      "133": "QQC6hUIwICALT6gHCC+AQJEFkxpQ3wEGAqIhMDAGgE4=",
      "134": "xAzIBASgAYAAYDHUgAgCCgAcKAAYjkEA0GoQyhDyAEs=",
      "135": "TScGFSACkIgAWqiCSUVQgQQgAIAEiAgs0QgFAAGAxEo=",
      "136": "oOBiAI4AQgpVMIxqDgml4AYpxEIUSLOAPoAwswIBPHM=",
      "137": "lBQNcCAMQAkaMEDAUaSUwMqNyAXClgykAQAENMgAEAE=",
      "138": "DVXNqSgk2hxCATdITXoPErQyKkX7MQXSlLhE3NdoykU=",
      "139": "l1DRLkMZCEIC0kidQJiXoAlUTQYAAAAAAAAAAAAAAAA=",
      "140": "AAAAAAAAgIRCVSEEBhwAFyR2EGGH/925n2UKXF0kETw=",
      "141": "sK1dAAAAAAAAAAAA0CjbACIEAAIIAQhEBJhArAqNKJA=",
      "142": "AIcB4AAEMQCUFyGCGQBUELIsGgICnANAYL0EiAwIAHk=",
      "143": "KBY8ukCGCMt0coCQHgAAAAAAANiI4YecNEASBGSukSc=",
      "144": "a+j75o9AZlOm7n9Tq+PktZ+GAgBIhSIBAkQASBYhoCA=",
      "145": "BAAkAoAgBQAAflQBLBasAYQqhRAUjDAFw/vD/fpgYJA=",
      "146": "QGQzQAASkJYxS4NO1ACCQSkBah2AIIACAICtApEmDJ8=",
      "147": "RIABZ2/ZJAwQKdAYAVAhUAAQ0ASQcAECSAHDYTIBAAE=",
      "148": "iAAZBwIIYgUyAQ5MBQSh8AIAAAAAAAAAAAAAAAAAAAA=",
      "149": "AAAAAAAAAAAAAAAAAACAAI2OXgO9IQRaiDRwESYAAAA=",
      "150": "AAAAEALFBIgVuAH4fBTtJWDtsDuJhdcb83piGgwNxQo=",
      "151": "0eVKUpAEDWtco2ZSVysSFnKoARFJKRgASAkIEABgbIg=",
      "152": "bpGPBRIwkDlA+LBJoIgbAAAAAAAAhUIAWAAAmATqFHA=",
      "153": "KBYdYZNRAGAkGqcAAAAAAAAAwEMgcRgQcgEnqQRgBok=",
      "154": "IsAMAgAJgUAtYKCMNA4AAAAAAAAAIQEREYAa00zskgg=",
      "155": "QAAAhazHBhg+4BIFAIA0AAjAzoABbRIKQYZWCB4BJwA=",
      "156": "UTc9CDLgBU7AAYQEgQBAAQAAAAAAAAAAAAAAAKAaWQA=",
      "157": "yEMkiEgdAMhSAQNyE5gFBICCAAQQihQNVoAIAkCgBCc=",
      "158": "AAAATgAAAAAAAAAAAAAgowIZrqBgJgDfEPAXeyGB0Do=",
      "159": "gEEoAAMQAEgAzBSAzxTEAAAgIDABAAAAAAAAAAAAAAA=",
      "164": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAA=",
      "167": "AAAAAAAAAAAAAAAAAAAAAAEAAAAAAAMAAAAAAAAAABg=",
      "227": "AAAAAAAAAAAAAAAAAAAAAAAAAAAA8P//////////DwA=",
      "228": "AAAAAAAAAAAAAAAAAP////////////////8fAAAAAAA=",
      "229": "AAAAAPD//////////////wAAAAAAAAAAAAAAAAAAAAA=",
      "230": "AAAAAAAAAMD//////////////////wAAAAAAAAAAAPw=",
      "231": "////fwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "249": "AAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAA=",
      "250": "AMD///8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "255": "/v////////////9//v////////8AAAAAAAAAAD8AAAA="
    }
  },
  "font:link_rating": {
    "key": "link_rating",
    "family": "YGOLinkRating",
    "weight": "400",
    "size": 61,
    "sha256": "b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531",
    "path": "assets/fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf",
    "pages": {
      "0": "////////////////////fwAAAAD+//////////////8=",
      "1": "AAAAAAAAAgAGAAwAAwAAYQAAAAAAAAAAAQAAAAAAAAA=",
      "3": "/x0AAIABRAAAAAAAAgAAAAAA/v/7A/7/+wMAAAAAAAA=",
      "4": "AgD//////////wIAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "32": "DAB/d2cADU4QAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAA=",
      "33": "CAZIAAYIAAAAAAAA/w//jwAADwAAAAAAcAAUAMADAAA=",
      "34": "jQkG5KF/MDAAAAQAwwwAAMwAAAAgAACAAAAAAADAAAA=",
      "35": "AAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "36": "AAAAAAAAAAAAAAAA////////AfD//z8AAAAAAAAEAAA=",
      "37": "////////////DwFAAuQPAP7/MAAHAIwwwsoAADyAAAA=",
      "38": "b0AA8AAAAAAFAAAA/6QAAAAAAAAAAAAAAAAAAAAAAAA=",
      "39": "AAAAAAAAAAAAAAAAAADAfwAAAAACAAAAAAAAAAAAAAA=",
      "46": "AAAAAAAAAAAAAAAAAAAAAABAHYoBEAAAEgACARCrBAA=",
      "47": "//////////3/////f//9///////9//////4/AAAAAAA=",
      "48": "//8/sAEAQAD+////////////H3j+/////////////38=",
      "50": "AAAAAAD8//8PAAAAAAAAAAAAXmPw/wEAAAAAAAAAAAA=",
      "51": "KSBwQcwMSgqEZoIAAAAA+ODDwfF/AA8AEDkQAAAAAAA=",
      "78": "i2/zQ0IlRpss6ODjBAAKQGVfNtt3eUkE1+zw4zpgxRg=",
      "79": "C+YDNACAUTfI4Ot+AIJpmEitVi0D6GCAHGaTrTvAaMU=",
      "80": "YKpWxn4/QALNg2EUIBB1ISEgEgcAMLxAJKZiRahgMAo=",
      "81": "FwJ0hQIEhJz7fxUUNH/iEWW27yJ1H/9gcDpAOMM2Y2c=",
      "82": "2U2yILBGyQ+YvFBoOIY/oIgjFphJvjJSqyKk690ALMc=",
      "83": "56HhJhuECo/rJ55VQcK/iRQASIVhY00IDH/Qqj7/zwU=",
      "84": "Gv8DqEF6QHtFRwKAAAXrOFHcBRA0mwxxlwMAAWZjBKQ=",
      "85": "0IBRAADACkNxkMhwCAAAWNkOAPeAX0EAsAAQlBgAgGI=",
      "86": "QALQCQCCVgEEUAkIEB0QBcGEEAIlQFAQD0WKTQlADaY=",
      "87": "GatMkcAhgQmFxAMCcgYAgAQLCAAdFAkAyUlckAkAkBY=",
      "88": "ZQwgIhKEMyQDDJZHBgolQigAiNAASQxPohSq0zDYhz4=",
      "89": "BI5hH6R+hkGQw7strVcYIR4kSCo4EQROQAobFmANQIg=",
      "90": "CgIClSGCYBBDAgAERBQAgAAABAwAAABwBhrBAEoCAAw=",
      "91": "ABpAAAQURUApAPO9eAorBam7oL98QHmD/RId6fZbacU=",
      "92": "9u9KRBUhAv9j7StIN9BCAgAQEwBCG8pdoAAAAgOnYSw=",
      "93": "gEjyj4QCAAAEWA0QALJIAJQYASAEUIA3ADJNaOpJvmg=",
      "94": "TBhCLiCoySG5ULCAHgB8/5qE4BTBKOABDodJrA8T290=",
      "95": "Gr77ieKislEiVcoyxj6Lkr8dj0MDZ5gyKDDAcxEII6k=",
      "96": "AMBlOuOPAgROLCWmPb+hADo+1IzJBnwx4AAq1YsB3w4=",
      "97": "S+MijIMRkfCUfSinrMn7QIREUweQWkREyD8BAEgA1PU=",
      "98": "AXdf7ELEHYmDayhJCUFC0h0G/llAGCI65LefOwPw6sA=",
      "99": "hhMCgoCJAOQAsqEQgEvEDAnTRImvHzRIWYJFDApCcAQ=",
      "100": "QKDYEEAxUEQEQAIBgYJABQgBLGQwagUapmAUBc+QVmQ=",
      "101": "IQAAMRyc8Msg4eJjTBC1AYxTg5qyuIEyepiECuczAgw=",
      "102": "zdY40LHhcpgeioTi9MNZBJpDwiNFSBTTkgJANkECvf8=",
      "103": "Cevw6MB90qVCwkvSf6Sv0KAaoTRHgtgLU8QbZZTSOsg=",
      "104": "PgDIQAYOFDNfYR+yiADQwCrgmKjFoWsWUK+0hYvABAY=",
      "105": "M/kEHm4FUaIABDh2B+24cwZEMhmBQBbIinwJY4QpBKo=",
      "106": "JBycyg5OYSfQCQCDRggMwRFggRANVAgJDgAKzBQFAAw=",
      "107": "MAREoIsAhGeIUhmKXoYYi1kuYEEQjL6cYWhciQCYCAA=",
      "108": "AIGaCBgAkMEHQKH0BYUNZE4xTQ4GSAr/MhaoLi6FCwA=",
      "109": "EBiEyiAObGkyAAAWWNaQA6BRaBoAkCQR4ZgmQ1Jdrh8=",
      "110": "oA8orvv6AFcIZECZgMhEwAWQQbEkhMSkNBo6YACQlME=",
      "111": "RoI6AA0YBsEiABKZUOARFVdBggAaBCoCTwAwiRPYakQ=",
      "112": "4ooi7cARBUAAEAIBCIgBMSBGBAIA+AgPAIkAogAAAiI=",
      "113": "EIIQFkIAQRDAUmAS9FIAIBCFMIIAEQJCCkO1gOFwINo=",
      "114": "QCABCAA1ZfzBGQSrhgIUYocARACFkEZCXECFCgcygDM=",
      "115": "AATAuDDO0MAwwIAACAWlDZAKQAAAAgwoBWdEQClkIkE=",
      "116": "6AIAAGRGfIQCACDeHYZJQAgKAMCEAAEgAIQQEM1CxwE=",
      "117": "OnAq1WiZjx1QvhI+9a7ZgcTOEiQoCC5zrCQ0SwwCHdQ=",
      "118": "AioAgNcAEQjEEUQRhhdFfd1JSV5AQJGHTCXE2LpEFEk=",
      "119": "khsAyHECgBXBAAAMbgkAwgBIAkAhMEm6gCCAHKziCBA=",
      "120": "BBA0AOMAFIQgQAAgEJgUFMJwqgSIhiBUYgwTBICRECA=",
      "121": "gkAGAkAcAVSDA+nkJSGAhDPkECjARAvmAwomgdoSAQg=",
      "122": "AWmQlwFAhvhN4oEADgpRphoB7IEAxkGEuK0utu+sQYc=",
      "123": "VI0CS2ERaAJgu1cgoFAzBMCotPcCJBIB05oAIHEiyAA=",
      "124": "gSCewIoMgOEJsFGBMRAoQA4qpYm2aQ5iJURE0YWAVE0=",
      "125": "dSyxHwfYLYZ82UFYTkFuIgCCCJ4N+LftgIxmdROTFAg=",
      "126": "Mg4EyE5Ipm5KLHRmwi4BugzXXRgAAAAAAAAAAAAAAAA=",
      "127": "AAAAAAAAQAWgcDOBgU+lA+xVEGQaw0QjYhQ0AEMKCRo=",
      "128": "exilEwIBSKhABETFBoHd4vAaSC0mthYEWFBAbjKAEjE=",
      "129": "5AcADAiCCkJASDuAYEgThw2FKDQZAynlRSMKh6klGFw=",
      "130": "pnfF2QBe6AOBAACnVM3GQQAoBKJguAorIACe2uoIGg4=",
      "131": "fkLAEQiJdgMhhgUBBAComKBGSMQFDSIgolRIkQGK1yg=",
      "132": "mHwIAAUWIjFAQ4AITvqiBhQIEZICIBSbUi5DFgBQEJA=",
      "133": "QQC6hUowIGALT6gHCC+AQJEFkxpQ3wEGAqIhMDAGgE4=",
      "134": "xAzIBASgAYAAYDHUgAgCCgAcKAAYjkEA0GoQyhDyAEs=",
      "135": "TScGFSACkIgAWqiCSUVQgQQgAIAEiAgs0QgFAAGQxEo=",
      "136": "oOBigI4AQgpVMIxqDgml4AYpxEIUSLOAPoAwswIBPHM=",
      "137": "lBQNcCAMQAkaMEDAUaSUwMqNyAXClgykAQAENMgAEAE=",
      "138": "DVXNqSgk2hxCATdITXoPErQyKkX7MQXSlLhE3NdoykU=",
      "139": "l1DRLkMZCEIC0kidQJiXoAlUTQYAAAAAAAAAAAAAAAA=",
      "140": "AAAAAAAAgIRCVSEEBhwAFyR2EGGH/925n2UKXF0kETw=",
      "141": "sK1dAAAAAAAAAAAA0CjbACIEAAIIAQhEBJhArAqNKJA=",
      "142": "AIcB4AAEMQCUFyGCGQBUELIsGgICnANAYb0EiAwIAHk=",
      "143": "KBY8ukCGCMt0coCQHgAAAAAAANiI4YecNEASBGSukSc=",
      "144": "a+j75o9AZlOm7n9Tq+PktZ+GAgBIhSIBAkQASBYhoCA=",
      "145": "BAAkAoAgBQAAflQBLBasAYQqhRAUnDIFw/vD/fpgYJA=",
      "146": "QGQzQAASkJYxS4NO1ACCQSkBah2AIIACAICtApEmDJ8=",
      "147": "RIABZ2/ZJAwQKdAYAVAhUAAQ0ASQcAECSAHDYTIBAAE=",
      "148": "iAAZBwIIYgUyAQ5MBQSh8AIAAAAAAAAAAAAAAAAAAAA=",
      "149": "AAAAAAAAAAAAAAAAAACAAI2OXgO9IQRaiDRwESYAAAA=",
      "150": "AAAAEALFBIgVuAH4fBTtJWDtsDuJhdcb83piGgwNxQo=",
      "151": "0eVKUpAEDWtco2ZSVysSFnKoARFJKRgASAkIEABgbIg=",
      "152": "bpGPBRIwkTlA+LBNoIgbAAAAAAAAhUIAWAAAmATqFHA=",
      "153": "KBYdYZNRAGAkGqcAAAAAAAAAwEMgcRgQcgEnqQRgBok=",
      "154": "IsAMAgAJgUAtYKSMNA4AAAAAAAAAIQEREYAa00zskgg=",
      "155": "QAAAhazHBhg+4BIFAIA0AAjAzoABbRIKQYZWCB4BJwA=",
      "156": "UTc9CDLgBU7AAYQEgQBAAQAAAAAAAAAAAAAAAKAaWQA=",
      "157": "yEMkiEgdAMhSAQNyE5gFBICCAAQQihQNVoCIAkCgBCc=",
      "158": "AAAATgAAAAAAAAAAAAAgswIZrqBgJjDfEPAXeyGB0Do=",
      "159": "gEEoAAMQAEgAzBSAzxTEAAAgIDABAAAAAAAAAAAAAAA=",
      "249": "AAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAA=",
      "250": "AMD///8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "251": "BgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "254": "AAAAAAAA7/8fAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "255": "/v////////////9//v////////8AAAAAAAAAAD8BAAA="
    }
  }
};

// Assigned prospectively by the reviewed provider semantic contract. Project producers use
// this independent identity; it is never inferred from installed material or a project.
const NAME_RECIPE_PROVIDER_VERSION = 'p05-name-recipes-v1-67afe5010163';
const NAME_RECIPE_PROVIDER = Object.freeze({
  kind: 'render',
  id: 'name-recipes',
  path: 'assets/typography/name-recipes.json',
  sha256: '67afe501016345d0e23635a27b3e2555f47604b8e249a0c37e68158dc072d6bb',
});

/** Bind checked material to the constants used by the synchronous selected-title plan.
 * The loader/project verifier supplies the digest of the actual bytes and their parsed JSON.
 */
export function nameRecipeProviderMatches(material) {
  return material?.sha256 === NAME_RECIPE_PROVIDER.sha256
    && JSON.stringify(material.data) === JSON.stringify({ recipes: TITLE_RECIPES, faces: TITLE_FACES });
}

const TITLE_CMAP_PAGES = new Map();
const TITLE_PICKER_SYMBOLS = new Set(Array.from('●ЯⱯØ™©★∞☆'));

function titleFaceCovers(fontId, text) {
  const face = TITLE_FACES[fontId];
  for (const char of text) {
    const scalar = char.codePointAt(0);
    const page = scalar >>> 8;
    const encoded = face.pages[page];
    if (!encoded) return false;
    const cacheKey = `${fontId}:${page}`;
    let bits = TITLE_CMAP_PAGES.get(cacheKey);
    if (!bits) {
      bits = atob(encoded);
      TITLE_CMAP_PAGES.set(cacheKey, bits);
    }
    const index = scalar & 255;
    if (!(bits.charCodeAt(index >>> 3) & (1 << (index & 7)))) return false;
  }
  return true;
}

function titleClusters(text) {
  const result = [];
  for (const char of text) {
    const last = result.at(-1);
    if (last && (/[\p{M}\u{1F3FB}-\u{1F3FF}]/u.test(char) || char === '\u200d' || last.endsWith('\u200d'))) {
      result[result.length - 1] += char;
    } else {
      result.push(char);
    }
  }
  return result;
}

/** Exact renderer face descriptor. A C08 selection cannot use a host face. */
export function selectedTitleFace(fontId) {
  if (typeof fontId !== 'string' || !Object.hasOwn(TITLE_FACES, fontId)) throw new CompositionError('nameFont', 'range');
  const face = TITLE_FACES[fontId];
  const { key, family, weight, size, path, sha256 } = face;
  return { key, family, weight, size, path, sha256 };
}

/** Pure selected-name recipe and actual glyph-run/resource plan for effective C08 model fields.
 * Models without explicit style selections use the ordinary title path.
 * This is an independently reviewable source draft; actual C08 activation is separately gated.
 */
export function selectedTitlePlan(model) {
  const nameOutline = Object.hasOwn(model, 'nameOutline') ? model.nameOutline : false;
  if (typeof nameOutline !== 'boolean') throw new CompositionError('nameOutline', 'type');
  if (!NAME_STYLE_FIELDS.some((key) => Object.hasOwn(model, key))) return null;
  const preset = Object.hasOwn(model, 'namePreset') ? model.namePreset : 'auto';
  const patternChoice = Object.hasOwn(model, 'namePattern') ? model.namePattern : 'preset';
  const font = Object.hasOwn(model, 'nameFont') ? model.nameFont : 'auto';
  if (typeof preset !== 'string' || !Object.hasOwn(TITLE_RECIPES, preset)) throw new CompositionError('namePreset', 'range');
  if (typeof patternChoice !== 'string' || !/^(preset|none|type[1-9])$/.test(patternChoice)) throw new CompositionError('namePattern', 'range');
  if (font !== 'auto' && font !== 'ocg') throw new CompositionError('nameFont', 'range');
  const recipe = TITLE_RECIPES[preset];
  const primary = font === 'ocg' ? 'font:ocg' : recipe.font === 'Arial' ? 'font:arial_bold' : 'font:title';
  const pattern = patternChoice === 'preset' ? recipe.pattern : patternChoice;
  const patternId = pattern === 'none' ? null : `name-pattern:${pattern}`;
  const recipeProvider = preset !== 'auto' || font === 'ocg' || patternId
    ? { ...NAME_RECIPE_PROVIDER } : null;
  const patternBlendMode = pattern === 'type5' ? 'multiply' : pattern === 'type7' ? 'lighter' : 'source-atop';
  const patternOverrideFill = pattern === 'type5' || pattern === 'type7';
  const name = model.name ?? '';
  if (typeof name !== 'string') throw new CompositionError('name', 'type');
  const text = name.replace(/[\t\n\f\r]/g, ' ');
  const fontIds = new Set([primary]);
  const runs = [];
  for (const cluster of titleClusters(text)) {
    // Prefer the actual face. The approved picker uses OCG for the turned A and the
    // Link-rating face for other missing picker symbols; ordinary missing text can use OCG.
    const fallback = cluster === 'Ɐ' ? ['font:ocg']
      : TITLE_PICKER_SYMBOLS.has(cluster) ? ['font:link_rating', 'font:ocg'] : ['font:ocg'];
    const faceId = [primary, ...fallback].find((id) => titleFaceCovers(id, cluster));
    if (!faceId) throw new CompositionError('name', 'unavailable', `No bundled title face for ${cluster}`);
    const face = TITLE_FACES[faceId];
    const size = faceId === 'font:link_rating' && faceId !== primary
      ? Math.round(TITLE_FACES[primary].size * 0.775) : Math.min(face.size, TITLE_FACES[primary].size);
    fontIds.add(faceId);
    const previous = runs.at(-1);
    if (previous?.fontId === faceId && previous.size === size) previous.text += cluster;
    else runs.push({ fontId: faceId, size, text: cluster });
  }
  return { preset, font, primary, pattern, patternId, recipeProvider, patternBlendMode, patternOverrideFill, nameOutline, recipe: { ...recipe }, fontIds: [...fontIds], runs };
}

/**
 * Selected title requirements outside the composition image plan, from the trusted pure plan.
 * The pattern remains an image source. Job and host owners must join these shared sources with
 * image requirements, retain affected copy IDs and use the corresponding checked material loader.
 */
export function selectedTitleSharedSourceEntries(plan) {
  if (!plan) return [];
  const entries = plan.fontIds.map((assetId) => ({ assetId, role: 'name-font', variants: 'shared' }));
  if (plan.recipeProvider) {
    entries.unshift({ assetId: plan.recipeProvider.id, role: 'name-recipes', variants: 'shared' });
  }
  return entries;
}

/** Trusted project expectation from the very same pure selected plan. P04's loader must
 * receive only plan.recipeProvider, whose exact four-key shape remains unchanged.
 */
export function selectedTitleProviderRequirement(plan) {
  if (plan === null) return null;
  if (!isPlainObject(plan) || !hasOwn(plan, 'recipeProvider')) {
    throw new CompositionError('namePreset', 'type', 'Selected title plan is unavailable');
  }
  const descriptor = plan.recipeProvider;
  if (descriptor === null) return null;
  const keys = Object.keys(NAME_RECIPE_PROVIDER);
  if (!exactRecordKeys(descriptor, keys) ||
      !keys.every((key) => descriptor[key] === NAME_RECIPE_PROVIDER[key])) {
    throw new CompositionError('namePreset', 'type', 'Invalid selected provider descriptor');
  }
  return {
    kind: NAME_RECIPE_PROVIDER.kind,
    id: NAME_RECIPE_PROVIDER.id,
    version: NAME_RECIPE_PROVIDER_VERSION,
    files: [{ path: NAME_RECIPE_PROVIDER.path, sha256: NAME_RECIPE_PROVIDER.sha256 }],
  };
}

const BAKED_STAT_FRAMES = new Set([
  'normal', 'effect', 'fusion', 'ritual', 'synchro', 'xyz', 'dark-synchro',
  'token', 'obelisk', 'slifer', 'ra', 'legendary-stats', 'pendulum-normal',
  'pendulum-effect', 'pendulum-fusion', 'pendulum-ritual', 'pendulum-synchro', 'pendulum-xyz',
]);
const STATLESS_AUTO_FRAMES = new Set(['skill', 'token-no-stats', 'legendary']);

export function hasBakedStatLabels(model) {
  return model.frameType === 'link' || (
    (model.frameStyle ?? 'auto') === 'auto' && BAKED_STAT_FRAMES.has(model.frameType)
  );
}

function frameOpacityProtection(model, frameOpacity, regionMode) {
  if (frameOpacity >= 1 || model.frameType === 'link') return null;
  const styled = (model.frameStyle ?? 'auto') !== 'auto';
  const bakedStats = hasBakedStatLabels(model);
  const stockStatless = !styled && STATLESS_AUTO_FRAMES.has(model.frameType);
  // These faces already draw their details separately. A chosen foil or platinum
  // rim uses the existing path. The default rim also needs an independent pass.
  const hasIndependentInk = (styled && model.cardCategory === 'monster') ||
    ['spell', 'trap'].includes(model.cardCategory);
  const needsRimPass = regionMode || (hasIndependentInk && (model.border ?? 'normal') === 'normal');
  if (!bakedStats && !stockStatless && !needsRimPass) return null;
  return {
    frameClip: [28, 28, 757, 1129],
    inkBands: bakedStats ? [[61, 1073, 691, 7], [423, 1081, 259, 28]] : [],
  };
}

/**
 * The ordered draw plan of a model (C05 draw order): which source each pass draws and where.
 * Passes: frame (opacity applies here only), border, Link markers and digit, attribute and label,
 * stars or header icon, then the text passes (no source). Art and C07 layers come before them.
 * A live view uses its actual C07 model.art values; a checked owner passes the
 * independently retained active-mode opacity explicitly.
 * @returns {{ frame: string, donor: { assetId: string, rect: number[] } | null,
 *   markers: { code: string, state: 'on' | 'off', assetId: string, rect: number[] }[],
 *   digit: { assetId: string, rect: number[] } | null, border: string | null,
 *   attribute: { assetId: string, rect: number[], label: string } | null,
 *   stars: { assetId: string, rects: number[][] } | null, spellTrapIcon: string | null,
 *   logo: string | null }}
 */
export function compositionDrawPlan(model, watermark = null,
  frameOpacity = model?.art == null ? 1 : model.art.values?.frameOpacity,
  frameRegionOpacity = model?.art?.values?.frameRegionOpacity,
  backgroundFrame = model?.art?.values?.backgroundFrame) {
  validateCompositionModel(model);
  if (!isOpacity(frameOpacity)) throw new CompositionError('frameOpacity', 'range');
  if (frameRegionOpacity !== undefined && !isFrameRegionOpacity(frameRegionOpacity)) {
    throw new CompositionError('frameRegionOpacity', 'range');
  }
  if (backgroundFrame !== undefined && !isBackgroundFrame(backgroundFrame)) {
    throw new CompositionError('backgroundFrame', 'invalid');
  }
  const planningOpacity = framePlanningOpacity({ frameOpacity, frameRegionOpacity });
  const regionMode = frameRegionOpacity !== undefined && planningOpacity < 1;
  const protectedLink = model.frameType === 'link' && planningOpacity < 1;
  const style = model.frameStyle ?? 'auto';
  const frameProtection = frameOpacityProtection(model, planningOpacity, regionMode);
  const link = protectedLink ? 'layered' : linkDrawMode(model);
  const donorCodes = protectedLink ? null : linkRatingDonorCodes(model);
  const lit = canonicalMarkers(model.linkArrows);
  const hidden = canonicalMarkers(model.hiddenLinkArrows);
  const markers =
    link === 'layered'
      ? LINK_MARKER_ORDER.filter((c) => !hidden.includes(c)).map((code) => {
          const state = lit.includes(code) ? 'on' : 'off';
          const family = protectedLink ? 'link-protected-reference' : 'link';
          return { code, state, assetId: `marker:${family}/${code}/${state}`, rect: [...LINK_MARKER_RECTS[code]] };
        })
      : [];
  const rating = link === 'layered' ? (lit.length === 0 ? 0 : integerOrNull(model.linkRating, 1, 8) ?? lit.length) : null;
  const attribute = String(model.attribute ?? '').toUpperCase();
  const starId = starSourceId(model);
  const icon = SPELL_TRAP_ICON_KEYS.includes(model.spellTrapIcon) ? model.spellTrapIcon : null;
  const frame = protectedLink
    ? style === 'auto' ? 'frame:link/protected-base' : `frame:style/${style}/monster`
    : frameSourceId(model);
  const styledPendulumBackground = model.isPendulum && STYLED_BACKGROUND_FRAME_IDS.includes(backgroundFrame?.frame);
  const pendulumBackground = styledPendulumBackground || backgroundFrame?.frame.startsWith('pendulum-');
  return {
    frame,
    ...(frame.startsWith('frame:style/') ? { styledNameBox: `frame:background/${style}` } : {}),
    ...(model.isPendulum ? { pendulumPanel: PENDULUM_PANEL_SOURCE } : {}),
    ...(backgroundFrame ? { backgroundFrame: {
      frame: `frame:background/${backgroundFrame.frame}`, border: `border:${backgroundFrame.border}`,
      ...(pendulumBackground ? { pendulumSize: model.isPendulum ? model.pendulumSize ?? 'large' : 'large' } : {}),
      ...(styledPendulumBackground ? { body: `border:pendulum-background/${backgroundFrame.frame}` } : {}),
      ...(backgroundFrame.showNameBox ? { showNameBox: true } : {}),
      ...(backgroundFrame.opacity === undefined ? {} : { opacity: backgroundFrame.opacity }),
    } } : {}),
    donor: donorCodes ? { assetId: `frame:link/${donorCodes.join('-')}`, rect: [...LINK_RATING_RECT] } : null,
    markers,
    digit: rating === null ? null : {
      assetId: `icon:${protectedLink ? 'link-rating-glyph' : 'link-rating'}/${rating}`,
      rect: [...LINK_RATING_RECT],
    },
    border: protectedLink || frameProtection ? `border:${model.border ?? 'normal'}`
      : model.border && model.border !== 'normal' ? `border:${model.border}` : null,
    ...(model.border && model.border !== 'normal' ? { effectBorder: `border:effect-${model.border}` } : {}),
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
    // The same accepted C07 opacity must select the source plan before the
    // owner seals material. At opacity one preserve the existing stock plan.
    ...(frameProtection ? { frameProtection } : {}),
    ...(regionMode ? { frameRegions: Object.fromEntries(FRAME_REGIONS.map((region) => [region, frameRegionOpacity[region]])) } : {}),
    ...(protectedLink ? { linkProtection: {
      frameClip: [28, 28, 757, 1129],
      ink: [
        { assetId: 'icon:link-protected/styled-divider', rect: [0, 1070, 813, 20] },
        { assetId: 'icon:link-protected/atk-label', rect: [426, 1080, 82, 30] },
        style === 'auto'
          ? { assetId: 'icon:link-protected/auto-link-label', rect: [598, 1080, 118, 30] }
          : { assetId: 'icon:link-protected/styled-link-label', rect: [600, 1080, 120, 30] },
      ],
    } } : {}),
  };
}

/**
 * The C04 sources a front needs with the part each one is, in requirement order, each once:
 * roles frame, donor, marker, digit, border, attribute, stars, icon (Spell/Trap) and logo. The
 * tile warning and the PDF disclosure name the part from the role.
 * @returns {{ assetId: string, role: string }[]}
 */
export function compositionSourceEntries(model, watermark = null, frameOpacity, frameRegionOpacity, backgroundFrame) {
  const plan = compositionDrawPlan(model, watermark, frameOpacity, frameRegionOpacity, backgroundFrame);
  return compositionImageEntries(plan, selectedTitlePlan(model)?.patternId);
}

export function artworkTrimSourceId(border) {
  return border === 'border:foil' || border === 'border:platinum' ? border.replace(':', ':artwork-') : null;
}

function compositionImageEntries(plan, patternId) {
  const entries = [
    [plan.frame, 'frame'],
    [plan.styledNameBox, 'frame'],
    [plan.pendulumPanel, 'border'],
    [plan.backgroundFrame?.frame, 'frame'],
    [plan.backgroundFrame?.body, 'border'],
    [plan.backgroundFrame?.border, 'border'],
    [artworkTrimSourceId(plan.backgroundFrame?.border), 'border'],
    [plan.donor?.assetId, 'donor'],
    ...plan.markers.map((m) => [m.assetId, 'marker']),
    [plan.digit?.assetId, 'digit'],
    [plan.border, 'border'],
    [artworkTrimSourceId(plan.border), 'border'],
    [plan.effectBorder, 'border'],
    ...(plan.linkProtection?.ink ?? []).map(({ assetId }) => [assetId, 'icon']),
    [plan.attribute?.assetId, 'attribute'],
    [plan.stars?.assetId, 'stars'],
    [plan.spellTrapIcon, 'icon'],
    [plan.logo, 'logo'],
    [patternId, 'name-pattern'],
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
export function compositionSources(model, watermark = null, frameOpacity, frameRegionOpacity, backgroundFrame) {
  return compositionSourceEntries(model, watermark, frameOpacity, frameRegionOpacity, backgroundFrame).map((e) => e.assetId);
}



/** The C05 image and selected-title contribution only, for a checked effective tile. The
 * P02/P04/P06 owner plan must append the complete ordinary face plan before acceptance.
 * The calling operation owns and freezes the returned plan with its exact effective model.
 */
export function compositionAndTitleSources(model, watermark, frameOpacity = 1, frameRegionOpacity, backgroundFrame) {
  const drawPlan = compositionDrawPlan(model, watermark, frameOpacity, frameRegionOpacity, backgroundFrame);
  const titlePlan = selectedTitlePlan(model);
  return {
    drawPlan,
    titlePlan,
    imageEntries: compositionImageEntries(drawPlan, titlePlan?.patternId),
    titleSharedEntries: selectedTitleSharedSourceEntries(titlePlan),
    providerRequirement: selectedTitleProviderRequirement(titlePlan),
  };
}

// Prospective checked generated original inputs. The source owner must establish the exact
// selected entry and accepted generation; these helpers never choose or recover a gallery ID.
const positiveDecimal = (value) => typeof value === 'string' && value.length > 0 &&
  !/[^0-9]/u.test(value) && /[1-9]/u.test(value);
const exactRecordKeys = (value, keys) => isPlainObject(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Reflect.ownKeys(value).length === keys.length && keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  });

/** From an already accepted source selection, before display or Skill suppression. */
export function generatedSourcePrintedOriginal(selection) {
  if (exactRecordKeys(selection, ['state']) && selection.state === 'absent') {
    return Object.freeze({ state: 'absent' });
  }
  if (!exactRecordKeys(selection, ['state', 'id']) || selection.state !== 'selected-id') {
    throw new TypeError('Original source selection is unavailable');
  }
  const id = selection.id;
  if (typeof id === 'number' && (!Number.isSafeInteger(id) || id <= 0)) {
    throw new TypeError('Original source ID is not a positive safe integer');
  }
  const digits = typeof id === 'number' ? String(id) : id;
  if (!positiveDecimal(digits)) throw new TypeError('Original source ID is not positive decimal');
  return Object.freeze({ state: 'digits', digits: digits.padStart(8, '0') });
}

/** Validate/copy the retained exact typed record. Malformed input is never repaired. */
export function checkedSourcePrintedOriginal(value) {
  if (exactRecordKeys(value, ['state']) && value.state === 'absent') {
    return Object.freeze({ state: 'absent' });
  }
  if (exactRecordKeys(value, ['state', 'digits']) && value.state === 'digits' &&
      positiveDecimal(value.digits) && value.digits.length >= 8) {
    return Object.freeze({ state: 'digits', digits: value.digits });
  }
  throw new TypeError('Original printed fact is unavailable or invalid');
}

/** Generated print baseline, with no display/group choice applied. The ordinary original is
 * a separately verified P02/C01/C02 input for catalog origins, using their approved rules.
 * Its semantic validation remains at that owner boundary. No source lookup occurs here.
 */
export function checkedPrintedBaseline({ projectVersion, kind, sourceId, canonicalId, artworkId,
  settingsRow, ordinaryOriginal, language }) {
  const sourced = kind === 'custom' && typeof sourceId === 'string' && sourceId.trim() !== '';
  if (!['catalog', 'catalogToken', 'custom', 'blankMonsterToken', 'blankNonMonsterToken'].includes(kind) ||
      (!sourced && sourceId !== null)) {
    throw new TypeError('Original source provenance is unavailable or invalid');
  }
  const hasSourceFact = projectVersion === 2 || projectVersion === 3;
  const keys = projectVersion === 1 ? ['tileId', 'setNumber']
    : hasSourceFact ? ['tileId', 'setNumber', 'sourcePrintedOriginal'] : null;
  if (projectVersion === 3) keys.push('unresolvedCatalogSource');
  if (!keys || !exactRecordKeys(settingsRow, keys)) throw new TypeError('Original settings row is invalid');
  const number = settingsRow.setNumber;
  if (number !== null && (!Number.isSafeInteger(number) || number <= 0)) {
    throw new TypeError('Original set number is unavailable or invalid');
  }
  if (projectVersion === 3) {
    const fact = settingsRow.unresolvedCatalogSource;
    const catalogId = (id) => positiveDecimal(id) && id[0] !== '0';
    if (kind === 'catalog' && canonicalId === null && catalogId(artworkId)) {
      if (settingsRow.sourcePrintedOriginal !== null || number === null ||
          !exactRecordKeys(fact, ['serviceCardId', 'textSourceCardId', 'printedOriginal']) ||
          !catalogId(fact.serviceCardId) || !catalogId(fact.textSourceCardId)) {
        throw new TypeError('Archived unresolved original is unavailable or invalid');
      }
      const printed = checkedSourcePrintedOriginal(fact.printedOriginal);
      // The selected ID only checks the independently retained printed fact;
      // it cannot supply the fact when the archive has no such provenance.
      if (printed.state !== 'digits' || printed.digits !== artworkId.padStart(8, '0') ||
          (ordinaryOriginal !== undefined && ordinaryOriginal !== printed.digits)) {
        throw new TypeError('Archived unresolved printed original disagrees');
      }
      return { passcode: printed.digits, setCode: formatSetCode(number, language) };
    }
    if (fact !== null || (['catalog', 'catalogToken'].includes(kind) &&
        (!catalogId(canonicalId) || (artworkId !== null && !catalogId(artworkId))))) {
      throw new TypeError('Archived unresolved original is not applicable or unavailable');
    }
  }
  let passcode;
  if (sourced) {
    if (!hasSourceFact) throw new TypeError('Legacy sourced original cannot be recovered');
    const fact = checkedSourcePrintedOriginal(settingsRow.sourcePrintedOriginal);
    passcode = fact.state === 'absent' ? '' : fact.digits;
  } else {
    if (hasSourceFact && settingsRow.sourcePrintedOriginal !== null) {
      throw new TypeError('Original printed fact is not applicable to this origin');
    }
    if (kind === 'catalog' || kind === 'catalogToken') {
      if (typeof ordinaryOriginal !== 'string') throw new TypeError('Ordinary original is unavailable');
      passcode = ordinaryOriginal;
    } else {
      if (ordinaryOriginal !== '') throw new TypeError('Local original absence is not established');
      passcode = '';
    }
  }
  return { passcode, setCode: number === null ? '' : formatSetCode(number, language) };
}

function checkedCodeSource(group, global) {
  const choice = group.choice === 'inherit' ? global : group;
  if (choice.choice === 'original' || choice.choice === 'hidden' ||
      (choice.choice === 'custom' && typeof choice.custom === 'string')) return choice;
  throw new TypeError('Invalid checked printed choice');
}

function checkedCodeChoice(original, group, global) {
  const choice = checkedCodeSource(group, global);
  switch (choice.choice) {
    case 'original': return original;
    case 'hidden': return '';
    case 'custom': return choice.custom;
  }
}

function checkSavedDisplayRows({ compositionRow, textRow, typographyRow, groupSettings }) {
  const group = compositionRow.editGroupId;
  if (textRow.editGroupId !== group || typographyRow.editGroupId !== group || groupSettings.editGroupId !== group) {
    throw new TypeError('Checked group inputs disagree');
  }
  const issues = validateCompositionRow(compositionRow);
  if (issues.length) throw new CompositionError(issues[0].field, issues[0].reason);
}

function projectSavedDisplay({ compositionRow, textRow, typographyRow, globalEdition,
  settings, groupSettings, language, magicWording }, original) {
  const options = { lang: language, magicWording };
  const literalBase = textRow.literal?.base ?? { name: '', typeLine: '' };
  const base = {
    name: literalBase.name,
    typeLine: literalBase.typeLine,
    ...baseTextOf(textRow),
    ...(original === undefined ? {} : { ...original, artworkUrl: '', artworkFallbackUrl: '' }),
  };
  applyComposition(base, compositionRow.base, {}, options);
  const effective = effectiveTextOf(textRow);
  const model = { ...base, ...literalTextOf(textRow), desc: effective.desc, pendDesc: effective.pendDesc };
  applyComposition(model, compositionRow.base, compositionRow.overrides, options);
  // C08 remains its own validated owner row; do not store these in C05 composition.
  for (const key of NAME_STYLE_FIELDS) {
    if (Object.hasOwn(typographyRow, key)) model[key] = typographyRow[key];
  }
  for (const key of ['pendulumSize',
    'descSyntax', 'pendDescSyntax', 'descShrink', 'pendDescShrink']) {
    model[key] = typographyRow[key];
  }
  model.nameOutline = typographyRow.nameOutline ?? false;
  const editionPlan = resolveEdition(typographyRow.edition, globalEdition);
  model.edition = editionPlan.text;
  model.editionIsCustom = editionPlan.isCustom;
  if (original !== undefined) {
    model.passcode = checkedCodeChoice(original.passcode, groupSettings.passcode, settings.passcode);
    model.setCode = checkedCodeChoice(original.setCode, groupSettings.setCode, settings.setCode);
  }
  const watermarkChoice = groupSettings.watermarkText;
  switch (watermarkChoice.choice) {
    case 'inherit': model.watermarkText = settings.watermark.text; break;
    case 'hidden': model.watermarkText = ''; break;
    case 'custom': model.watermarkText = watermarkChoice.custom; break;
    default: throw new TypeError('Invalid checked watermark choice');
  }
  // Skill suppression occurs at paint. Preserve underlying generated values for Reset.
  return { base, model, editionPlan, textFrom: effective.from };
}

/** Project a fresh logical base/model from already validated, coherently joined owner rows.
 * P13/P02 validate the complete graph, context and typed choices first; this function is not
 * the archive validator. It performs no source lookup, attachment URL work or material load.
 * The result is for owner planning only until checked art, ordinary plan and renderer binding.
 */
export function checkedFrontProjection(input) {
  const { printed, textRow, language } = input;
  checkSavedDisplayRows(input);
  const original = checkedPrintedBaseline({ ...printed, language });
  if (printed.projectVersion === 3 && printed.settingsRow.unresolvedCatalogSource !== null &&
      (textRow.history !== null || textRow.requestedLocale !== language ||
        !['desc', 'pendDesc'].every((key) => typeof textRow.current?.[key] === 'string') ||
        !['name', 'typeLine'].every((key) => typeof textRow.literal?.base?.[key] === 'string'))) {
    throw new TypeError('Archived unresolved text source is unavailable or invalid');
  }
  return projectSavedDisplay(input, original);
}

// Prospective checked ordinary projection. Raw checked model and source records are retained;
// these are display spans and geometry for the same selected plan, not new durable fields.
// Structural whitespace follows ECMAScript trim; effect whitespace follows C08 Unicode White_Space.
const ORDINARY_EDGE_SPACE = /^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/gu;
const ORDINARY_WORD_SPACE = /[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+/u;
const ordinaryTrim = (text) => text.replace(ORDINARY_EDGE_SPACE, '');
const ordinaryScalarString = (text) => typeof text === 'string' && !/[\uD800-\uDFFF]/u.test(text);
const ordinarySingleLine = (text) => text.replace(/[\t\n\f\r]/g, ' ');

function checkedEditionParts(model, plan) {
  if (!exactRecordKeys(plan, ['choice', 'text', 'isCustom', 'stretch', 'parts']) ||
      !ordinaryScalarString(plan.text) || typeof plan.isCustom !== 'boolean' ||
      plan.text !== model.edition || plan.isCustom !== model.editionIsCustom || !Array.isArray(plan.parts)) {
    throw new CompositionError('edition', 'type', 'Missing or mismatched checked edition plan');
  }
  const expected = resolveEdition({ choice: plan.choice, custom: plan.isCustom ? plan.text : '' },
    { choice: 'none', custom: '' });
  if (expected.choice !== plan.choice || expected.text !== plan.text || expected.isCustom !== plan.isCustom ||
      expected.stretch !== plan.stretch || expected.parts.length !== plan.parts.length ||
      expected.parts.some((part, index) => !exactRecordKeys(plan.parts[index], ['text', 'font', 'size', 'rise']) ||
        Object.keys(part).some((key) => part[key] !== plan.parts[index][key]))) {
    throw new CompositionError('edition', 'type', 'Mismatched checked edition parts');
  }
  return expected.parts;
}

/** Ordered active measured/painted ordinary roles for one normalized checked front.
 * drawPlan/titlePlan must be from that exact immutable model. Entry input has EXACTLY
 * the five P06 planOrdinaryRole keys. Field/part/ordinal and geometry are separate P05 data.
 */
export function projectOrdinaryRoles(model, watermark, editionPlan, drawPlan, titlePlan) {
  return buildOrdinaryRoles(model, watermark, editionPlan, drawPlan, titlePlan).roles;
}

function buildOrdinaryRoles(model, watermark, editionPlan, drawPlan, titlePlan, savedFooter = null) {
  validateCompositionModel(model);
  const printedFields = savedFooter === null ? ['passcode', 'setCode'] : [];
  for (const key of ['name', 'typeLine', 'desc', 'pendDesc', ...printedFields, 'edition', 'watermarkText']) {
    if (!hasOwn(model, key) || !ordinaryScalarString(model[key])) throw new CompositionError(key, 'type');
  }
  for (const key of ['isPendulum', 'isNormalMonster', 'editionIsCustom', 'descSyntax', 'pendDescSyntax',
    'descShrink', 'pendDescShrink']) {
    if (!hasOwn(model, key) || typeof model[key] !== 'boolean') throw new CompositionError(key, 'type');
  }
  if (!FRAME_STYLE_KEYS.includes(model.frameStyle) || !hasOwn(PENDULUM_SIZE_OFFSETS, model.pendulumSize)) {
    throw new CompositionError('model', 'type', 'Checked display choices unavailable');
  }
  for (const key of ['atk', 'def']) {
    if (!hasOwn(model, key) || (model[key] !== null && !ordinaryScalarString(model[key]))) {
      throw new CompositionError(key, 'type');
    }
  }
  for (const key of ['pendScaleLeft', 'pendScaleRight']) {
    if (!hasOwn(model, key) || validateCompositionValue(key, model[key])) throw new CompositionError(key, 'type');
  }
  if (!isPlainObject(watermark) || !['none', 'bottom', 'diagonal'].includes(watermark.mode) ||
      !isPlainObject(drawPlan) || !hasOwn(drawPlan, 'attribute') || !hasOwn(drawPlan, 'spellTrapIcon') ||
      (drawPlan.spellTrapIcon !== null && typeof drawPlan.spellTrapIcon !== 'string') ||
      (titlePlan !== null && (!isPlainObject(titlePlan) || !hasOwn(titlePlan, 'recipeProvider')))) {
    throw new CompositionError('model', 'type', 'Missing checked draw/title/watermark plan');
  }
  const parts = checkedEditionParts(model, editionPlan);
  const roles = [];
  const unavailableFooterSlots = [];
  const add = (role, field, part, text, geometry, { syntax = false, italic = false, metricFontIds = [] } = {}) => {
    roles.push({ ordinal: roles.length, field, part, input: { role, text, syntax, italic, metricFontIds }, geometry });
  };
  const literal = (role, field, part, text, geometry, metricFontIds = []) => {
    const displayed = ordinarySingleLine(text);
    if (displayed !== '') add(role, field, part, displayed, geometry, { metricFontIds });
  };
  const fixed = (x, y, size, anchor, maxWidth = null, smallCapsRatio = null) =>
    ({ kind: 'literal', x, y, size, anchor, maxWidth, smallCapsRatio, baselineRule: 'fixed' });
  const effect = (key, rect, minSize, maxSize, italic) => {
    const text = model[key];
    const syntax = model[`${key}Syntax`];
    const shrink = model[`${key}Shrink`];
    const parsed = parseEffectText(text, { syntax, italic });
    // C08 measures each nonempty grouped span before any trailing row is dropped. Empty
    // ungrouped rows only consume vertical height and never call the metric adapter.
    const measures = parsed.lines.some((line) => line.grouped ? line.text !== '' : !/^\p{White_Space}*$/u.test(line.text));
    const baselineFontId = italic ? 'font:lore_italic' : 'font:effect';
    const [x, y, width, maxHeight] = rect;
    add(key, key, 0, text, { kind: 'effect', x, y, width, maxHeight, minSize, maxSize, shrink,
      baselineRule: 'row-ascent', baselineFontId }, { syntax, italic, metricFontIds: measures ? [baselineFontId] : [] });
  };

  // Attribute and header precede Pendulum and ordinary text in both paint paths.
  if (drawPlan.attribute !== null) {
    const baked = PRELETTERED_ATTRIBUTE_KEYS.includes(model.attribute);
    const label = baked ? '' : model.attributeLabel;
    // Checked C05 supplies the generated uppercase localized label. The native draw plan
    // has no label member; both projectors consume this same model value, not a fallback.
    if (!ordinaryScalarString(label) || (!baked && label === '') || label !== ordinaryTrim(label) ||
        label !== label.toUpperCase() || drawPlan.attribute.label !== label) {
      throw new CompositionError('attributeLabel', 'type');
    }
    literal('attributeLabel', 'attributeLabel', 0, label,
      { ...fixed(718.5, 67, 12, 'center-middle', 80), baselineRule: 'middle-primary' }, ['font:attribute']);
  }
  if (model.cardCategory === 'spell' || model.cardCategory === 'trap') {
    // Strip one structural wrapper at each edge, not arbitrary repeated brackets. Split
    // words with the same explicit whitespace in both languages. Brackets/word gaps are
    // geometry, never synthetic literal spaces inserted into the raw type line.
    const words = ordinaryTrim(ordinarySingleLine(model.typeLine)).replace(/^\[|\]$/g, '')
      .split(ORDINARY_WORD_SPACE).filter((word) => word !== '');
    if (words.length || drawPlan.spellTrapIcon !== null) {
      const shared = { kind: 'header', leftX: 80, rightX: 733, y: 184, size: 40, smallCapsRatio: 0.785,
        tracking: 1, wordGap: 16, bracketGap: 8, iconId: drawPlan.spellTrapIcon, iconSize: 42,
        iconGap: 6, closingGap: 3, iconY: 151, baselineRule: 'fixed' };
      literal('spellTrapHeader', 'typeLine', 0, '[', { ...shared, partKind: 'open' });
      words.forEach((word, i) => literal('spellTrapHeader', 'typeLine', i + 1, word, { ...shared, partKind: 'word' }));
      literal('spellTrapHeader', 'typeLine', words.length + 1, ']', { ...shared, partKind: 'close' });
    }
  }
  if (model.isPendulum) {
    const { scaleBaselineY, scaleCenters, pendDesc } = pendulumGeometry(model.pendulumSize, model.frameStyle);
    if (model.pendScaleLeft !== null) literal('pendScaleLeft', 'pendScaleLeft', 0, String(model.pendScaleLeft),
      fixed(scaleCenters[0], scaleBaselineY, PENDULUM_SCALE_FONT_SIZE, 'center-baseline'));
    if (model.pendScaleRight !== null) literal('pendScaleRight', 'pendScaleRight', 0, String(model.pendScaleRight),
      fixed(scaleCenters[1], scaleBaselineY, PENDULUM_SCALE_FONT_SIZE, 'center-baseline'));
    effect('pendDesc', pendDesc, 11, 21, false);
  }
  if (titlePlan === null) literal('legacyTitle', 'name', 0, model.name, fixed(60, 114, 80, 'left-baseline', 618, 0.76));
  const printedType = (model.cardCategory === 'monster' || model.cardCategory === 'skill') && ordinaryTrim(model.typeLine) !== '';
  const boxTop = model.isPendulum ? 899 : 893;
  if (printedType) literal('typeLine', 'typeLine', 0, model.typeLine,
    fixed(62, boxTop + 23, 30, 'left-baseline', 689, 0.785));
  const height = model.cardCategory === 'monster' ? (model.isPendulum ? 160 : 166) : 218;
  effect('desc', [62, boxTop + (printedType ? 33 : 0), 689, height - (printedType ? 33 : 0)],
    13, 25, model.isNormalMonster);

  const isLink = model.frameType === 'link';
  if (model.cardCategory === 'monster') {
    const styled = model.frameStyle !== 'auto';
    if (styled && !isLink && model.frameType !== 'legendary') {
      literal('statLabel', 'atk', 0, 'ATK/', fixed(506, 1106, 30, 'right-baseline'));
      literal('statLabel', 'def', 0, 'DEF/', fixed(672, 1106, 30, 'right-baseline'));
    }
    if (model.atk !== null) literal('statValue', 'atk', 1, model.atk,
      fixed(510, 1106, 30, 'left-baseline', styled ? (isLink ? 84 : 75) : null));
    if (model.def !== null) literal('statValue', 'def', 1, model.def,
      fixed(676, 1106, 30, 'left-baseline', styled ? 68 : null));
  }

  const edition = (bottom) => {
    const x = bottom ? 44 : (isLink ? 150 : 85);
    const y = bottom ? 1150 : 872;
    const maxWidth = bottom ? 240 : (isLink ? 205 : 300);
    parts.forEach((part, i) => literal(part.font === 'edition_wide' ? 'editionWide' : 'edition', 'edition', i, part.text,
      { kind: 'edition', x, y, size: part.size, rise: part.rise, stretch: editionPlan.stretch,
        maxWidth, bottomFlow: bottom, baselineRule: 'fixed' }));
  };
  const footer = (field, geometry) => {
    if (savedFooter === null) {
      literal(field, field, 0, model[field], geometry);
    } else if (savedFooter[field].state === 'literal') {
      literal(field, field, 0, savedFooter[field].text, geometry);
    } else if (savedFooter[field].state === 'unavailable') {
      unavailableFooterSlots.push(roles.length);
    }
  };
  if (model.cardCategory !== 'skill') footer('passcode',
    { ...fixed(44, 1150, 23, 'left-baseline', model.isPendulum ? 150 : 240), bottomFlow: true, gapAfter: 24 });
  if (model.isPendulum) edition(true);
  footer('setCode', model.isPendulum ? fixed(66, 1106, 22, 'left-baseline', 300)
    : fixed(isLink ? 664 : 728, 872, 22, 'right-baseline', isLink ? 209 : 300));
  if (!model.isPendulum) edition(false);
  if (watermark.mode === 'bottom') literal('bottomWatermark', 'watermarkText', 0, model.watermarkText,
    { ...fixed(772, 1150, 19, 'right-baseline', 460), limitFromBottomRow: true });
  else if (watermark.mode === 'diagonal') literal('diagonalWatermark', 'watermarkText', 0, model.watermarkText,
    { ...fixed(406.5, 525, 34, 'center-middle', 680), baselineRule: 'middle-primary', angle: -35 }, ['font:type_bold']);
  return { roles, unavailableFooterSlots };
}

function ordinaryFaceIdentityMatches(face, fontId) {
  return exactRecordKeys(face, ['fontId', 'version', 'path', 'sha256']) && face.fontId === fontId &&
    typeof face.version === 'string' && Boolean(face.version) && typeof face.path === 'string' && Boolean(face.path) &&
    typeof face.sha256 === 'string' && face.sha256.length === 64 && !/[^0-9a-f]/.test(face.sha256);
}

function sameOrdinaryFace(a, b) {
  return a.fontId === b.fontId && a.version === b.version && a.path === b.path && a.sha256 === b.sha256;
}

/** Exact five-key role inputs pass to the reviewed pure P06 selector. No policy or fallback
 * selector is invented by P05. The caller supplies the separately approved P06 function and
 * immutable independently governed face policy. No loader or metric call is made here.
 */
export function planOrdinaryProjection(roles, policy, planOrdinaryRoles) {
  if (!Array.isArray(roles) || typeof planOrdinaryRoles !== 'function') throw new TypeError('Ordinary selector unavailable');
  const plan = planOrdinaryRoles(roles.map((row) => row.input), policy);
  if (!isPlainObject(plan) || !Array.isArray(plan.roles) || plan.roles.length !== roles.length ||
      !Array.isArray(plan.faces) || plan.policyRevision !== policy.revision) throw new TypeError('Incomplete ordinary plan');
  const required = new Map();
  for (const [index, row] of roles.entries()) {
    const selected = plan.roles[index];
    if (row.ordinal !== index || !selected || !Array.isArray(selected.faces) || !Array.isArray(selected.clusters) ||
        selected.role !== row.input.role || selected.text !== row.input.text || selected.syntax !== row.input.syntax ||
        selected.italic !== row.input.italic || JSON.stringify(selected.metricFontIds) !== JSON.stringify(row.input.metricFontIds) ||
        selected.policyRevision !== plan.policyRevision) throw new TypeError('Mismatched ordinary role plan');
    // Every planned metric and every actually chosen cluster face must appear once, in
    // deterministic encounter order. Reject a partial or overbroad selector face list.
    const expectedIds = [...new Set([...row.input.metricFontIds, ...selected.clusters.map((cluster) => cluster.fontId)])];
    if (expectedIds.length !== selected.faces.length ||
        selected.faces.some((face, i) => !ordinaryFaceIdentityMatches(face, expectedIds[i]))) {
      throw new TypeError('Incomplete or invalid ordinary role face list');
    }
    for (const face of selected.faces) {
      const prior = required.get(face.fontId);
      if (prior && !sameOrdinaryFace(prior.identity, face)) throw new TypeError('Conflicting ordinary face identity');
      if (prior) prior.roleIndices.push(index);
      else required.set(face.fontId, { assetId: face.fontId, variants: 'shared', identity: { ...face }, roleIndices: [index] });
    }
  }
  const sourceEntries = [...required.values()];
  if (sourceEntries.length !== plan.faces.length ||
      sourceEntries.some((entry, i) => !sameOrdinaryFace(entry.identity, plan.faces[i]))) {
    throw new TypeError('Mismatched ordinary face closure');
  }
  return { roles, plan, sourceEntries };
}


// Resolve paint treatment from the verified selection. Special effect styles
// are owned by the installed policy, including the exact decomposed accent.
export function ordinaryPaintStrokeRadius(cluster, role, policy) {
  if (cluster.fontId !== cluster.primaryId) return null;
  if (cluster.styleId === 'intrinsic' && !cluster.bold && cluster.paintText === cluster.text) return 0;
  if (policy !== ordinaryFacePolicy || policy.revision !== 'p06-ordinary-face-policy-v5' ||
      cluster.role !== role ||
      !Number.isSafeInteger(cluster.start) || !Number.isSafeInteger(cluster.end) ||
      cluster.start < 0) return null;
  if (cluster.styleId === SMALL_CAPS_ACCENT_STYLE) {
    const paint = ordinarySmallCapsAccentPaint(role, cluster.text);
    return paint !== null && cluster.paintText === paint && cluster.end - cluster.start === 1 &&
      cluster.bold === false && cluster.italic === false ? 0 : null;
  }
  if (!['desc', 'pendDesc'].includes(role)) return null;
  if (cluster.styleId === 'intrinsic' && cluster.bold === false && cluster.italic === false &&
      cluster.fontId === 'font:effect' && cluster.text === 'e\u0301' && cluster.paintText === 'é' &&
      cluster.end - cluster.start === 2) return 0;
  if (cluster.styleId === 'effect-bold-stroke-1px' && cluster.bold === true &&
      typeof cluster.italic === 'boolean' && cluster.fontId === (cluster.italic ? 'font:lore_italic' : 'font:effect') &&
      cluster.paintText === cluster.text && Array.from(cluster.text).length === 1 &&
      cluster.end - cluster.start === 1) return 1;
  return null;
}

function planCheckedOrdinaryRoles(roles, policy) {
  const ordinary = planOrdinaryProjection(roles, policy, planOrdinaryRoles);
  for (const [roleIndex, row] of roles.entries()) {
    const smallCaps = row.geometry.smallCapsRatio != null;
    for (const cluster of ordinary.plan.roles[roleIndex].clusters) {
      if (ordinaryPaintStrokeRadius(cluster, row.input.role, policy) === null ||
          (smallCaps && !/^[\x20-\x7e]+$/u.test(cluster.text) &&
            !(policy === ordinaryFacePolicy && smallCapsAccentCapital(cluster.text) !== null))) {
        throw new OrdinaryTextUnavailable(row.input.role, 'unsupported-paint-style', {
          start: cluster.start, end: cluster.end, fontId: cluster.fontId, roleIndex,
        });
      }
    }
    Object.freeze(row.input.metricFontIds);
    Object.freeze(row.input);
    Object.freeze(row.geometry);
    Object.freeze(row);
  }
  for (const entry of ordinary.sourceEntries) {
    Object.freeze(entry.identity);
    Object.freeze(entry.roleIndices);
    Object.freeze(entry);
  }
  Object.freeze(ordinary.roles);
  Object.freeze(ordinary.sourceEntries);
  return Object.freeze(ordinary);
}

/** Pure checked front contributions from one actual effective model. The installed P06
 * selector supplies independently reviewed primary-face coverage and styles.
 * The checked renderer measures each accepted style before using the same run to paint.
 * The independent C07 attachment/back/data closure and paint authority belong to the owner.
 */
export function planCheckedOrdinaryFront(model, watermark, editionPlan, policy, frameOpacity = 1, frameRegionOpacity, backgroundFrame) {
  const front = compositionAndTitleSources(model, watermark, frameOpacity, frameRegionOpacity, backgroundFrame);
  const roles = projectOrdinaryRoles(model, watermark, editionPlan, front.drawPlan, front.titlePlan);
  return { front, ordinary: planCheckedOrdinaryRoles(roles, policy) };
}

function savedFooterChoice(field, group, global, hasOriginal) {
  const choice = checkedCodeSource(group, global);
  if (choice.choice === 'original') {
    return { choice: 'original', state: hasOriginal ? 'unavailable' : 'absent' };
  }
  if (choice.choice === 'hidden') return { choice: 'hidden', state: 'hidden' };
  if (!ordinaryScalarString(choice.custom)) throw new CompositionError(field, 'type');
  return { choice: 'custom', state: 'literal', text: choice.custom };
}

function savedEditorOrdinaryFaces(ordinary, unavailableFooterSlots) {
  if (!unavailableFooterSlots.length) return ordinary.plan.faces;
  const fontId = 'font:small_print';
  const footerFace = ordinaryFacePolicy.identity(fontId);
  if (!ordinaryFaceIdentityMatches(footerFace, fontId)) {
    throw new OrdinaryTextUnavailable('ordinary', 'unknown-face-identity', { fontId });
  }
  const footerSlots = new Set(unavailableFooterSlots);
  const required = new Map();
  const add = (face) => {
    const prior = required.get(face.fontId);
    if (prior && !sameOrdinaryFace(prior, face)) {
      throw new OrdinaryTextUnavailable('ordinary', 'conflicting-face-identity', { fontId: face.fontId });
    }
    if (!prior) required.set(face.fontId, face);
  };
  for (const [index, role] of ordinary.plan.roles.entries()) {
    if (footerSlots.has(index)) add(footerFace);
    for (const face of role.faces) add(face);
  }
  if (footerSlots.has(ordinary.plan.roles.length)) add(footerFace);
  return Object.freeze([...required.values()]);
}

/** Derive requirements for a saved catalog editor row already associated by the checked host.
 * The caller supplies the actual joined rows, active C07 opacity and typed unavailable state.
 * This description grants only resource requirements. The host separately binds staged custody.
 */
export function planCheckedSavedEditor(input) {
  const { printedSource, tileSettings, frameOpacity, frameRegionOpacity, backgroundFrame, settings, groupSettings } = input;
  if (!exactRecordKeys(printedSource, ['state', 'reason']) || printedSource.state !== 'unavailable' ||
      printedSource.reason !== 'original-unavailable' || tileSettings?.sourcePrintedOriginal != null ||
      tileSettings?.unresolvedCatalogSource != null) {
    throw new TypeError('Invalid saved editor printed source');
  }
  const setNumber = tileSettings?.setNumber;
  if (setNumber !== null && (!Number.isSafeInteger(setNumber) || setNumber <= 0)) {
    throw new TypeError('Original set number is unavailable or invalid');
  }
  if (!isOpacity(frameOpacity)) throw new CompositionError('frameOpacity', 'range');
  checkSavedDisplayRows(input);
  const savedDisplay = projectSavedDisplay(input);
  const { model, editionPlan } = savedDisplay;
  // For this eligible catalog row the Original passcode has a font dependency without digits.
  // The saved set-number presence determines the distinct Original set-code dependency.
  const footer = {
    passcode: savedFooterChoice('passcode', groupSettings.passcode, settings.passcode, true),
    setCode: savedFooterChoice('setCode', groupSettings.setCode, settings.setCode, setNumber !== null),
  };
  const { drawPlan, titlePlan, imageEntries, providerRequirement } =
    compositionAndTitleSources(model, settings.watermark, frameOpacity, frameRegionOpacity, backgroundFrame);
  const { roles, unavailableFooterSlots } =
    buildOrdinaryRoles(model, settings.watermark, editionPlan, drawPlan, titlePlan, footer);
  const ordinary = planCheckedOrdinaryRoles(roles, ordinaryFacePolicy);
  return {
    kind: 'saved-editor',
    printedSource: { state: printedSource.state, reason: printedSource.reason },
    savedDisplay: { ...savedDisplay, footer },
    requirements: {
      imageEntries, providerRequirement, titleFontIds: titlePlan?.fontIds ?? [],
      ordinaryFaces: savedEditorOrdinaryFaces(ordinary, unavailableFooterSlots),
    },
  };
}
