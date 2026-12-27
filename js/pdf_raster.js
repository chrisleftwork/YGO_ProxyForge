/** Encode a single completed card for direct embedding in a PDF image stream. */
export async function encodePdfRaster(canvas, format, signal) {
  signal.throwIfAborted();
  const { width, height } = canvas;
  if (format === 'jpeg') {
    const bytes = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    signal.throwIfAborted();
    if (bytes?.type !== 'image/jpeg' || bytes.size === 0) throw new Error('PDF output image could not be encoded');
    return { width, height, bytes, filter: 'DCTDecode' };
  }

  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const bytes = await deflatePlane(data, width, height, 0, 3, signal);
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      hasAlpha = true;
      break;
    }
  }
  const alpha = hasAlpha ? await deflatePlane(data, width, height, 3, 1, signal) : null;
  signal.throwIfAborted();
  return { width, height, bytes, filter: 'FlateDecode', alpha };
}

function deflatePlane(data, width, height, channel, colors, signal) {
  // The PDF reads filter 2 (Up) for each row. Process a small batch at a
  // time so the uncompressed working set is one card and an encoder buffer.
  const rowBytes = width * 4;
  const stride = 1 + width * colors;
  let row = 0;
  const input = new ReadableStream({
    pull(controller) {
      signal.throwIfAborted();
      const count = Math.min(16, height - row);
      const chunk = new Uint8Array(count * stride);
      for (let y = 0; y < count; y++, row++) {
        let out = y * stride;
        chunk[out++] = 2;
        for (let pixel = row * rowBytes; pixel < (row + 1) * rowBytes; pixel += 4) {
          for (let c = channel; c < channel + colors; c++) {
            chunk[out++] = data[pixel + c] - (row ? data[pixel - rowBytes + c] : 0);
          }
        }
      }
      controller.enqueue(chunk);
      if (row === height) controller.close();
    },
  });
  return new Response(input.pipeThrough(new CompressionStream('deflate'), { signal })).blob();
}

const points = (mm) => Number((mm * 72 / 25.4).toFixed(6));
const rgb = (r, g, b) => [r, g, b].map((channel) => Number((channel / 255).toFixed(6))).join(' ');

const MAX_MEMORY_PDF_BYTES = 512 * 1024 * 1024;

async function openPdfSpool() {
  const storage = globalThis.navigator?.storage;
  if (typeof storage?.getDirectory !== 'function') return null;
  let directory, name;
  try {
    const root = await storage.getDirectory();
    directory = await root.getDirectoryHandle('proxyforge-pdf', { create: true });
    name = `export-${crypto.randomUUID()}.pdf`;
    const file = await directory.getFileHandle(name, { create: true });
    if (typeof file.createWritable !== 'function') {
      await directory.removeEntry(name);
      return null;
    }
    const stream = await file.createWritable();
    return { file, stream, remove: () => directory.removeEntry(name) };
  } catch (error) {
    if (directory && name) await directory.removeEntry(name).catch(() => {});
    if (['NotAllowedError', 'SecurityError', 'NotSupportedError', 'InvalidStateError'].includes(error.name)) return null;
    throw error;
  }
}

/** Keep a sealed file available through the download handoff and dispose
 * only after the last controller or URL reader releases it. */
function ownedPdf(blob, remove) {
  let readers = 1;
  const release = () => {
    if (--readers === 0 && remove) void remove().catch((error) => console.warn('[PDF] File cleanup failed:', error));
  };
  const takeRelease = () => {
    let current = true;
    return () => {
      if (!current) return;
      current = false;
      release();
    };
  };
  return {
    blob,
    release: takeRelease(),
    retainBlob() {
      if (!readers) throw new Error('PDF file already released');
      readers++;
      return takeRelease();
    },
  };
}

/** Browser image-only PDF. Write image streams as soon as they are encoded.
 * The in-memory fallback holds binary parts within its explicit budget.
 */
