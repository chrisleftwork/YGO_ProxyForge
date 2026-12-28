// Asset modes in js/assets.js: the mode values, the path rule, the 401-path inventory against the
// tracked and present files, the URL helpers, and the processed frame cache (one load, one transparency
// pass and one shared result per resolved URL). Plain Node, no dependencies:
//   node --test tests/lossless/js_assets.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  ASSET_MODE_STANDARD,
  ASSET_MODE_LOSSLESS,
  ASSET_BASE_URL,
  AssetSourceError,
  BACK_FILES,
  LINK_ARROW_ORDER,
  LosslessAssetError,
  createConvertedArtworkAdmission,
  getAttributeAssetUrl,
  getFrameImage,
  getIconAssetUrl,
  linkFramePath,
  loadArtworkSource,
  losslessAssetPaths,
  normalizeAssetMode,
  preloadCoreAssets,
  resolveAssetPath,
  setAssetBaseUrl,
} from '../../js/assets.js';

import { buildCorsSafeImageUrls } from '../../js/api.js';
import { parseDeckInput } from '../../js/parser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const assetPaths = (pathspec, ...options) =>
  git('ls-files', '-z', ...options, '--', pathspec).split('\0').filter(Boolean).map((p) => p.replace(/^assets\//, ''));
const isAssetFile = (p) =>
  statSync(path.join(ROOT, 'assets', p), { throwIfNoEntry: false })?.isFile() === true;

test('mode values', () => {
  assert.equal(ASSET_MODE_STANDARD, 'standard');
  assert.equal(ASSET_MODE_LOSSLESS, 'lossless');
  assert.equal(normalizeAssetMode(undefined), 'standard');
  assert.equal(normalizeAssetMode(null), 'standard');
  assert.equal(normalizeAssetMode(), 'standard');
  assert.equal(normalizeAssetMode('standard'), 'standard');
  assert.equal(normalizeAssetMode('lossless'), 'lossless');
  for (const bad of ['', 'Lossless', 'STANDARD', 'Hi-Fi', 'Lo-Fi', 'hifi', 0, 1, false, true, {}, []]) {
    assert.throws(() => normalizeAssetMode(bad), TypeError, `mode ${JSON.stringify(bad)}`);
    assert.throws(() => resolveAssetPath('frames/Card-normal.webp', bad), TypeError);
    assert.throws(() => getAttributeAssetUrl('DARK', bad), TypeError);
    assert.throws(() => getIconAssetUrl('level', bad), TypeError);
  }
});

test('path rule', () => {
  const L = 'lossless';
  assert.equal(
    resolveAssetPath('frames/link frames/link-2/Card-link-BL-BR.webp', L),
    'lossless frames/link frames/link-2/Card-link-BL-BR.webp'
  );
  assert.equal(resolveAssetPath('frames/Card-normal.webp', L), 'lossless frames/Card-normal.webp');
  assert.equal(resolveAssetPath('attributes/Dark_cn.webp', L), 'lossless attributes/Dark_cn.webp');
  assert.equal(resolveAssetPath('icons/Level1_Star.png', L), 'lossless icons/Level1_Star.png');
  assert.equal(resolveAssetPath(BACK_FILES.og, L), 'lossless backs/Back_card_yugioh_OG.webp');
  // Shared files are the same in both modes
  const shared = [
    ...Object.entries(BACK_FILES).filter(([k]) => k !== 'og').map(([, v]) => v),
    'backs/thumbs/Back_card_yugioh_OG.webp',
    'LogoDark.png',
    'LogoLight.png',
    'fonts/card-title.ttf',
    'blob:http://127.0.0.1/abc',
    'data:image/png;base64,AAAA',
    'https://images.ygoprodeck.com/images/cards_cropped/123.jpg',
    'myframes/x.webp',
    'lossless frames/Card-normal.webp',
  ];
  for (const rel of shared) {
    assert.equal(resolveAssetPath(rel, L), rel, rel);
    assert.equal(resolveAssetPath(rel, 'standard'), rel, rel);
  }
  // Standard mode never changes a path
  for (const rel of ['frames/Card-normal.webp', 'attributes/Dark_cn.webp', 'icons/Equip.webp', BACK_FILES.og]) {
    assert.equal(resolveAssetPath(rel), rel);
    assert.equal(resolveAssetPath(rel, null), rel);
    assert.equal(resolveAssetPath(rel, 'standard'), rel);
  }
  assert.equal(resolveAssetPath(null, L), null);
});

test('inventory: 401 paths, equal to the tracked lossless files', () => {
  const inv = losslessAssetPaths();
  assert.equal(inv.length, 401);
  assert.equal(new Set(inv).size, 401, 'no duplicates');
  const files = assetPaths('assets/lossless *');
  assert.equal(files.length, 401);
  assert.deepEqual([...inv].sort(), [...files].sort());
  for (const p of files) assert.ok(isAssetFile(p), `missing tracked master: ${p}`);
  const count = (prefix) => inv.filter((p) => p.startsWith(prefix)).length;
  assert.equal(count('lossless frames/link frames/'), 257);
  assert.equal(count('lossless frames/link frames/Card-link-base.webp'), 1, 'one separately registered Link base');
  assert.equal(count('lossless frames/') - 257, 65);
  assert.equal(count('lossless attributes/'), 15);
  assert.equal(count('lossless icons/'), 63);
  assert.deepEqual(inv.filter((p) => p.startsWith('lossless backs/')), ['lossless backs/Back_card_yugioh_OG.webp']);
  for (let n = 1; n <= 8; n++) {
    const binom = [1, 8, 28, 56, 70, 56, 28, 8, 1][n];
    assert.equal(count(`lossless frames/link frames/link-${n}/`), binom, `link-${n}`);
  }
  // A fresh array each time: a caller cannot change the next caller's list
  inv.pop();
  assert.equal(losslessAssetPaths().length, 401);
});

test('inventory: present lossless files match the declared paths', () => {
  const present = assetPaths('assets/lossless *', '--cached', '--others', '--exclude-standard').filter(isAssetFile);
  assert.deepEqual(present.sort(), losslessAssetPaths().sort());
});

test('every master has its standard file', () => {
  const standard = new Set(assetPaths('assets'));
  for (const p of losslessAssetPaths()) {
    const counterpart = p.replace(/^lossless /, '');
    assert.ok(standard.has(counterpart), `standard file is not tracked: ${counterpart}`);
    assert.ok(isAssetFile(counterpart), `missing standard file: ${counterpart}`);
  }
});

test('Link inventory goes through linkFramePath', () => {
  const inv = new Set(losslessAssetPaths());
  for (let mask = 1; mask < 256; mask++) {
    const arrows = LINK_ARROW_ORDER.filter((_, i) => mask & (1 << i));
    // any order of the codes gives the same file
    const rel = linkFramePath([...arrows].reverse());
    assert.ok(inv.has(`lossless ${rel}`), rel);
  }
});

test('URL helpers: standard unchanged, lossless encoded once', () => {
  assert.equal(ASSET_BASE_URL, './assets');
  const attrs = ['DARK', 'LIGHT', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE', 'SPELL', 'TRAP'];
  const attrFiles = ['Dark', 'Light', 'Earth', 'Water', 'Fire', 'Wind', 'Divine', 'Spell', 'Trap'];
  attrs.forEach((a, i) => {
    const before = `./assets/attributes/${attrFiles[i]}_cn.webp`; // what HEAD returned
    assert.equal(getAttributeAssetUrl(a), before);
    assert.equal(getAttributeAssetUrl(a.toLowerCase(), 'standard'), before);
    assert.equal(getAttributeAssetUrl(a, 'lossless'), `./assets/lossless%20attributes/${attrFiles[i]}_cn.webp`);
  });
  assert.equal(getAttributeAssetUrl('NOPE'), null);
  assert.equal(getAttributeAssetUrl('', 'lossless'), null);
  const icons = {
    level: 'Level1_Star.png',
    rank: 'Rank1_Star.png',
    'dark-synchro': 'DarkSynchro1_Star.png',
    'quick-play': 'Quick-Play.webp',
    continuous: 'Continuous.webp',
    equip: 'Equip.webp',
    field: 'Field.webp',
    ritual: 'Ritual.webp',
    counter: 'Counter.webp',
  };
  for (const [k, f] of Object.entries(icons)) {
    assert.equal(getIconAssetUrl(k), `./assets/icons/${f}`);
    assert.equal(getIconAssetUrl(k, 'lossless'), `./assets/lossless%20icons/${f}`);
  }
  assert.equal(getIconAssetUrl('nope', 'lossless'), null);
});

test('LosslessAssetError', () => {
  const e = new LosslessAssetError('lossless frames/Card-normal.webp', './assets/lossless%20frames/Card-normal.webp');
  assert.ok(e instanceof Error);
  assert.ok(e instanceof LosslessAssetError);
  assert.equal(e.name, 'LosslessAssetError');
  assert.equal(e.path, 'lossless frames/Card-normal.webp');
  assert.equal(e.url, './assets/lossless%20frames/Card-normal.webp');
});

// ---- Processed frame cache -------------------------------------------------------------------
// A fake Image and canvas stand in for the browser. Every setting of an image src is a load, every
// getImageData is one transparency pass (ensureFrameTransparency reads the frame once), and
// every putImageData is a punched-out frame. Each test uses a base URL of its own, so the module's
// caches never carry over between tests.

const W = 40;
const H = 60;

// A dark frame with an opaque white artwork window around the point the flood fill starts from
// (50% of the width, 44% of the height); lossless gets a tint so the two modes differ in pixels.
function framePicture(tint, transparentWindow = false) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const window = x >= 6 && x < 34 && y >= 12 && y < 42;
      data.set(window ? [255, 255, 255, transparentWindow ? 0 : 255] : [30 + tint, 30, 30, 255], o);
    }
  }
  return { naturalWidth: W, naturalHeight: H, data };
}

