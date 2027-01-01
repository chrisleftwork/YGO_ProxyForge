/** Studio file actions. Only native layer generation contacts the local app. */
import { archiveParts, openArchive, checkLimit } from '../project/archive.js';
import { attachmentIdOf, stageAttachments, readMaskMembers } from '../project/attachments.js';
import { encodeCutoutCapture, validateCutoutStudio, cutoutMaskMembers, validateCutoutBundle } from '../project/cutout.js';
import { CUTOUT_MODEL_NAMES } from './models.js';

const FORMAT = 'ProxyForge.Cutout';
const PREVIEW_SIZE = 160;
const LAYERS = ['foreground', 'background'];
const PNG_ROLES = [...LAYERS, 'mask', 'cleaned-foreground'];
const LOCAL_MESSAGE = 'Open ProxyForge locally to generate PNGs. No models are required.';
const size = ({ width, height }) => `${width} × ${height}`;

/** Messages that Apply can display directly to the person using Studio. */
export class CutoutPngError extends Error {}

function hasEdits(draft) {
  return Boolean(draft?.acceptedMaskId || draft?.pending || draft?.region.kind === 'region');
}

function importQuestion(conflicts, incoming, current) {
  const lines = [];
  if (conflicts.length) {
    const models = new Set(conflicts.map(({ pin }) => CUTOUT_MODEL_NAMES[pin.modelId] || pin.modelId));
    lines.push(`The file has different raw masks for the same model runs (${[...models].join(', ')}). Studio will keep the local raw masks.`);
    if (conflicts.some(result => result.key === incoming?.pending?.resultKey)) {
      lines.push('Pending edits will use the local raw mask. The preview may look different. Imported kept pixels and manual corrections stay exact.');
    }
  }
  if (hasEdits(incoming) && hasEdits(current)) {
    lines.push('The imported edits will replace this card’s Studio draft. Applied layers stay unchanged.');
  }
  if (!lines.length) return null;
  return [...lines, 'Continue importing? Cancel leaves your work unchanged.'].join('\n\n');
}

function checkSource(expected, actual) {
  if (actual?.attachmentId !== expected.attachmentId ||
      actual.width !== expected.width || actual.height !== expected.height ||
      actual.mime !== expected.mime || actual.byteLength !== expected.byteLength) {
    throw new Error(`Different artwork. This card is ${size(expected)} px.` +
      (actual ? ` The file uses ${size(actual)} px.` : '') +
      ' Open the matching original file, without cropping or re-encoding it.');
  }
}

function previewPlanes(studio) {
  const ids = new Set(studio.results.map(result => result.rawMaskId));
  const snapshot = studio.drafts[0]?.snapshot;
  if (snapshot?.acceptedMaskId) ids.add(snapshot.acceptedMaskId);
  if (!ids.size && snapshot?.region.kind === 'region') ids.add(snapshot.region.maskId);
  return ids;
}

