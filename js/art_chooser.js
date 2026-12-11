/**
 * Artwork chooser, shown after a deck loads: lists the newly loaded cards that have more than one
 * artwork, each with its artworks as thumbnails (numbered like the ‹ 1/N › switcher on the card).
 * Done sets each card's artIndex; ×, Escape or a click on the backdrop keeps the current ones.
 */

import { buildCorsSafeImageUrls } from './api.js';
import { buildPicker } from './card_edit.js';

// Twice the thumbnail's CSS width, so it stays sharp on high-density screens
const THUMB_WIDTH = 600;

const dom = {};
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
  shownItems = items;
  dom.list.replaceChildren(...items.map(buildRow));
  dom.modal.showModal();
  return new Promise((resolve) => {
    onClosed = resolve;
  });
}

function applyChoices() {
  shownItems.forEach((item, i) => {
    item.artIndex = Number(dom.list.querySelector(`input[name="art-chooser-${i}"]:checked`).value);
  });
}

/**
 * Wires the dialog up once at startup.
 */
export function initArtChooser() {
  dom.modal = document.getElementById('art-chooser-modal');
  dom.list = document.getElementById('art-chooser-list');
  const close = () => dom.modal.close();

  document.getElementById('art-chooser-close-btn').addEventListener('click', close);
  dom.modal.addEventListener('click', (e) => {
    if (e.target === dom.modal) close();
  });
  document.getElementById('art-chooser-form').addEventListener('submit', (e) => {
    e.preventDefault();
    applyChoices();
    close();
  });
  dom.modal.addEventListener('close', () => {
    dom.list.replaceChildren();
    shownItems = [];
    onClosed();
    onClosed = null;
  });
}