const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pixelsOf = (frame) => hashOf(frame.result ?? frame.data);

let baseSeq = 0;

// Runs body(env) with the fake browser installed (fetch, Image, object URLs, canvas), then puts
// everything back.
async function withBrowser(body) {
  const had = { fetch: 'fetch' in globalThis, Image: 'Image' in globalThis, document: 'document' in globalThis };
  const saved = {
    fetch: globalThis.fetch,
    Image: globalThis.Image,
    document: globalThis.document,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
    warn: console.warn,
  };
  const env = {
    gets: [], // every url fetched
    modes: [], // { url, cache } of every fetch: the cache mode asked for
    reads: 0,
    puts: 0,
    failing: false, // true: every load fails
    special: [], // [matches(url), makePicture()]: a decoded raster of the test's own for matching urls
    base: () => `./cache-${++baseSeq}`,
    getsOf: (needle) => env.gets.filter((u) => u.includes(needle)).length,
    clear() {
      env.gets.length = 0;
      env.modes.length = 0;
      env.reads = 0;
      env.puts = 0;
    },
  };
  // The page's loads: fetch returns a WebP whose bytes name a stored picture (RIFF header with a
  // correct declared size, then the picture's id); the Image double decodes the Blob behind the
  // object URL back to that stored picture.
  const store = new Map();
  const objectPictures = new Map();
  let nextId = 1;
  let nextObjectUrl = 1;
  const pictures = (url) => {
    const own = env.special.find(([matches]) => matches(url));
    if (own) return own[1]();
    if (url.includes('Card-token.webp')) return framePicture(0, true);
    return framePicture(url.includes('lossless') ? 40 : 0);
  };
  const webpWith = (id) => {
    const bytes = new Uint8Array(20);
    const view = new DataView(bytes.buffer);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    view.setUint32(4, 12, true); // declared: 'WEBP' plus the 8 bytes below, so 8 + 12 = 20 bytes
    bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    view.setUint32(16, id, true);
    return bytes;
  };
  globalThis.fetch = async (url, init) => {
    env.gets.push(url);
    env.modes.push({ url, cache: init?.cache });
    if (env.failing) return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) };
    const id = nextId++;
    store.set(id, pictures(url));
    const bytes = webpWith(id);
    return { ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer };
  };
  URL.createObjectURL = (blob) => {
    const url = `blob:asset-test-${nextObjectUrl++}`;
    blob.arrayBuffer().then((buffer) => {
      const id = new DataView(buffer).getUint32(16, true);
      objectPictures.set(url, store.get(id));
    });
    return url;
  };
  URL.revokeObjectURL = (url) => objectPictures.delete(url);
  globalThis.Image = class {
    set src(url) {
      this._src = url;
      setImmediate(() => {
        const pic = objectPictures.get(url);
        if (!pic) return this.onerror?.(new Error('unknown test object URL'));
        this.naturalWidth = pic.naturalWidth;
        this.naturalHeight = pic.naturalHeight;
        this.width = pic.naturalWidth;
        this.height = pic.naturalHeight;
        this.data = new Uint8ClampedArray(pic.data);
        this.onload?.();
      });
    }
    get src() { return this._src; }
  };
  globalThis.document = {
    createElement() {
      const canvas = {};
      let picture;
      canvas.getContext = () => ({
        drawImage(p) { picture = p; },
        getImageData() { env.reads++; return { data: new Uint8ClampedArray(picture.data) }; },
        putImageData(d) { env.puts++; canvas.result = d.data; },
      });
      return canvas;
    },
  };
  console.warn = () => {};
  try {
    await body(env);
  } finally {
    setAssetBaseUrl('./assets');
    console.warn = saved.warn;
    if (had.fetch) globalThis.fetch = saved.fetch; else delete globalThis.fetch;
    if (had.Image) globalThis.Image = saved.Image; else delete globalThis.Image;
    if (had.document) globalThis.document = saved.document; else delete globalThis.document;
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  }
}

