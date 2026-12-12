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
 * How the local server prints the text boxes of each model (see measure_card_text in
 * server/renderer.py): its fonts wrap slightly differently from the browser's.
 * @param {object[]} models CardRenderModels
 * @returns {Promise<{ key: string, size: number, tight: boolean, lines: number, lost: number }[][]>}
 */
export async function measureTextViaPythonServer(models) {
  const resp = await fetch('/api/measure-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ models }),
  });
  if (!resp.ok) throw new Error(`Server text measure error (${resp.status})`);
  return (await resp.json()).results;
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
