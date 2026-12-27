/**
 * Custom cards the user makes from a card type (no decklist entry, no API data). The card data
 * holds an id no real card has and the card type. A custom card is mapped from that type's
 * defaults, so the fields the user did not edit follow the language and the Spell wording; its
 * edits are stored like any card's, as the fields that differ from those defaults. A custom card
 * made from another card (⧉ on its tile) also holds that card's artworks, if it has any, and a
 * copy of a real card holds that card's id as `sourceId`.
 */

import { checkedPrintedBaseline, generatedTypeLine, mapYgoProToRenderModel } from './model.js';
import { t, translateRace, translateSubtype, getSpellTrapHeader } from './i18n.js';
import { NON_MONSTER_TOKEN_FIELDS, getBlankTokenArtworkUrl, getTokenName } from './blank_token.js';

const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Ut et massa mi. Aliquam in hendrerit urna.';

// Card data every type starts from; the mapper leaves out what a type does not print
const DEFAULT_CARD = {
  id: 0,
  name: 'Lorem ipsum',
  desc: LOREM,
  race: 'Dragon',
  attribute: 'DARK',
  level: 4,
  atk: 1000,
  def: 1000,
};

const PENDULUM_CARD = { scale: 4, pend_desc: LOREM, monster_desc: LOREM };
const GOD_CARD = { type: 'Effect Monster', race: 'Divine-Beast', attribute: 'DIVINE', level: 10, atk: 4000, def: 4000 };

// Card creator names, from words the app already translates
const subtype = (word) => (lang) => translateSubtype(word, lang);
const pendulum = (word) => (lang) => `${translateSubtype('Pendulum', lang)} ${translateSubtype(word, lang)}`;

/**
 * Every card type, in the card creator's order: `label` names it there (from the language),
 * `card` is what the mapper gets on top of DEFAULT_CARD (its `type` also picks the frame), `model`
 * what the type prints differently from what the mapper makes of it (an object, or a function of
 * the language).
 */
export const CUSTOM_CARD_TYPES = {
  normal: { label: subtype('Normal'), card: { type: 'Normal Monster' } },
  effect: { label: subtype('Effect'), card: { type: 'Effect Monster' } },
  ritual: { label: subtype('Ritual'), card: { type: 'Ritual Effect Monster' } },
  fusion: { label: subtype('Fusion'), card: { type: 'Fusion Effect Monster' } },
  synchro: { label: subtype('Synchro'), card: { type: 'Synchro Effect Monster' } },
  'dark-synchro': {
    label: () => 'Dark Synchro',
    card: { type: 'Synchro Effect Monster' },
    model: (lang) => ({
      frameType: 'dark-synchro',
      typeLine: `[${translateRace('Dragon', lang)} / Dark Synchro / ${translateSubtype('Effect', lang)}]`,
      levelSide: 'left',
    }),
  },
  xyz: { label: subtype('Xyz'), card: { type: 'XYZ Effect Monster' } },
  link: {
    label: subtype('Link'),
    card: { type: 'Link Effect Monster', linkmarkers: ['Bottom-Left', 'Bottom-Right'] },
  },
  'pendulum-normal': { label: pendulum('Normal'), card: { type: 'Pendulum Normal Monster', ...PENDULUM_CARD } },
  'pendulum-effect': { label: pendulum('Effect'), card: { type: 'Pendulum Effect Monster', ...PENDULUM_CARD } },
  'pendulum-ritual': {
    label: pendulum('Ritual'),
    card: { type: 'Pendulum Ritual Effect Monster', ...PENDULUM_CARD },
  },
  'pendulum-fusion': {
    label: pendulum('Fusion'),
    card: { type: 'Pendulum Fusion Effect Monster', ...PENDULUM_CARD },
  },
  'pendulum-synchro': {
    label: pendulum('Synchro'),
    card: { type: 'Pendulum Synchro Effect Monster', ...PENDULUM_CARD },
  },
  'pendulum-xyz': { label: pendulum('Xyz'), card: { type: 'XYZ Pendulum Effect Monster', ...PENDULUM_CARD } },
  spell: { label: (lang) => getSpellTrapHeader('spell', lang), card: { type: 'Spell Card' } },
  trap: { label: (lang) => getSpellTrapHeader('trap', lang), card: { type: 'Trap Card' } },
  token: {
    label: getTokenName,
    card: { type: 'Token' },
    model: (lang) => ({ typeLine: `[${getTokenName(lang)}]` }),
  },
  'token-no-stats': {
    label: (lang) => t(lang, 'customTypeNonMonsterToken'),
    card: { type: 'Token' },
    model: NON_MONSTER_TOKEN_FIELDS,
  },
  // No character: the type line is "[Skill]"
  skill: { label: subtype('Skill'), card: { type: 'Skill Card', race: '' } },
  legendary: {
    label: (lang) => t(lang, 'customTypeLegendary'),
    card: { type: 'Effect Monster' },
    model: { frameType: 'legendary', atk: null, def: null },
  },
  // No label: the creator shows it as Legendary with its ATK and DEF box ticked
  'legendary-stats': { card: { type: 'Effect Monster' }, model: { frameType: 'legendary-stats' } },
  obelisk: { label: () => 'Obelisk', card: GOD_CARD, model: { frameType: 'obelisk' } },
  slifer: { label: () => 'Slifer', card: GOD_CARD, model: { frameType: 'slifer' } },
  ra: { label: () => 'Ra', card: GOD_CARD, model: { frameType: 'ra' } },
};