const many = (n, make) => Array.from({ length: n }, make);

test('frame cache: concurrent cold callers share one load, one pass and one result (both modes)', async () => {
  await withBrowser(async (env) => {
    for (const mode of ['standard', 'lossless']) {
      // One caller on its own gives the pixels every concurrent caller must get
      setAssetBaseUrl(env.base());
      const single = await getFrameImage('effect', null, mode);
      assert.equal(env.reads, 1);
      const expected = pixelsOf(single);
      env.clear();

      setAssetBaseUrl(env.base());
      const frames = await Promise.all(many(30, () => getFrameImage('effect', null, mode)));
      assert.equal(env.gets.length, 1, `${mode}: one raw load`);
      assert.equal(env.reads, 1, `${mode}: one transparency pass`);
      assert.equal(env.puts, 1);
      assert.equal(new Set(frames).size, 1, `${mode}: one shared object`);
      assert.equal(pixelsOf(frames[0]), expected, `${mode}: same pixels as a single caller`);
      assert.notEqual(frames[0].result, undefined, 'the artwork window was punched out');
      const alphaAt = (x, y) => frames[0].result[(y * W + x) * 4 + 3];
      assert.equal(alphaAt(20, 26), 0, 'the artwork window is transparent');
      assert.equal(alphaAt(0, 0), 255, 'the frame around it stays opaque');

      // Warm: no load, no pass, the same object
      env.clear();
      const again = await Promise.all(many(30, () => getFrameImage('effect', null, mode)));
      assert.equal(env.gets.length + env.reads + env.puts, 0, `${mode}: warm adds no work`);
      assert.ok(again.every((f) => f === frames[0]));
      assert.equal(await getFrameImage('effect', null, mode), frames[0]);
      assert.equal(env.gets.length + env.reads, 0);
    }
  });
});

