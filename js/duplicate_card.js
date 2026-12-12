/**
 * Duplicate dialog, shown by ⧉ on a real card that has artworks no linked tile shows (see
 * duplicateCard in js/app.js): the card's name and those artworks as thumbnails, numbered like
 * the ‹ n/N › switcher. Add asks for the card again with the picked artwork, "Make a custom card"
 * for the card creator instead, and ×, Escape or a click on the backdrop for neither.
 */

import { buildPicker } from './card_edit.js';
import { artworkOption } from './art_chooser.js';

const dom = {};
let onClosed = null;

/**
 * Opens the dialog for a deck item, offering the artworks at the given indexes (the first is
 * picked).
 * @returns {Promise<{ choice: string, artIndex: number }>} settles when the dialog closes: choice
 *   is 'add' for the picked artIndex, 'custom', or '' for neither
 */
export function openDuplicateDialog(item, artIndexes) {
  dom.name.textContent = item.model.name;
  const images = item.cardJson.card_images;
  buildPicker(dom.picker, 'duplicate-art', artIndexes.map((n) => artworkOption(images[n], n)));
  dom.picker.querySelector('input').checked = true;
  dom.modal.returnValue = '';
  dom.modal.showModal();
  return new Promise((resolve) => {
    onClosed = resolve;
  });
}

/**
 * Wires the dialog up once at startup.
 */
export function initDuplicateDialog() {
  dom.modal = document.getElementById('duplicate-modal');
  dom.name = document.getElementById('duplicate-name');
  dom.picker = document.getElementById('duplicate-art-picker');
  const close = () => dom.modal.close();

  document.getElementById('duplicate-close-btn').addEventListener('click', close);
  document
    .getElementById('duplicate-custom-btn')
    .addEventListener('click', () => dom.modal.close('custom'));
  dom.modal.addEventListener('click', (e) => {
    if (e.target === dom.modal) close();
  });
  document.getElementById('duplicate-form').addEventListener('submit', (e) => {
    e.preventDefault();
    dom.modal.close('add');
  });
  dom.modal.addEventListener('close', () => {
    const artIndex = Number(dom.picker.querySelector('input:checked').value);
    dom.picker.replaceChildren();
    onClosed({ choice: dom.modal.returnValue, artIndex });
    onClosed = null;
  });
}