export function isCustomCard(cardJson) {
  return Object.hasOwn(CUSTOM_CARD_TYPES, cardJson?.customCard ?? '');
}

/**
 * The card creator type of a card, from its semantic type: its frame type when the creator has
 * that type (normal, effect, the six Pendulum types, Link, Dark Synchro, the Gods, Legendary,
 * Skill, the Tokens…), else the plain type of its category. A frame style, border or Attribute is
 * a visual choice and never decides it (C05: visual choices never change card identity).
 * @param {object} model a CardRenderModel (or C05 base)
 * @returns {string} a key of CUSTOM_CARD_TYPES
 */
export function creatorTypeOf(model) {
  const frameType = String(model?.frameType ?? '');
  if (Object.hasOwn(CUSTOM_CARD_TYPES, frameType)) return frameType;
  switch (model?.cardCategory) {
    case 'spell':
      return 'spell';
    case 'trap':
      return 'trap';
    case 'skill':
      return 'skill';
    case 'token':
      return 'token-no-stats';
    default:
      return model?.isPendulum ? 'pendulum-effect' : 'effect';
  }
}

/**
 * Card data for a new custom card. The id is a string no real card has, so its edits stay with
 * this card only and it is never looked up online.
 */
export function createCustomCardJson(type, uid) {
  return { id: `custom-card-${uid}`, customCard: type };
}

/** Type text from the local creator defaults and their type-specific overrides. */
export function customCreatorTypeLine(cardJson, lang, useMagicWording, showNormal) {
  const { card, model } = CUSTOM_CARD_TYPES[cardJson.customCard];
  const printed = typeof model === 'function' ? model(lang) : model;
  return printed?.typeLine ?? generatedTypeLine({ ...DEFAULT_CARD, ...card }, lang, useMagicWording, showNormal);
}

/**
 * Maps a custom card to its type's default CardRenderModel. It goes through the regular mapper
 * (with no id, so the synthetic type has no errata or Token stats), then the parts its type prints
 * differently and its own id. The actual sourceId, when present, is the catalog assignment
 * source for that same mapper call. A card with artworks shows the one at artIndex and prints
 * its passcode, as a real card does. An unsourced card has no catalog set code.
 */
export async function mapCustomCardToRenderModel(
  cardJson,
  lang,
  useMagicWording = false,
  showNormal = false,
  artIndex = 0,
  restoredArtwork = null
) {
  const { card, model: printed } = CUSTOM_CARD_TYPES[cardJson.customCard];
  const model = mapYgoProToRenderModel(
    { ...DEFAULT_CARD, ...card, card_images: cardJson.card_images },
    lang,
    artIndex,
    false,
    useMagicWording,
    showNormal,
    cardJson.sourceId ? { id: cardJson.sourceId } : null
  );
  Object.assign(model, typeof printed === 'function' ? printed(lang) : printed, {
    id: cardJson.id,
    setCode: model.setCode,
  });
  if (!cardJson.card_images) {
    Object.assign(model, {
      passcode: '',
      artworkUrl: restoredArtwork ?? await getBlankTokenArtworkUrl(),
      artworkFallbackUrl: '',
    });
  }
  return model;
}


/** The checked creator's generated base receives a separately accepted source fact and
 * carried number. `base` is a detached prevalidated type base, not a model regenerated
 * through the legacy catalog mapper. Source and checked art remain owner-bound sidebands.
 */
export function checkedCustomCreatorBase(base, { tileId, sourceId, setNumber, sourcePrintedOriginal, language }) {
  if (base === null || typeof base !== 'object' || Array.isArray(base) || Object.hasOwn(base, 'art')) {
    throw new TypeError('Checked creator base is unavailable or already bound to art');
  }
  const printed = checkedPrintedBaseline({
    projectVersion: 2,
    kind: 'custom',
    sourceId,
    settingsRow: { tileId, setNumber, sourcePrintedOriginal },
    ordinaryOriginal: '',
    language,
  });
  return { ...base, ...printed, artworkUrl: '', artworkFallbackUrl: '' };
}