test('frame cache: a frame that is already transparent is shared too', async () => {
  await withBrowser(async (env) => {
    for (const mode of ['standard', 'lossless']) {
      setAssetBaseUrl(env.base());
      env.clear();
      const frames = await Promise.all(many(12, () => getFrameImage('token', null, mode)));
      assert.equal(env.gets.length, 1);
      assert.equal(env.reads, 1);
      assert.equal(env.puts, 0, 'nothing to punch out');
      assert.equal(new Set(frames).size, 1);
      assert.equal(frames[0].data.length, W * H * 4, 'the loaded image itself');
    }
  });
});

test('frame cache: standard and lossless stay separate entries', async () => {
  await withBrowser(async (env) => {
    setAssetBaseUrl(env.base());
    const batch = (mode) => Promise.all(many(10, () => getFrameImage('effect', null, mode)));
    const [low, high] = await Promise.all([batch('standard'), batch('lossless')]);
    assert.equal(env.gets.length, 2);
    assert.equal(env.getsOf('/lossless%20frames/'), 1);
    assert.equal(env.reads, 2);
    assert.equal(new Set(low).size, 1);
    assert.equal(new Set(high).size, 1);
    assert.notEqual(low[0], high[0]);
    assert.notEqual(pixelsOf(low[0]), pixelsOf(high[0]));
    // Each is warm by itself, and neither load brought the other
    env.clear();
    assert.equal(await getFrameImage('effect', null), low[0]);
    assert.equal(await getFrameImage('effect', null, 'standard'), low[0]);
    assert.equal(await getFrameImage('effect', null, 'lossless'), high[0]);
    assert.equal(env.gets.length + env.reads, 0);
  });
});

