/**
 * Artwork chooser, shown after a deck loads: lists the newly loaded cards that have more than one
 * artwork, each with its artworks as thumbnails (numbered like the ‹ 1/N › switcher on the card).
 * Done sets each card's artIndex; ×, Escape or a click on the backdrop keeps the current ones.
 */

import { buildCorsSafeImageUrls } from './api.js';
import { buildPicker } from './card_edit.js';

// Twice the thumbnail's CSS width, so it stays sharp on high-density screens
const THUMB_WIDTH = 600;

let dialog;
let shownItems = [];
let onClosed = null;

/**
 * An artwork's thumbnail for buildPicker, numbered like the ‹ n/N › switcher.
 */
export function artworkOption(image, n) {
  return {
    value: String(n),
    label: String(n + 1),
    img: buildCorsSafeImageUrls(image.image_url_cropped, THUMB_WIDTH).primary,
  };
}

function buildRow(item, i) {
  const row = document.createElement('div');
  row.className = 'form-group';

  const name = document.createElement('h3');
  name.id = `art-chooser-name-${i}`;
  name.className = 'art-chooser-name';
  name.textContent = item.cardJson.name;

  const picker = document.createElement('div');
  picker.className = 'edit-chip-picker edit-chip-thumbs';
  picker.setAttribute('role', 'radiogroup');
  picker.setAttribute('aria-labelledby', name.id);
  buildPicker(picker, `art-chooser-${i}`, item.cardJson.card_images.map(artworkOption));
  picker.querySelectorAll('input')[item.artIndex].checked = true;

  row.append(name, picker);
  return row;
}

/**
 * Opens the chooser for deck items whose cards have several artworks.
 * @returns {Promise<void>} settles when the dialog closes
 */
export function openArtChooser(items) {
  // Loading can reach the chooser independently of the other dialog setup.
  const { list, modal } = dialog ??= bindArtChooser();
  shownItems = items;
  list.replaceChildren(...items.map(buildRow));
  modal.showModal();
  return new Promise((resolve) => {
    onClosed = resolve;
  });
}

function applyChoices(list) {
  shownItems.forEach((item, i) => {
    item.artIndex = Number(list.querySelector(`input[name="art-chooser-${i}"]:checked`).value);
  });
}

/**
 * Wires the dialog once, on first use.
 */
function bindArtChooser() {
  const modal = document.getElementById('art-chooser-modal');
  const list = document.getElementById('art-chooser-list');
  const closeButton = document.getElementById('art-chooser-close-btn');
  const form = document.getElementById('art-chooser-form');
  if (!modal || !list || !closeButton || !form) throw new Error('Artwork chooser is unavailable');
  const close = () => modal.close();

  closeButton.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    applyChoices(list);
    close();
  });
  modal.addEventListener('close', () => {
    const resolve = onClosed;
    onClosed = null;
    list.replaceChildren();
    shownItems = [];
    resolve?.();
  });
  return { list, modal };
}