// Canvas is for small display previews only. Mask samples and original colors
// travel separately, without browser premultiplication or color conversion.
function thumbnail({ width, height }, samples) {
  const scale = Math.min(1, PREVIEW_SIZE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.max(1, Math.round(width * scale));
  const h = canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  const image = context.createImageData(w, h);
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.floor((y + 0.5) * height / h) * width;
    for (let x = 0; x < w; x++) {
      const value = samples[row + Math.floor((x + 0.5) * width / w)];
      image.data[i++] = value;
      image.data[i++] = value;
      image.data[i++] = value;
      image.data[i++] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

async function previewBytes(original, samples) {
  const canvas = thumbnail(original, samples);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Unable to encode the mask preview.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const id = await attachmentIdOf(bytes);
  return {
    row: { id, mime: blob.type, byteLength: bytes.length, widthPx: canvas.width, heightPx: canvas.height },
    image: { hex: id.slice(7), bytes },
  };
}

export function createCutoutExchange({
  store, readOriginal, isCurrent, downloadBlob, local,
  confirmReplace = message => window.confirm(message),
}) {
  function check(target, signal) {
    signal?.throwIfAborted();
    if (!isCurrent(target)) throw new Error('Artwork changed. Reopen Studio on the intended card.');
  }

  async function requestPng(target, items, signal) {
    check(target, signal);
    if (!local()) throw new CutoutPngError(LOCAL_MESSAGE);
    const { original } = target;
    const container = items.length === 1 && items[0].roles.length === 1 ? 'png' : 'zip';
    checkLimit('imageMembers', items.length);
    checkLimit('fileBytes', original.byteLength + original.width * original.height * items.length);
    const body = new FormData();
    body.append('meta', JSON.stringify({
      original, container, items: items.map(({ name, roles }) => ({ name, roles })),
    }));
    body.append('original', await readOriginal(target, { signal }), 'original');
    for (const { maskId } of items) {
      check(target, signal);
      const { width, height, samples: mask } = await store.readPlane(maskId, { signal });
      if (width !== original.width || height !== original.height) throw new CutoutPngError('Mask size differs from artwork.');
      body.append('mask', new Blob([mask]), 'mask.l8');
    }
    check(target, signal);
    const response = await fetch('/api/cutout/v1/png', { method: 'POST', mode: 'same-origin', body, signal });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null))?.detail;
      throw new CutoutPngError(typeof detail === 'string' ? detail :
        detail?.message || 'Could not export PNGs. Try fewer results at once.');
    }
    const blob = await response.blob();
    check(target, signal);
    if (blob.type !== (container === 'png' ? 'image/png' : 'application/zip') || !blob.size) {
      throw new CutoutPngError('Expected a PNG or ZIP from the local app.');
    }
    return blob;
  }

  async function makeCutoutLayers({ target, maskId, roles }, { signal } = {}) {
    if (!maskId || !roles.length || roles.some(role => !LAYERS.includes(role))) {
      throw new Error('Choose a foreground or background to apply.');
    }
    const layers = {};
    for (const role of roles) {
      layers[role] = await requestPng(target, [{ name: 'selection', roles: [role], maskId }], signal);
    }
    return layers;
  }

  async function exportPortable(target, draft, resultKeys, signal) {
    // The recipient supplies the original. Avoid copying its pixels into an export.
    const encoded = await encodeCutoutCapture(store.capture({ target, resultKeys, draft: hasEdits(draft) ? draft : null }), {
      signal, existingOriginals: new Set([target.original.attachmentId]),
    });
    check(target, signal);
    if (!encoded) throw new Error('Select a completed result or make a selection first.');
    const { studio, masks } = encoded;
    const attachments = new Map(), previews = [], images = [];
    for (const maskId of previewPlanes(studio)) {
      check(target, signal);
      const { samples } = await store.readPlane(maskId, { signal });
      const { row, image } = await previewBytes(target.original, samples);
      previews.push({ maskId, attachmentId: row.id });
      if (!attachments.has(row.id)) {
        attachments.set(row.id, row);
        images.push(image);
      }
    }
    for (const [id, bytes] of masks) images.push({ hex: id.slice(7), bytes });
    check(target, signal);
    const manifest = { format: FORMAT, version: 1, studio, attachments: [...attachments.values()], previews };
    return new Blob(archiveParts({ manifest, images }), { type: 'application/octet-stream' });
  }

  async function exportCutout({
    target, draft = store.loadDraft(target), resultKeys = [], format = 'pfcutout',
    selection = 'accepted', roles = [...LAYERS, 'mask'],
  }, { signal } = {}) {
    check(target, signal);
    if (format === 'pfcutout') return exportPortable(target, draft, resultKeys, signal);
    if (!['png', 'zip'].includes(format) || !roles.length || roles.some(role => !PNG_ROLES.includes(role))) {
      throw new Error('Choose which PNGs to save.');
    }
    if (selection === 'accepted') {
      if (draft?.pending) throw new Error('Accept or reject the preview first.');
      if (!draft?.acceptedMaskId) throw new Error('Keep some pixels first.');
      return requestPng(target, [{ name: 'selection', roles, maskId: draft.acceptedMaskId }], signal);
    }
    if (selection !== 'results' || !resultKeys.length) throw new Error('Choose at least one model result.');
    const items = resultKeys.map((key, index) => {
      const result = store.getResult(key);
      if (!result) throw new Error('The selected result is no longer available.');
      checkSource(target.original, result.input.original);
      return {
        name: String(index + 1).padStart(2, '0') + '-' + result.pin.modelId,
        roles, maskId: result.rawMaskId,
      };
    });
    return requestPng(target, items, signal);
  }

  async function importCutout(file, target, { signal } = {}) {
    check(target, signal);
    const archive = await openArchive(file);
    const manifest = archive.manifest;
    if (manifest?.format !== FORMAT || manifest.version !== 1 ||
        Object.keys(manifest).some(key => !['format', 'version', 'studio', 'attachments', 'previews'].includes(key))) {
      throw new Error('Choose a supported .pfcutout file.');
    }
    const { attachments, previews } = manifest;
    const studio = validateCutoutStudio(manifest.studio);
    if (studio.sources.length !== 1 || studio.drafts.length > 1 ||
        studio.drafts.some(draft => draft.tileId !== null)) {
      throw new Error('Expected a Studio file for one artwork.');
    }
    checkSource(target.original, studio.sources[0]);
    const maskMembers = cutoutMaskMembers(studio);
    if (!Array.isArray(attachments) || !Array.isArray(previews) || attachments.some(row =>
      row?.mime !== 'image/png' || row.widthPx > PREVIEW_SIZE || row.heightPx > PREVIEW_SIZE)) {
      throw new Error('Expected small PNG previews in the Studio file.');
    }
    const previewIds = new Set(attachments.map(item => item.id));
    const planes = previewPlanes(studio);
    if (previews.length !== planes.size ||
        previews.some(row => !planes.delete(row?.maskId) || !previewIds.has(row.attachmentId)) ||
        new Set(previews.map(row => row.attachmentId)).size !== previewIds.size) {
      throw new Error('The mask previews do not match the Studio file.');
    }
    await stageAttachments(attachments, archive, { maskMembers, signal });
    const masks = await readMaskMembers(maskMembers, archive, { signal });
    check(target, signal);
    const originals = store.getOriginalBytes(target.original) ? undefined :
      new Map([[target.original.attachmentId, await readOriginal(target, { signal })]]);
    // Older exports could include only view preferences after rejecting a preview.
    const incoming = studio.drafts[0]?.snapshot;
    if (!hasEdits(incoming) && !studio.results.length) throw new Error('This file contains no results or edits.');
    const checked = await validateCutoutBundle({
      studio: hasEdits(incoming) ? studio : { ...studio, drafts: [] }, masks, originals,
    }, { signal });
    check(target, signal);
    const conflicts = () => checked.studio.results.filter(result => {
      const prior = store.getResult(result.key);
      return prior && prior.rawMaskId !== result.rawMaskId;
    });
    const current = store.loadDraft(target);
    const differences = conflicts();
    const question = importQuestion(differences, incoming, current);
    if (question) {
      if (!(await confirmReplace(question))) return false;
      check(target, signal);
      // A queued result can finish while the replacement question is open.
      const now = conflicts();
      if (store.loadDraft(target) !== current || now.length !== differences.length ||
          now.some((result, index) => result !== differences[index])) {
        throw new Error('The draft or model results changed. Import again to review the changes.');
      }
    }
    store.importBundle(target, checked);
    return true;
  }

  const open = options => openExchange({ ...options, store, exportCutout, importCutout, downloadBlob, local, check });
  return { exportCutout, importCutout, makeCutoutLayers, open, local };
}

