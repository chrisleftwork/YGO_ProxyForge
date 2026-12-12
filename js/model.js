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

