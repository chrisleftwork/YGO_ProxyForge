/**
 * Local Python Backend PDF Client
 * Detects whether the app is served by the local FastAPI + Pillow + ReportLab backend
 * and sends deck models to POST /api/export-pdf for fast multi-threaded PDF export.
 */

export async function detectPythonBackend() {
  const host = window.location.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    return false;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const resp = await fetch('/api/health', { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return false;
    const data = await resp.json();
    return data?.status === 'ok' && data?.engine === 'python-pillow-reportlab';
  } catch {
    return false;
  }
}

async function blobUrlToDataUrl(url) {
  if (!url || !url.startsWith('blob:')) return url;
  const resp = await fetch(url);
  const blob = await resp.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function imageElementToDataUrl(img) {
  if (!img) return '';
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return '';
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/png');
}

/**
 * The server revision this app needs (see health in server/main.py): 2 answers /api/measure-text
 * with omitted counts. A server without "api" in its health answer is revision 1.
 */
export const SERVER_API = 2;

/** How long Export PDF waits for the server's text fit check (see measureTextViaPythonServer). */
export const TEXT_MEASURE_WAIT_MS = 30000;

/**
 * The server could not check how the card text fits: it failed, answered with results that are
 * not complete, or did not answer within TEXT_MEASURE_WAIT_MS. A PDF made by the server is not
 * made without that check (the browser's fonts wrap slightly differently from the server's).
 */
export class TextFitCheckError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'TextFitCheckError';
  }
}

/**
 * The text fit check failed because the local server is older than this app (SERVER_API): it was
 * started before the app's files were updated, and only a restart of the server mends it.
 */
export class ServerOutdatedError extends TextFitCheckError {
  constructor(message, options) {
    super(message, options);
    this.name = 'ServerOutdatedError';
  }
}

/** The server's revision as its health answer gives it (1 if it has none), or null if it does not answer. */
async function serverApi() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return null;
    const api = (await resp.json())?.api;
    return Number.isInteger(api) ? api : 1;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

/**
 * The results of /api/measure-text, if they hold one row for each box `expected` names, card by
 * card, each with whole numbers of lines, of lost lines (no more lost than there are lines) and of
 * characters on those (omitted, none when no line is lost).
 * @throws {TextFitCheckError} for anything else: a missing, extra, repeated or unknown box, a
 *   missing or extra card, or a row that is not a count
 */
function checkedMeasureResults(data, expected) {
  const fail = (why) => {
    throw new TextFitCheckError(`Server text measure answer is not complete: ${why}`);
  };
  const results = data?.results;
  if (!Array.isArray(results)) fail('no results');
  if (results.length !== expected.length) fail(`${results.length} cards for ${expected.length}`);
  return results.map((rows, i) => {
    if (!Array.isArray(rows)) fail(`card ${i} has no boxes`);
    const want = new Set(expected[i]);
    const byKey = new Map();
    for (const row of rows) {
      const key = row?.key;
      if (typeof key !== 'string' || !want.has(key)) fail(`card ${i} has an unknown box ${JSON.stringify(key)}`);
      if (byKey.has(key)) fail(`card ${i} has box ${key} twice`);
      if (
        !isCount(row.lines) ||
        !isCount(row.lost) ||
        row.lost > row.lines ||
        !isCount(row.omitted) ||
        (row.lost === 0 && row.omitted > 0)
      ) {
        const counts = { lines: row.lines, lost: row.lost, omitted: row.omitted };
        fail(`card ${i} box ${key} has ${JSON.stringify(counts)}`);
      }
      byKey.set(key, row);
    }
    for (const key of want) if (!byKey.has(key)) fail(`card ${i} has no box ${key}`);
    return byKey;
  });
}

/**
 * How the local server prints the text boxes of each model (see measure_card_text in
 * server/renderer.py): its fonts wrap slightly differently from the browser's. Waits
 * TEXT_MEASURE_WAIT_MS at most, for the answer and for all of its body; a later answer is dropped.
 * @param {object[]} models CardRenderModels
 * @param {string[][]} expected the keys of the boxes of each model (see measureCardText)
 * @returns {Promise<Map<string, { key: string, size: number, tight: boolean, lines: number,
 *   lost: number, omitted: number }>[]>} each model's boxes by key
 * @throws {TextFitCheckError} if the server fails, does not answer in time or answers with
 *   results that are not complete (see checkedMeasureResults): a ServerOutdatedError if the
 *   server is older than SERVER_API, whatever the failure
 */
export async function measureTextViaPythonServer(models, expected) {
  try {
    return await measureText(models, expected);
  } catch (err) {
    const api = await serverApi();
    if (api !== null && api < SERVER_API) {
      throw new ServerOutdatedError(`Local server is revision ${api}, the app needs ${SERVER_API}: ${err.message}`, {
        cause: err,
      });
    }
    throw err;
  }
}

async function measureText(models, expected) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEXT_MEASURE_WAIT_MS);
  try {
    const resp = await fetch('/api/measure-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ models }),
      signal: controller.signal,
    });
    if (!resp.ok) throw new TextFitCheckError(`Server text measure error (${resp.status})`);
    return checkedMeasureResults(await resp.json(), expected);
  } catch (err) {
    if (err instanceof TextFitCheckError) throw err;
    const why = controller.signal.aborted ? `no answer in ${TEXT_MEASURE_WAIT_MS / 1000} s` : err.message;
    throw new TextFitCheckError(`Server text measure failed: ${why}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

export async function exportDeckViaPythonServer(deckItems, options) {
  const itemsPayload = await Promise.all(
    deckItems.map(async (item) => {
      const model = { ...(item.model || {}) };
      if (model.artworkUrl && model.artworkUrl.startsWith('blob:')) {
        model.artworkUrl = await blobUrlToDataUrl(model.artworkUrl);
      }
      return {
        qty: item.qty || 1,
        model,
      };
    })
  );

  const customBackDataUrl =
    options.backMode === 'custom' && options.customBackImage
      ? imageElementToDataUrl(options.customBackImage)
      : '';

  const resp = await fetch('/api/export-pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: itemsPayload,
      options: {
        format: options.format,
        scale: options.scale,
        gap: options.gap,
        safetyMargin: options.safetyMargin,
        cutBorder: options.cutBorder,
        cropMarks: options.cropMarks,
        bleed: options.bleed,
        registrationMarks: options.registrationMarks,
        backMode: options.backMode,
        customBackDataUrl,
        watermark: options.watermark,
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Server PDF error (${resp.status}): ${errText}`);
  }

  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const timestamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `ygo-edison-proxies-${timestamp}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