test('frame cache: a lossless failure reaches every waiter, is not kept, and a concurrent retry works', async () => {
  await withBrowser(async (env) => {
    setAssetBaseUrl(env.base());
    env.failing = true;
    const failed = await Promise.allSettled(many(6, () => getFrameImage('effect', null, 'lossless')));
    assert.equal(failed.length, 6);
    for (const r of failed) {
      assert.equal(r.status, 'rejected');
      assert.ok(r.reason instanceof LosslessAssetError);
      assert.match(r.reason.url, /lossless%20frames\/Card-effect\.webp$/);
    }
    assert.equal(env.gets.length, 1, 'one failed load for six waiters');
    assert.equal(env.reads, 0);

    env.failing = false;
    env.clear();
    const retried = await Promise.all(many(6, () => getFrameImage('effect', null, 'lossless')));
    assert.equal(env.gets.length, 1, 'the failure was not kept: a fresh load');
    assert.equal(env.reads, 1);
    assert.equal(new Set(retried).size, 1);
    assert.equal(retried[0].result.length, W * H * 4);
    env.clear();
    assert.equal(await getFrameImage('effect', null, 'lossless'), retried[0]);
    assert.equal(env.gets.length + env.reads, 0);
  });
});

test('frame cache: a standard failure rejects every waiter with AssetSourceError, is not kept, and a concurrent retry works', async () => {
  await withBrowser(async (env) => {
    setAssetBaseUrl(env.base());
    env.failing = true;
    const failed = await Promise.allSettled(many(6, () => getFrameImage('effect', null, 'standard')));
    for (const r of failed) {
      assert.equal(r.status, 'rejected');
      assert.ok(r.reason instanceof AssetSourceError && !(r.reason instanceof LosslessAssetError));
      assert.equal(r.reason.variant, 'standard');
      assert.equal(r.reason.reason, 'load');
    }
    assert.equal(env.gets.length, 1);
    assert.equal(env.reads, 0);

    env.failing = false;
    env.clear();
    const retried = await Promise.all(many(6, () => getFrameImage('effect', null)));
    assert.equal(env.gets.length, 1);
    assert.equal(env.reads, 1);
    assert.equal(new Set(retried).size, 1);
    assert.notEqual(retried[0], null);
    // A lossless failure leaves the standard frame alone
    env.failing = true;
    await assert.rejects(getFrameImage('effect', null, 'lossless'), LosslessAssetError);
    env.failing = false;
    env.clear();
    assert.equal(await getFrameImage('effect', null, 'standard'), retried[0]);
    assert.equal(env.gets.length + env.reads, 0);
  });
});

