/**
 * Blank Token cards the user adds by hand (no decklist entry, no API data).
 * A monster Token uses the Token frame with ATK/DEF; a non-monster Token uses the
 * frame without stats and prints no attribute, Level, type line or stats.
 * Both start with a white artwork showing the dark logo, which the user can replace.
 */

import { mapYgoProToRenderModel } from './model.js';
import { getEffectLogoImage } from './assets.js';
import { LAYOUT_CONFIG } from './renderer.js';

export const BLANK_TOKEN_KINDS = ['monster', 'nonmonster'];

// Official Token card names per language
const TOKEN_NAMES = {
  it: 'Segna-Mostro',
  en: 'Token',
  fr: 'Jeton',
  de: 'Spielmarke',
  pt: 'Ficha',
};

// What a non-monster Token prints differently from a monster: no Attribute, Level, type line or stats
export const NON_MONSTER_TOKEN_FIELDS = {
  cardCategory: 'token',
  frameType: 'token-no-stats',
  attribute: null,
  attributeLabel: '',
  level: null,
  typeLine: '',
  isNormalMonster: false,
  atk: null,
  def: null,
};

export function getTokenName(lang) {
  return TOKEN_NAMES[lang] || TOKEN_NAMES.en;
}

export function isBlankToken(cardJson) {
  return BLANK_TOKEN_KINDS.includes(cardJson?.blankToken);
}

/**
 * Builds the stand-in card data for a new blank Token. The id is a string no real card
 * has, so text edits stay with this Token only and it is never looked up online.
 */
export function createBlankTokenCardJson(kind, uid) {
  return {
    id: `blank-token-${uid}`,
    blankToken: kind === 'nonmonster' ? 'nonmonster' : 'monster',
    name: 'Token',
    type: 'Token',
    frameType: 'token',
    race: '',
    attribute: 'DARK',
    level: 1,
    atk: 0,
    def: 0,
    desc: '',
    card_images: [],
  };
}

let defaultArtPromise = null;

/**
 * White artwork with the dark logo centered, sized to the artwork window (PNG data URL,
 * so the local server renderer can read it too).
 */
export function getBlankTokenArtworkUrl() {
  if (defaultArtPromise) return defaultArtPromise;
  defaultArtPromise = (async () => {
    const { width, height } = LAYOUT_CONFIG.artwork;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    const logo = await getEffectLogoImage();
    if (logo) {
      const size = Math.round(Math.min(width, height) * 0.62);
      ctx.drawImage(logo, (width - size) / 2, (height - size) / 2, size, size);
    }
    return canvas.toDataURL('image/png');
  })();
  return defaultArtPromise;
}

/**
 * Maps a blank Token to a CardRenderModel. It goes through the regular mapper (with no id,
 * so it gets no passcode or set code), then the parts a blank Token prints differently.
 */
export async function mapBlankTokenToRenderModel(cardJson, lang, useMagicWording = false) {
  const model = mapYgoProToRenderModel({ ...cardJson, id: 0 }, lang, 0, false, useMagicWording);
  const tokenName = getTokenName(lang);

  model.id = cardJson.id;
  model.name = tokenName;
  model.passcode = '';
  model.setCode = '';
  model.artworkUrl = await getBlankTokenArtworkUrl();
  model.artworkFallbackUrl = '';

  if (cardJson.blankToken === 'nonmonster') {
    Object.assign(model, NON_MONSTER_TOKEN_FIELDS);
  } else {
    model.typeLine = `[${tokenName}]`;
    model.isNormalMonster = false;
  }
  return model;
}
