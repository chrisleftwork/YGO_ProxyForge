/**
 * Duplicate dialog, shown by ⧉ on a real card that has artworks no linked tile shows (see
 * duplicateCard in js/app.js): the card's name and those artworks as thumbnails, numbered like
 * the ‹ n/N › switcher. Add asks for the card again with the picked artwork, "Make a custom card"
 * for the card creator instead, and ×, Escape or a click on the backdrop for neither.
 * For restored catalog Add, thumbnails are local originals and the creator is unavailable.
 */

import { buildPicker } from './card_edit.js';
import { artworkOption } from './art_chooser.js';

const dom = {};
let onClosed = null;

/**
 * Opens the dialog for a deck item, offering the artworks at the given indexes (the first is
 * picked). Restored cards supply their retained local thumbnails by artwork index.
 * @returns {Promise<{ choice: string, artIndex: number }>} settles when the dialog closes: choice
 *   is 'add' for the picked artIndex, 'custom', or '' for neither
 */
export function openDuplicateDialog(item, artIndexes, retainedThumbnails = null) {
  dom.name.textContent = item.model.name;
  const images = item.cardJson.card_images;
  const options = artIndexes.map((n) => {
    if (retainedThumbnails === null) return artworkOption(images[n], n);
    const img = retainedThumbnails.get(n);
    if (typeof img !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]/.test(img)) {
      throw new TypeError('Missing retained artwork thumbnail');
    }
    return { value: String(n), label: String(n + 1), img };
  });
  dom.customBtn.hidden = retainedThumbnails !== null;
  dom.customBtn.disabled = retainedThumbnails !== null;
  buildPicker(dom.picker, 'duplicate-art', options);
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
  dom.customBtn = document.getElementById('duplicate-custom-btn');
  const close = () => dom.modal.close();

  document.getElementById('duplicate-close-btn').addEventListener('click', close);
  dom.customBtn.addEventListener('click', () => dom.modal.close('custom'));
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
    dom.customBtn.hidden = false;
    dom.customBtn.disabled = false;
    onClosed({ choice: dom.modal.returnValue, artIndex });
    onClosed = null;
  });
}