// Keep downloads separate from Apply. Closing the dialog drops proofs and
// cancels pending reads before a filmstrip switch can change the active card.
function openExchange({ host, target, store, draft = store.loadDraft(target), signal: parent,
  exportCutout, importCutout, downloadBlob, local, check }) {
  check(target, parent);
  const dialog = document.createElement('dialog');
  dialog.id = 'cutout-files';
  dialog.style.width = 'min(680px, 94vw)';
  dialog.setAttribute('aria-labelledby', 'cutout-files-title');
  dialog.innerHTML = `
    <div class="row"><h2 id="cutout-files-title">Export / Import</h2><button type="button" autofocus>Close ×</button></div>
    <p data-size></p>
    <fieldset style="border:none;padding:0;margin:0;min-width:0">
      <h3>Accepted selection</h3>
      <p data-selection></p>
      <div data-layers>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-block:10px">
          <button type="button" class="primary" data-proofs>Preview PNGs</button>
          <button type="button" class="outline" data-zip>Save all three (.zip)</button>
          <select aria-label="Preview backdrop">
            <option value="">Transparency</option><option value="black">Black</option>
            <option value="white">White</option><option value="hotpink">Pink</option>
          </select>
        </div>
        <div class="proofs" hidden></div>
        <label><input type="checkbox" data-clean> Estimate cleaner edge colors</label>
        <p>Optional copy. Edge colors may shift. The original foreground and its opacity stay intact.</p>
        <div class="proofs" data-pair hidden style="grid-template-columns:repeat(2,minmax(0,1fr))"></div>
      </div>
      <section data-results>
        <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
          <h3>Model results</h3><button type="button" data-toggle></button>
        </div>
        <div data-list style="max-height:22vh;overflow:auto;margin-block:6px"></div>
        <div data-native>
          <p>As run, before edge adjustments or edits. Multiple PNGs download as one ZIP.</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
            <select data-output aria-label="Model PNGs">
              <option value="mask">Raw mask</option><option value="foreground">Foreground</option>
              <option value="background">Hole background</option><option value="all">All three</option>
            </select>
            <button type="button" class="outline" data-save>Save selected PNGs</button>
          </div>
        </div>
      </section>
      <h3>Portable Studio file</h3>
      <p>Save checked results and the current draft, including any pending edits. Open with the same original file on another card or computer. No models needed.</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        <button type="button" data-export class="primary">Save .pfcutout</button>
        <button type="button" data-import class="outline">Import .pfcutout…</button>
        <input type="file" accept=".pfcutout" hidden>
      </div>
    </fieldset>
    <div role="status" style="position:sticky;bottom:0;background:var(--panel);overflow-wrap:anywhere"></div>`;
  const get = selector => dialog.querySelector(selector);
  const field = get('fieldset');
  const status = get('[role=status]');
  const controller = new AbortController();
  const { signal } = controller;
  const results = store.listResults(target.original);
  const available = local();
  const canExport = draft?.acceptedMaskId && !draft.pending;
  get('[data-size]').textContent = size(target.original) + ' px · Original artwork';
  get('[data-selection]').textContent = !available ? LOCAL_MESSAGE : draft?.pending ?
    'Accept or reject the preview first.' : !canExport ? 'Keep some pixels first.' :
    'Original colors. The mask records selection strength. Layer opacities add up to the original, but normal stacking may leave a seam at soft edges.';
  get('[data-layers]').hidden = !available || !canExport;
  get('[data-native]').hidden = !available;
  get('[data-results]').hidden = !results.length;

  const boxes = results.map(({ key, pin, input, rawMaskId }, index) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;justify-content:space-between';
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap:8px;padding:5px 0;cursor:pointer';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    const scope = input.region.kind === 'whole' ? 'Whole image' :
      input.region.framing === 'canvas' ? 'Region · Canvas' : 'Region · Enlarged';
    const name = CUTOUT_MODEL_NAMES[pin.modelId] || pin.modelId;
    label.append(box, `${index + 1}. ${name} · ${scope} · v${pin.recipeVersion}`);
    label.title = pin.weightDigest;
    if (draft?.pending?.resultKey === key) label.append(' · Pending');
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.textContent = 'View mask';
    preview.setAttribute('aria-label', 'View mask for result ' + (index + 1));
    preview.onclick = () => run('Loading mask…', async () => {
      const { samples } = await store.readPlane(rawMaskId, { signal });
      check(target, signal);
      const canvas = thumbnail(target.original, samples);
      canvas.setAttribute('aria-label', 'Raw mask for result ' + (index + 1));
      preview.replaceWith(canvas);
    });
    row.append(label, preview);
    get('[data-list]').append(row);
    return box;
  });
  const keys = () => results.filter((_, index) => boxes[index].checked).map(result => result.key);
  function update() {
    const count = keys().length;
    get('[data-toggle]').textContent = count === results.length ? 'Clear all' : 'Select all';
    get('[data-save]').disabled = !count;
    get('[data-export]').disabled = !count && !hasEdits(draft);
  }
  get('[data-list]').onchange = update;
  get('[data-toggle]').onclick = () => {
    const all = boxes.every(box => box.checked);
    for (const box of boxes) box.checked = !all;
    update();
  };
  update();

  async function run(message, task) {
    field.disabled = true;
    status.style.color = 'var(--mint)';
    status.textContent = message;
    try {
      status.textContent = await task() || '';
    } catch (error) {
      status.style.color = 'var(--red)';
      status.textContent = error.code === 'limit' ? 'File too large. Choose fewer results.' :
        error.name === 'ProjectError' ? 'Invalid or damaged Studio file. Check the original export.' : error.message;
    } finally {
      field.disabled = false;
    }
  }
  const artName = target.name?.replace(/[^\p{L}\d_-]+/gu, '-').slice(0, 70);
  const save = (blob, name) => {
    check(target, signal);
    downloadBlob(blob, artName ? artName + '-' + name : name, {
      keepAliveMs: 60_000, requireCurrent: () => check(target, signal),
    });
    return 'Download requested.';
  };
  const render = (options = {}) => exportCutout({ target, draft, format: 'png', ...options }, { signal });
  get('[data-zip]').onclick = () => run('Preparing layers…', async () =>
    save(await render(), 'selection.zip'));
  get('[data-save]').onclick = () => run('Preparing model PNGs…', async () => {
    const value = get('[data-output]').value;
    const roles = value === 'all' ? [...LAYERS, 'mask'] : [value];
    const resultKeys = keys();
    const file = await render({ selection: 'results', resultKeys, roles });
    const name = file.type === 'application/zip' ? 'model-results.zip' :
      store.getResult(resultKeys[0]).pin.modelId + '-' + value + '.png';
    return save(file, name);
  });
  get('[data-export]').onclick = () => run('Packing Studio file…', async () =>
    save(await render({ resultKeys: keys(), format: 'pfcutout' }), 'studio.pfcutout'));
  const picker = get('[type=file]');
  get('[data-import]').onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (file) run('Checking Studio file…', async () => {
      if (await importCutout(file, target, { signal })) dialog.close('imported');
    });
  };

  const files = new Map();
  const backdrop = get('select');
  backdrop.onchange = () => {
    for (const img of dialog.querySelectorAll('.proofs img')) img.style.background = backdrop.value;
  };
  async function proof(parent, role, name) {
    if (!files.has(role)) {
      const blob = await render({ roles: [role] });
      check(target, signal);
      files.set(role, { blob, url: URL.createObjectURL(blob) });
    }
    const { blob, url } = files.get(role);
    const figure = document.createElement('figure');
    const img = new Image();
    img.alt = name;
    img.src = url;
    img.style.background = backdrop.value;
    const button = document.createElement('button');
    button.type = 'button';
    button.style.whiteSpace = 'normal';
    button.textContent = 'Save ' + name;
    button.onclick = () => run('', () => save(blob, 'selection-' + role + '.png'));
    figure.append(img, button);
    parent.append(figure);
  }
  get('[data-proofs]').onclick = () => run('Preparing full-size PNGs…', async () => {
    const panel = get('.proofs');
    panel.replaceChildren();
    panel.hidden = false;
    await proof(panel, 'foreground', 'foreground');
    await proof(panel, 'background', 'hole background');
    await proof(panel, 'mask', 'mask');
    get('[data-proofs]').hidden = true;
  });
  const clean = get('[data-clean]');
  clean.onchange = () => {
    const pair = get('[data-pair]');
    pair.hidden = !clean.checked;
    if (clean.checked) run('Estimating foreground colors…', async () => {
      pair.replaceChildren();
      await proof(pair, 'foreground', 'original foreground');
      await proof(pair, 'cleaned-foreground', 'cleaned foreground');
    });
  };

  return new Promise(resolve => {
    const close = () => {
      controller.abort();
      dialog.close();
    };
    dialog.oncancel = () => controller.abort();
    get('button').onclick = close;
    parent?.addEventListener('abort', close, { once: true });
    dialog.onclose = () => {
      controller.abort();
      parent?.removeEventListener('abort', close);
      for (const { url } of files.values()) URL.revokeObjectURL(url);
      dialog.remove();
      resolve(dialog.returnValue === 'imported');
    };
    host.append(dialog);
    dialog.showModal();
  });
}