test('frame cache: rapid on/off/on switching keeps one result per mode', async () => {
  await withBrowser(async (env) => {
    setAssetBaseUrl(env.base());
    // Three switches before any load has come back
    const on = () => Promise.all(many(8, () => getFrameImage('effect', null, 'lossless')));
    const off = () => Promise.all(many(8, () => getFrameImage('effect', null, 'standard')));
    const [a, b, c] = await Promise.all([on(), off(), on()]);
    assert.equal(env.gets.length, 2);
    assert.equal(env.reads, 2);
    const first = a[0];
    assert.ok([...a, ...c].every((f) => f === first), 'every Hi-Fi caller has the same object');
    assert.ok(b.every((f) => f === b[0]));
    assert.notEqual(first, b[0]);

    // And after they have settled, one more round of switching adds nothing
    env.clear();
    for (const mode of ['lossless', 'standard', 'lossless', 'standard', 'lossless']) {
      const f = await getFrameImage('effect', null, mode);
      assert.equal(f, mode === 'lossless' ? first : b[0]);
    }
    assert.equal(env.gets.length + env.reads, 0);
  });
});

test('frame cache: after standard preload, a deck of same-frame tiles processes each Hi-Fi URL once', async () => {
  await withBrowser(async (env) => {
    // 30 tiles: Effect, Normal, Spell and a Link frame lit two ways round that is one file
    const tile = (i) => {
      const type = ['effect', 'normal', 'spell', 'link', 'link'][i % 5];
      return type === 'link' ? ['link', i % 2 ? ['T', 'TL'] : ['TL', 'T']] : [type, null];
    };
    // The pixels one caller on its own gets for each of the four Hi-Fi frames
    setAssetBaseUrl(env.base());
    const expected = [];
    for (let i = 0; i < 4; i++) expected.push(pixelsOf(await getFrameImage(...tile(i), 'lossless')));

    setAssetBaseUrl(env.base());
    env.clear();
    await preloadCoreAssets();
    assert.equal(env.reads, 8, 'startup passes over the 8 preloaded standard frames');
    assert.equal(env.puts, 8);
    const preloaded = await getFrameImage('effect', null);
    const deck = (mode) => Promise.all(many(30, (_, i) => getFrameImage(...tile(i), mode)));

    // Tile i shares its frame with tile i % 5, except the second Link tile, which shares the first's
    const sameFrame = (frames) => frames.every((f, i) => f === frames[i % 5 === 4 ? 3 : i % 5]);
    const sameObjects = (frames, before) => frames.every((f, i) => f === before[i]);

    env.clear();
    const hifi = await deck('lossless');
    assert.equal(env.gets.length, 4, 'one load per resolved URL');
    assert.equal(new Set(env.gets).size, 4);
    assert.equal(env.getsOf('/lossless%20frames/'), 4);
    assert.equal(env.reads, 4, 'one transparency pass per resolved URL');
    assert.equal(env.puts, 4);
    assert.equal(new Set(hifi).size, 4, 'one shared object per resolved URL');
    assert.ok(sameFrame(hifi));
    for (let i = 0; i < 4; i++) assert.equal(pixelsOf(hifi[i]), expected[i], `tile ${i}: same pixels as a single caller`);

    // Back to Lo-Fi: the preloaded frames are warm; only the Link frame is new
    env.clear();
    const lofi = await deck('standard');
    assert.equal(env.gets.length, 1);
    assert.equal(env.reads, 1);
    assert.equal(lofi[0], preloaded);
    assert.equal(new Set(lofi).size, 4);
    assert.ok(sameFrame(lofi));

    // And back and forth again: nothing is left to do, and every tile gets the very same object
    env.clear();
    assert.ok(sameObjects(await deck('lossless'), hifi));
    assert.ok(sameObjects(await deck('standard'), lofi));
    assert.equal(env.gets.length + env.reads + env.puts, 0);
  });
});

