/**
 * Custom cards the user makes from a card type (no decklist entry, no API data). The card data
 * holds an id no real card has and the card type. A custom card is mapped from that type's
 * defaults, so the fields the user did not edit follow the language and the Spell wording; its
 * edits are stored like any card's, as the fields that differ from those defaults.
 */

import { mapYgoProToRenderModel } from './model.js';
import { translateRace, translateSubtype } from './i18n.js';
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

/**
 * Every card type: `card` is what the mapper gets on top of DEFAULT_CARD (its `type` also picks
 * the frame), `model` what the type prints differently from what the mapper makes of it (an
 * object, or a function of the language).
 */
export const CUSTOM_CARD_TYPES = {
  normal: { card: { type: 'Normal Monster' } },
  effect: { card: { type: 'Effect Monster' } },
  ritual: { card: { type: 'Ritual Effect Monster' } },
  fusion: { card: { type: 'Fusion Effect Monster' } },
  synchro: { card: { type: 'Synchro Effect Monster' } },
  'dark-synchro': {
    card: { type: 'Synchro Effect Monster' },
    model: (lang) => ({
      frameType: 'dark-synchro',
      typeLine: `[${translateRace('Dragon', lang)} / Dark Synchro / ${translateSubtype('Effect', lang)}]`,
      levelSide: 'left',
    }),
  },
  xyz: { card: { type: 'XYZ Effect Monster' } },
  link: { card: { type: 'Link Effect Monster', linkmarkers: ['Bottom-Left', 'Bottom-Right'] } },
  'pendulum-normal': { card: { type: 'Pendulum Normal Monster', ...PENDULUM_CARD } },
  'pendulum-effect': { card: { type: 'Pendulum Effect Monster', ...PENDULUM_CARD } },
  'pendulum-ritual': { card: { type: 'Pendulum Ritual Effect Monster', ...PENDULUM_CARD } },
  'pendulum-fusion': { card: { type: 'Pendulum Fusion Effect Monster', ...PENDULUM_CARD } },
  'pendulum-synchro': { card: { type: 'Pendulum Synchro Effect Monster', ...PENDULUM_CARD } },
  'pendulum-xyz': { card: { type: 'XYZ Pendulum Effect Monster', ...PENDULUM_CARD } },
  spell: { card: { type: 'Spell Card' } },
  trap: { card: { type: 'Trap Card' } },
  token: { card: { type: 'Token' }, model: (lang) => ({ typeLine: `[${getTokenName(lang)}]` }) },
  'token-no-stats': { card: { type: 'Token' }, model: NON_MONSTER_TOKEN_FIELDS },
  // No character: the type line is "[Skill]"
  skill: { card: { type: 'Skill Card', race: '' } },
  legendary: { card: { type: 'Effect Monster' }, model: { frameType: 'legendary', atk: null, def: null } },
  'legendary-stats': { card: { type: 'Effect Monster' }, model: { frameType: 'legendary-stats' } },
  obelisk: { card: GOD_CARD, model: { frameType: 'obelisk' } },
  slifer: { card: GOD_CARD, model: { frameType: 'slifer' } },
  ra: { card: GOD_CARD, model: { frameType: 'ra' } },
};

export function isCustomCard(cardJson) {
  return Object.hasOwn(CUSTOM_CARD_TYPES, cardJson?.customCard ?? '');
}

/**
 * Maps a custom card to its type's default CardRenderModel. It goes through the regular mapper
 * (with no id, so it gets no passcode, set code, errata or Token stats), then the parts its type
 * prints differently, its own id and the blank Token artwork.
 */
export async function mapCustomCardToRenderModel(cardJson, lang, useMagicWording = false) {
  const { card, model: printed } = CUSTOM_CARD_TYPES[cardJson.customCard];
  const model = mapYgoProToRenderModel({ ...DEFAULT_CARD, ...card }, lang, 0, false, useMagicWording);
  Object.assign(model, typeof printed === 'function' ? printed(lang) : printed, {
    id: cardJson.id,
    passcode: '',
    setCode: '',
    artworkUrl: await getBlankTokenArtworkUrl(),
    artworkFallbackUrl: '',
  });
  return model;
}