export async function createRasterPdf(paper, signal) {
  signal.throwIfAborted();
  const spool = await openPdfSpool();
  const chunks = [];
  const offsets = [0, null, null];
  const pages = [];
  let position = 0;
  let sealed = false;
  let closed = false;
  const discard = async () => {
    if (closed) return;
    closed = true;
    chunks.length = 0;
    if (!spool || sealed) return;
    await spool.stream.abort().catch(() => {});
    await spool.remove();
  };
  const flush = async () => {
    signal.throwIfAborted();
    if (!spool) return;
    for (const chunk of chunks) {
      signal.throwIfAborted();
      await spool.stream.write(chunk);
    }
    chunks.length = 0;
    signal.throwIfAborted();
  };
  let page;
  const append = (part) => {
    chunks.push(part);
    position += typeof part === 'string' ? part.length : part.size ?? part.byteLength;
    if (!spool && position > MAX_MEMORY_PDF_BYTES) {
      throw new DOMException('PDF exceeds the in-memory output budget', 'QuotaExceededError');
    }
  };
  const nextId = () => offsets.push(null) - 1;
  const writeObject = (id, body, stream) => {
    offsets[id] = position;
    append(`${id} 0 obj\n${body}\n`);
    if (stream) {
      append('stream\n');
      append(stream);
      append('\nendstream\n');
    }
    append('endobj\n');
  };
  const pageY = (y) => points(paper.height - y);
  const addPage = () => {
    page = { operators: [], images: new Set() };
    pages.push(page);
  };
  append('%PDF-1.4\n');
  append(Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a));
  addPage();

  const writeImage = (image, colors, bytes, mask) => {
    const id = nextId();
    const space = colors === 1 ? 'DeviceGray' : 'DeviceRGB';
    const predictor = image.filter === 'FlateDecode'
      ? ` /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${image.width} >>` : '';
    writeObject(id, `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height}` +
      ` /ColorSpace /${space} /BitsPerComponent 8 /Filter /${image.filter}${predictor}` +
      `${mask ? ` /SMask ${mask} 0 R` : ''} /Length ${bytes.size} >>`, bytes);
    return id;
  };

  return {
    discard,
    addPage,
    async storeImage(image) {
      if (closed || sealed) throw new Error('PDF writer is closed');
      const mask = image.alpha ? writeImage(image, 1, image.alpha) : null;
      const id = writeImage(image, 3, image.bytes, mask);
      await flush();
      return id;
    },
    addImage(id, _format, x, y, width, height) {
      page.images.add(id);
      page.operators.push(`q ${points(width)} 0 0 ${points(height)} ${points(x)} ${pageY(y + height)} cm /I${id} Do Q`);
    },
    setFillColor(r, g, b) { page.operators.push(`${rgb(r, g, b)} rg`); },
    setDrawColor(r, g, b) { page.operators.push(`${rgb(r, g, b)} RG`); },
    setLineWidth(width) { page.operators.push(`${points(width)} w`); },
    rect(x, y, width, height) {
      page.operators.push(`${points(x)} ${pageY(y + height)} ${points(width)} ${points(height)} re f`);
    },
    line(x1, y1, x2, y2) {
      page.operators.push(`${points(x1)} ${pageY(y1)} m ${points(x2)} ${pageY(y2)} l S`);
    },
    async output() {
      if (closed || sealed) throw new Error('PDF writer is closed');
      signal.throwIfAborted();
      const ids = pages.map(({ operators, images: resources }) => {
        const content = nextId();
        const data = new Blob([operators.join('\n')]);
        writeObject(content, `<< /Length ${data.size} >>`, data);
        const pageId = nextId();
        const xObjects = [...resources].map((id) => `/I${id} ${id} 0 R`).join(' ');
        writeObject(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(paper.width)} ${points(paper.height)}]` +
          ` /Resources << /XObject << ${xObjects} >> >> /Contents ${content} 0 R >>`);
        return `${pageId} 0 R`;
      });
      writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
      writeObject(2, `<< /Type /Pages /Count ${ids.length} /Kids [${ids.join(' ')}] >>`);
      if (position > 9_999_999_999) throw new Error('PDF output exceeds the cross-reference range');
      const xref = offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
      append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`);
      await flush();
      if (!spool) {
        const blob = new Blob(chunks, { type: 'application/pdf' });
        sealed = true;
        chunks.length = 0;
        return ownedPdf(blob);
      }
      await spool.stream.close();
      signal.throwIfAborted();
      const file = await spool.file.getFile();
      signal.throwIfAborted();
      if (file.size !== position) throw new Error('Incomplete staged PDF');
      sealed = true;
      const blob = file.type === 'application/pdf' ? file : file.slice(0, file.size, 'application/pdf');
      return ownedPdf(blob, spool.remove);
    },
  };
}