test('frame cache: tiles that ask while the standard preload is still loading share its frames', async () => {
  await withBrowser(async (env) => {
    setAssetBaseUrl(env.base());
    const [, tiles] = await Promise.all([
      preloadCoreAssets(),
      Promise.all(many(30, (_, i) => getFrameImage(['effect', 'normal', 'spell'][i % 3]))),
    ]);
    assert.equal(env.reads, 8, 'still one pass per preloaded frame');
    assert.equal(env.puts, 8);
    assert.equal(env.getsOf('/frames/'), 8);
    assert.equal(new Set(tiles).size, 3);
    env.clear();
    assert.equal(await getFrameImage('effect', null), tiles[0]);
    assert.equal(await getFrameImage('normal', null, 'standard'), tiles[1]);
    assert.equal(env.gets.length + env.reads, 0);
  });
});

// ---- Source checks before a frame is used (T04-2, GH-03) ----------------------------------------
// The file's response and decode prove nothing on their own: a 300-byte WebP can answer 200 and
// decode as fully transparent. The native raster of a required full frame is checked before
// processing, and a refused frame is not cached, so a repaired file is read fresh.

const picture = (fill) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) data.set(fill(x, y), (y * W + x) * 4);
  }
  return { naturalWidth: W, naturalHeight: H, data };
};
const EMPTY = () => picture(() => [0, 0, 0, 0]);

// The Effect frame at this mode's URL only: the Hi-Fi URL ends in "%20frames/Card-effect.webp", so
// the Lo-Fi suffix "/frames/Card-effect.webp" never matches it
const effectUrlOf = (mode) => (url) =>
  url.endsWith(mode === 'lossless' ? 'lossless%20frames/Card-effect.webp' : '/frames/Card-effect.webp');

for (const [name, make] of [['decodes fully transparent', EMPTY]]) {
  test(`source check: an Effect frame that ${name} is refused before it is cached, in both modes; a repaired file is then read fresh`, async () => {
    await withBrowser(async (env) => {
      for (const mode of ['standard', 'lossless']) {
        const isEffect = effectUrlOf(mode);
        setAssetBaseUrl(env.base());
        env.special = [[isEffect, make]];
        env.clear();
        // Refused as invalid in this mode's own variant (no substitution inside the source)
        await assert.rejects(
          getFrameImage('effect', null, mode),
          (e) => e instanceof AssetSourceError && e.variant === mode && e.reason === 'invalid'
        );
        assert.equal(env.gets.length, 1, `${mode}: one load`);
        // Not cached: the next caller asks again, and a healthy file is then used
        env.special = [];
        env.clear();
        const fixed = await getFrameImage('effect', null, mode);
        assert.notEqual(fixed, null, `${mode}: the repaired file is used`);
        assert.equal(env.gets.length, 1, `${mode}: a fresh read`);
        assert.equal((fixed.result ?? fixed.data).length, W * H * 4);
        env.clear();
        assert.equal(await getFrameImage('effect', null, mode), fixed);
        assert.equal(env.gets.length + env.reads, 0);
      }
    });
  });
}

test('source check: a clear window inside an opaque frame passes in both modes, and the window stays clear', async () => {
  await withBrowser(async (env) => {
    for (const mode of ['standard', 'lossless']) {
      setAssetBaseUrl(env.base());
      env.special = [[effectUrlOf(mode), () => framePicture(mode === 'lossless' ? 40 : 0, true)]];
      const frame = await getFrameImage('effect', null, mode);
      assert.notEqual(frame, null, `${mode}: the clear window is a real window, not an empty frame`);
      // An already clear window needs no punching, so the pixels are the loaded ones (no result)
      const alphaAt = (x, y) => (frame.result ?? frame.data)[(y * W + x) * 4 + 3];
      assert.equal(alphaAt(20, 26), 0, `${mode}: the window is clear`);
      assert.equal(alphaAt(0, 0), 255, `${mode}: the frame around it is opaque`);
    }
  });
});

test('a new Load reacquires a retired Tatsunecro picture without an explicit Retry', async (t) => {
  const [padded, plain] = ['03096468', '3096468'].map((passcode) =>
    parseDeckInput(`#main\n${passcode}\n#extra\n!side`)[0]);
  assert.equal(padded.query, plain.query);
  assert.equal(padded.raw, '03096468');
  const id = plain.query;
  const selectedAddress = `https://images.ygoprodeck.com/images/cards_cropped/${id}.jpg`;
  const { primary } = buildCorsSafeImageUrls(selectedAddress);
  const row = Object.freeze({ id: Number(id), image_url_cropped: selectedAddress });
  const cardJson = Object.freeze({ id: Number(id), card_images: Object.freeze([row]) });
  const selection = Object.freeze({ cardId: id, selectedId: id, address: selectedAddress, artworkUrl: primary, artIndex: 0 });
  // The production header reader sees 1×1 JPEG dimensions. The two browser decoders are
  // mocked here; this test exercises acquisition and retirement of the actual response.
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 0xff, 0xd9);
  const savedFetch = globalThis.fetch;
  const savedImage = globalThis.Image;
  const savedDecode = globalThis.createImageBitmap;
  t.after(() => {
    globalThis.fetch = savedFetch;
    globalThis.Image = savedImage;
    globalThis.createImageBitmap = savedDecode;
  });
  let directRequests = 0;
  let convertedRequests = 0;
  let proxyAvailable = true;
  globalThis.fetch = async (address) => {
    if (String(address) === selectedAddress) {
      directRequests++;
      throw new TypeError('CORS blocked the direct response');
    }
    assert.equal(String(address), primary);
    convertedRequests++;
    const response = new Response(proxyAvailable ? jpeg : null, {
      status: proxyAvailable ? 200 : 503,
      headers: { 'content-type': 'image/jpeg' },
    });
    Object.defineProperty(response, 'url', { value: primary });
    Object.defineProperty(response, 'type', { value: 'cors' });
    return response;
  };
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  globalThis.Image = class {
    width = 1;
    height = 1;
    naturalWidth = 1;
    naturalHeight = 1;
    srcset = '';
    complete = true;
    set src(url) {
      this.currentSrc = url;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this.currentSrc; }
    removeAttribute() { this.currentSrc = ''; }
  };

  const root = {};
  function acquire(acquisition) {
    const controller = new AbortController();
    const admission = createConvertedArtworkAdmission({
      root, acquisition, cardJson, selection, canvas: {},
      signal: controller.signal, isCurrent: () => true, deadlineMs: Date.now() + 2000,
    });
    return {
      result: loadArtworkSource(primary, selectedAddress, { convertedArtworkAdmission: admission }),
      retire: () => controller.abort(),
    };
  }
  const firstAction = {};
  const first = acquire(firstAction);
  const sameLoad = acquire(firstAction);
  const [firstArt, sharedArt] = await Promise.all([first.result, sameLoad.result]);
  assert.equal(firstArt.branch, 'converted-catalog');
  assert.equal(sharedArt.image, firstArt.image);
  assert.equal(convertedRequests, 1);
  first.retire();
  sameLoad.retire();
  assert.equal(firstArt.converted.isCurrent(), false);

  const reloaded = acquire({});
  const secondArt = await reloaded.result;
  assert.equal(secondArt.branch, 'converted-catalog');
  assert.equal(convertedRequests, 2);
  reloaded.retire();

  proxyAvailable = false;
  const failedAction = {};
  const failed = acquire(failedAction);
  assert.equal((await failed.result).branch, 'missing');
  const sameFailedLoad = acquire(failedAction);
  assert.equal((await sameFailedLoad.result).branch, 'missing');
  assert.equal(convertedRequests, 3);
  failed.retire();
  sameFailedLoad.retire();
  proxyAvailable = true;

  const afterFailure = acquire({});
  assert.equal((await afterFailure.result).branch, 'converted-catalog');
  assert.equal(convertedRequests, 4);
  assert.equal(directRequests, 4);
  afterFailure.retire();
});
