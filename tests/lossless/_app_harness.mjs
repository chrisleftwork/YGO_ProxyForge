// Harness for the app-level lossless tests: a no-store static server for the app (with switches
// that hide, fail, delay or replace chosen files, so no file is ever changed), headless Chrome over
// CDP, and page-side helpers that record what the app paints and exports. No dependencies; needs
// Node 22+ and Google Chrome or Chromium (set CHROME to its binary if it is not found).
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/opt/pw-browsers/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  return candidates.find((c) => c && fs.existsSync(c) && fs.statSync(c).isFile()) ?? null;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.otf': 'font/otf', '.OTF': 'font/otf',
  '.ico': 'image/x-icon',
};

/**
 * Starts `server` listening on a free loopback port. Resolves with its address once it listens;
 * rejects with the server's own startup error (EADDRINUSE, EPERM and the like) when it cannot, so a
 * busy or denied port fails the setup at once instead of leaving it waiting. The handlers it adds
 * are removed again either way.
 */
export function listenLocal(server, port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const listening = () => {
      server.removeListener('error', failed);
      resolve(server.address());
    };
    const failed = (err) => {
      server.removeListener('listening', listening);
      reject(err);
    };
    server.once('error', failed);
    server.once('listening', listening);
    server.listen(port, host);
  });
}

/**
 * For the setup tests: until restore(), http.createServer makes a stand-in that never opens a
 * socket. Its listen ends on a later turn of the event loop, as a real bind does: with 'listening'
 * when `outcome` is 'ok', else with an 'error' event carrying that code ('EADDRINUSE', 'EPERM'). A
 * stand-in with no 'error' listener then stays pending instead of crashing the run (a real server
 * would throw). Each stand-in records errorListeners (at that moment), unhandled and closes.
 */
export function fakeListen(outcome) {
  const real = http.createServer;
  const made = [];
  http.createServer = () => {
    const s = new EventEmitter();
    Object.assign(s, {
      closes: 0,
      errorListeners: null,
      unhandled: false,
      listening: false,
      listen(...args) {
        // As net.Server: a callback is a one-time 'listening' listener
        const cb = args.find((a) => typeof a === 'function');
        if (cb) s.once('listening', cb);
        setImmediate(() => {
          s.errorListeners = s.listenerCount('error');
          if (outcome === 'ok') {
            s.listening = true;
            s.emit('listening');
          } else if (s.errorListeners === 0) s.unhandled = true;
          else s.emit('error', Object.assign(new Error(`listen ${outcome}: 127.0.0.1 (injected)`), { code: outcome, syscall: 'listen' }));
        });
        return s;
      },
      address: () => ({ address: '127.0.0.1', family: 'IPv4', port: 9 }),
      close(cb) {
        s.closes++;
        s.listening = false;
        setImmediate(() => cb?.());
        return s;
      },
      closeAllConnections() {},
    });
    made.push(s);
    return s;
  };
  return { made, restore: () => { http.createServer = real; } };
}

/**
 * Serves `root` under `prefix` (a static subpath, as on a project page) on a free local port, with
 * Cache-Control: no-store, Content-Type and Content-Length, for HEAD and GET.
 * `rules` (a Map, changeable at any time) maps a path relative to root to what to do instead:
 *   { hide: true }       404 for HEAD and GET (a missing file)
 *   { failGet: true }    HEAD answers as usual, GET is 404 (a file removed after the check)
 *   { html: true }       200 text/html with index.html (a host's fallback page)
 *   { empty: true }      200 with the right type and no bytes
 *   { delayHead: ms }    HEAD answered after ms
 *   { delayGet: ms }     GET answered after ms
 *   { holdGet: true }    GET answered only once release(rel) is called (a manual gate; see held)
 *   { transform: fn }    the file's text passed through fn(text) (a changed copy, served from memory)
 * log holds every request: { method, rel, status, bytes } (status stays 0 until it is answered).
 * held(rel) counts the GETs of rel waiting at the gate of its current holdGet rule; release(rel)
 * opens that gate: the waiting GETs are answered, and so are later ones while that rule is set (a
 * new rule object brings a new, closed gate). close() opens every gate first. Rejects with the
 * original error when the port cannot be opened (see listenLocal).
 */
export function startStatic({ root = REPO, prefix = '/sub/app/' } = {}) {
  const rules = new Map();
  const log = [];
  // Every gate made, kept on its rule as rule.gate: { waiting, open, promise, open() }
  const gates = new Set();
  const gateOf = (rule) => {
    if (!rule.gate) {
      const g = { waiting: 0, isOpen: false };
      g.promise = new Promise((r) => {
        g.open = () => { g.isOpen = true; r(); };
      });
      Object.defineProperty(rule, 'gate', { value: g, enumerable: false });
      gates.add(g);
    }
    return rule.gate;
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const entry = { method: req.method, rel: null, status: 0, bytes: 0 };
    log.push(entry);
    const end = (status, headers = {}, body = null) => {
      entry.status = status;
      res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
      if (body && req.method !== 'HEAD') {
        entry.bytes = body.length;
        res.end(body);
      } else res.end();
    };
    let pathname;
    try {
      pathname = decodeURIComponent(u.pathname);
    } catch {
      return end(400);
    }
    if (!pathname.startsWith(prefix)) return end(404, { 'Content-Type': 'text/plain' }, Buffer.from('not here'));
    let rel = pathname.slice(prefix.length);
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    entry.rel = rel;
    if (rel.split('/').includes('..')) return end(400);
    const rule = rules.get(rel) ?? {};
    if (req.method === 'HEAD' && rule.delayHead) await sleep(rule.delayHead);
    if (req.method === 'GET' && rule.delayGet) await sleep(rule.delayGet);
    if (req.method === 'GET' && rule.holdGet) {
      const g = gateOf(rule);
      g.waiting++;
      await g.promise;
      g.waiting--;
    }
    if (rule.hide || (rule.failGet && req.method === 'GET')) {
      return end(404, { 'Content-Type': 'text/plain' }, Buffer.from('missing'));
    }
    if (rule.html) {
      const html = fs.readFileSync(path.join(root, 'index.html'));
      return end(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length }, html);
    }
    const file = path.join(root, rel);
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return end(404, { 'Content-Type': 'text/plain' }, Buffer.from('not found'));
    }
    if (!st.isFile()) return end(404, { 'Content-Type': 'text/plain' }, Buffer.from('not a file'));
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    if (rule.empty) return end(200, { 'Content-Type': type, 'Content-Length': 0 });
    if (rule.transform) {
      const changed = Buffer.from(rule.transform(fs.readFileSync(file, 'utf8')));
      return end(200, { 'Content-Type': type, 'Content-Length': changed.length }, req.method === 'HEAD' ? null : changed);
    }
    const body = req.method === 'HEAD' ? null : fs.readFileSync(file);
    if (req.method === 'HEAD') {
      entry.status = 200;
      res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': type, 'Content-Length': st.size });
      return res.end();
    }
    return end(200, { 'Content-Type': type, 'Content-Length': st.size }, body);
  });
  server.keepAliveTimeout = 1000;
  return listenLocal(server).then(({ port }) => {
    let closing = null;
    return {
      port,
      base: `http://127.0.0.1:${port}${prefix}`,
      rules,
      log,
      held: (rel) => rules.get(rel)?.gate?.waiting ?? 0,
      release: (rel) => {
        const rule = rules.get(rel);
        if (!rule?.holdGet) throw new Error(`no holdGet rule for ${rel}`);
        gateOf(rule).open();
      },
      // Closes once, however often it is called
      close: () => (closing ??= new Promise((r) => {
        for (const g of gates) g.open();
        server.closeAllConnections?.();
        server.close(() => r());
      })),
    };
  });
}

/**
 * Runs in every page before its own scripts: a jsPDF stand-in that records each document's images
 * by page and its save (the CDN copy is blocked), a count of each canvas's paints (the renderer sets
 * a canvas's size once per finished drawing), and the server path's PDF download captured instead
 * of saved. A test with a download directory uses the app's own PDF code and saves its files there.
 */
const pageInit = (downloadPath) => String.raw`
(() => {
  window.__pdfs = [];
  function FakePDF(opts) {
    const rec = { opts, pages: [[]], saved: null };
    window.__pdfs.push(rec);
    this.addImage = (data, type, x, y, w, h) => { rec.pages[rec.pages.length - 1].push({ data, type, x, y, w, h }); return this; };
    this.addPage = () => { rec.pages.push([]); return this; };
    for (const name of ['line', 'rect', 'setDrawColor', 'setLineWidth', 'setFillColor']) this[name] = () => this;
    this.save = (name) => { rec.saved = name; };
    // T04-COMPAT: an adapter that builds the file itself asks for it as a Blob. A small PDF-typed
    // sentinel, not a document: making it is never a download (only an intercepted click is)
    this.output = (type) => {
      if (type !== 'blob') throw new Error('FakePDF.output(' + type + ') is not supported');
      return new Blob(['%PDF-1.4\n% FakePDF sentinel, not a document\n'], { type: 'application/pdf' });
    };
  }
  if (${!downloadPath}) Object.defineProperty(window, 'jspdf', { value: { jsPDF: FakePDF }, writable: false, configurable: false });
  const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
  Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
    configurable: true,
    get() { return width.get.call(this); },
    set(v) {
      this.__paints = (this.__paints || 0) + 1;
      // Card drawings on a canvas outside the page (813 px wide): the PDF's own renders and the
      // edit dialog's draft
      if (!this.isConnected && !this.__helper && Number(v) === 813) window.__offscreenPaints = (window.__offscreenPaints || 0) + 1;
      width.set.call(this, v);
    },
  });
  // The bodies the page sends to the local server's PDF export
  window.__exportBodies = [];
  const fetch_ = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input?.url;
    if (/\/api\/export-pdf$/.test(url || '') && init?.body) window.__exportBodies.push(JSON.parse(init.body));
    return fetch_(input, init);
  };
  // Every time the Lo-Fi / Hi-Fi switch's group is shown (it starts hidden)
  window.__groupShown = [];
  document.addEventListener('DOMContentLoaded', () => {
    const group = document.getElementById('asset-mode-group');
    if (!group) return;
    if (!group.hidden) window.__groupShown.push(performance.now());
    new MutationObserver(() => { if (!group.hidden) window.__groupShown.push(performance.now()); })
      .observe(group, { attributes: true, attributeFilter: ['hidden'] });
  });
  window.__downloads = [];
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (obj) => {
    if (obj instanceof Blob && /pdf/.test(obj.type)) window.__downloads.push(obj);
    return createObjectURL(obj);
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__anchorDownloads = (window.__anchorDownloads || 0) + 1;
      if (${!downloadPath}) return;
    }
    return click.call(this);
  };
})();
`;

/** Resolves true once proc has exited (at once if it already has), false after ms. */
function exited(proc, ms) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return resolve(true);
    const done = () => { clearTimeout(t); resolve(true); };
    const t = setTimeout(() => { proc.removeListener('exit', done); resolve(false); }, ms);
    proc.once('exit', done);
  });
}

/**
 * Launches headless Chrome with a throwaway profile and opens one tab, driven over CDP. Until its
 * last setup command has succeeded, launchChrome owns what it started: if Chrome cannot be started
 * or reached in time, or a setup command fails (an error reply, a lost connection, or no reply to
 * the setup within 10 s), the connection is closed, Chrome stopped and waited for, its profile
 * removed, and the first error thrown.
 */
export async function launchChrome({ blockExternal = true, downloadPath } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome not found (set CHROME)');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pf3-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,1000', 'about:blank'],
    { stdio: 'ignore' });
  // A binary that cannot be run reports it here, not as a throw
  let spawnError = null;
  proc.once('error', (e) => { spawnError = e; });
  let ws;
  // Closes the connection, stops Chrome and waits for it to exit (SIGKILL after 5 s), then removes
  // its profile. Once, however often it is called: a failed setup and page.close() share it
  let closing = null;
  const close = () => (closing ??= (async () => {
    try { ws?.close(); } catch {}
    proc.kill();
    if (proc.pid !== undefined && !(await exited(proc, 5000))) {
      proc.kill('SIGKILL');
      await exited(proc, 5000);
    }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  })());
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 150 && !fs.existsSync(portFile) && !spawnError && proc.exitCode === null; i++) await sleep(100);
    if (spawnError) throw spawnError;
    if (!fs.existsSync(portFile)) throw new Error(`Chrome did not start (exit code ${proc.exitCode}, no DevToolsActivePort)`);
    await sleep(200);
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,
      { method: 'PUT', signal: AbortSignal.timeout(10000) })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      const t = setTimeout(() => j(new Error('Chrome did not answer over CDP in 10 s')), 10000);
      ws.onopen = () => { clearTimeout(t); r(); };
      ws.onerror = (e) => { clearTimeout(t); j(e.error ?? new Error('CDP connection failed')); };
    });
  } catch (err) {
    await close();
    throw err;
  }
  let id = 0;
  const pending = new Map();
  const handlers = [];
  const errors = [];
  const console_ = [];
  const requests = [];
  // Set once the connection is lost (or the setup ran out of time): the commands still waiting for
  // a reply, and any sent after, fail with it
  let lost = null;
  const drop = (err) => {
    lost ??= err;
    for (const { reject } of pending.values()) reject(lost);
    pending.clear();
  };
  ws.onerror = (e) => drop(e?.error ?? new Error('CDP connection failed'));
  ws.onclose = (e) => drop(new Error(`Chrome closed the CDP connection (code ${e?.code})`));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map((a) => a.value ?? a.description).join(' ');
      console_.push({ type: m.params.type, text });
      if (m.params.type === 'error') errors.push(text);
    } else if (m.method === 'Network.requestWillBeSent') {
      requests.push({ method: m.params.request.method, url: m.params.request.url });
    }
    for (const [ev, fn] of handlers) if (ev === m.method) fn(m.params);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (lost) return reject(lost);
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const deadline = setTimeout(() => drop(new Error('Chrome did not finish its setup over CDP in 10 s')), 10000);
  try {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    // Only the local servers: the jsPDF CDN, the card service and the like are out of reach
    if (blockExternal) await send('Network.setBlockedURLs', { urls: ['https://*', 'http://*.com/*', 'http://*.io/*'] });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (downloadPath) await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: pageInit(downloadPath) });
  } catch (err) {
    await close();
    throw err;
  } finally {
    clearTimeout(deadline);
  }

  const page = {
    errors,
    console: console_,
    requests,
    send,
    on: (ev, fn) => handlers.push([ev, fn]),
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, ms = 30000, what = expression) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await page.eval(expression)) return true;
        await sleep(100);
      }
      throw new Error(`timed out waiting for ${what}`);
    },
    async goto(url) {
      errors.length = 0;
      console_.length = 0;
      requests.length = 0;
      const loaded = new Promise((r) => handlers.push(['Page.loadEventFired', r]));
      await send('Page.navigate', { url });
      await loaded;
      // init() has run its first part once the total badge is written
      await page.waitFor(`!!document.querySelector('#total-cards-badge')?.textContent.trim()`, 20000, 'app start');
      await page.eval(PAGE_HELPERS);
    },
    // Closes once, however often it is called
    close,
  };
  return page;
}

/**
 * The app tests' setup: the static server, then Chrome, never Chrome when the server could not
 * start. Rejects with the first step's own error, after closing whatever had started. close()
 * stops both, once, however often it is called. start and launch are replaceable for its tests.
 */
export async function startApp({ start = startStatic, launch = launchChrome } = {}) {
  const srv = await start();
  let page;
  try {
    page = await launch();
  } catch (err) {
    await srv.close();
    throw err;
  }
  let closing = null;
  return {
    srv,
    page,
    close: () => (closing ??= (async () => {
      try {
        await page.close();
      } finally {
        await srv.close();
      }
    })()),
  };
}

/**
 * Page-side helpers, installed after each load: tile and sheet pixels (always copied to a fresh
 * canvas first, so no app canvas is read back), snapshots and their comparison, and the UI steps
 * that add custom cards.
 */
const PAGE_HELPERS = String.raw`
(() => {
  const H = (window.__h = {});
  H.tiles = () => [...document.querySelectorAll('#preview-grid .proxy-card-item canvas:not(.proxy-wording-paint)')];
  H.sheets = () => [...document.querySelectorAll('#print-preview canvas')];
  H.pixels = (canvas) => {
    const c = document.createElement('canvas');
    c.__helper = true;
    c.width = canvas.width; c.height = canvas.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, c.width, c.height);
  };
  H.hash = async (img) => {
    const d = await crypto.subtle.digest('SHA-256', img.data);
    return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  H.snaps = {};
  H.snap = async (name, which = 'tiles') => {
    const list = (which === 'tiles' ? H.tiles() : H.sheets()).map(H.pixels);
    H.snaps[name] = list;
    return Promise.all(list.map(H.hash));
  };
  H.hashes = async (which = 'tiles') => Promise.all((which === 'tiles' ? H.tiles() : H.sheets()).map((c) => H.hash(H.pixels(c))));
  // Mean absolute difference per channel of two images, over the whole image or a rectangle
  H.diff = (a, b, rect = null) => {
    if (!a || !b || a.width !== b.width || a.height !== b.height) return Infinity;
    const [x0, y0, x1, y1] = rect ?? [0, 0, a.width, a.height];
    let sum = 0, n = 0, max = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * 4;
      for (let k = 0; k < 3; k++) { const d = Math.abs(a.data[i + k] - b.data[i + k]); sum += d; if (d > max) max = d; }
      n += 3;
    }
    return Math.round((sum / n) * 1000) / 1000;
  };
  H.cmp = (na, nb, rect = null) => H.snaps[na].map((a, i) => H.diff(a, H.snaps[nb][i], rect));
  H.paints = () => H.tiles().map((c) => c.__paints || 0);
  H.decode = (dataUrl) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
  // An exported front (with its bleed) as card pixels: the bleed cropped, 813 x 1185
  H.frontPixels = async (dataUrl, bleed) => {
    const img = await H.decode(dataUrl);
    const c = document.createElement('canvas');
    c.__helper = true;
    c.width = 813; c.height = 1185;
    c.getContext('2d').drawImage(img, bleed, bleed, 813, 1185, 0, 0, 813, 1185);
    return c.getContext('2d').getImageData(0, 0, 813, 1185);
  };
  H.backPixels = async (dataUrl, bleed) => H.frontPixels(dataUrl, bleed);
  H.setValue = (el, value, events = ['input', 'change']) => {
    el.value = value;
    for (const ev of events) el.dispatchEvent(new Event(ev, { bubbles: true }));
  };
  H.photo = () => new Promise((resolve) => {
    const c = document.createElement('canvas');
    c.__helper = true;
    c.width = 320; c.height = 320;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 320, 320);
    g.addColorStop(0, '#d03030'); g.addColorStop(1, '#3050d0');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 320, 320);
    c.toBlob((b) => resolve(new File([b], 'photo.png', { type: 'image/png' })), 'image/png');
  });
  // A prospective type change prepares the source asynchronously and disables Add.
  // Wait for the requested form before applying its fields, then submit it once.
  H.addCustom = async (type, setup) => {
    const before = H.tiles().length;
    const dialog = document.getElementById('card-edit-modal');
    const select = document.getElementById('card-edit-card-type');
    const add = document.getElementById('card-edit-save-btn');
    const wait = async (ready, what) => {
      for (let i = 0; i < 200; i++) {
        if (ready()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('Custom ' + type + ': ' + what + ' (type: ' + select.value +
        ', editor open: ' + dialog.open + ', Add disabled: ' + add.disabled + ')');
    };
    document.getElementById('add-custom-card-btn').click();
    await wait(() => dialog.open && !select.disabled && !add.disabled, 'editor did not become ready');
    if (select.value !== type) H.setValue(select, type, ['change']);
    const ready = () => dialog.open && select.value === type && !select.disabled && !add.disabled;
    await wait(ready, 'requested type did not become ready');
    if (setup) await setup();
    await wait(ready, 'draft did not become ready to add');
    add.click();
    await wait(() => !dialog.open && H.tiles().length === before + 1, 'Add did not publish one tile');
    return H.tiles().length;
  };
  H.pickChip = (pickerId, value) => {
    const input = document.querySelector('#' + pickerId + ' input[value="' + value + '"]');
    input.checked = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  H.setEditorPhoto = async () => {
    const input = document.querySelector('#card-edit-modal .art-ed-source input[type="file"]');
    if (!input) throw new Error('The checked Artwork file input is missing');
    const dt = new DataTransfer();
    dt.items.add(await H.photo());
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  // Four cards that between them use every kind of lossless file a deck can: a Pendulum, a
  // Quick-Play Spell, a Link with arrows BL and BR and a Rating of 3 (the digit comes from a donor
  // frame), and a Normal monster with an uploaded photo
  H.buildDeck = async () => {
    await H.addCustom('pendulum-effect');
    await H.addCustom('spell', async () => H.pickChip('card-edit-icon', 'quick-play'));
    await H.addCustom('link', async () => H.setValue(document.getElementById('card-edit-link-rating'), '3'));
    await H.addCustom('normal', async () => H.setEditorPhoto());
    return H.tiles().length;
  };
  H.setRadio = (name, value) => {
    const input = document.querySelector('input[name="' + name + '"][value="' + value + '"]');
    input.checked = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  H.setBack = (value) => H.setRadio('back-mode', value);
  H.setView = (value) => H.setRadio('view', value);
  // Clicks Export PDF and waits until it is done, whichever way
  H.exportPdf = async () => {
    const btn = document.getElementById('export-pdf-btn');
    for (let i = 0; i < 400 && btn.disabled; i++) await new Promise((r) => setTimeout(r, 50));
    btn.click();
    for (let i = 0; i < 1200 && btn.getAttribute('aria-busy') === 'true'; i++) await new Promise((r) => setTimeout(r, 50));
    return H.status();
  };
  // A recorded browser PDF as pages of { kind, x, y, w, h, hash } (pixels of the card, the bleed cut off)
  H.pdfRecord = async (index = -1, bleed = 7) => {
    const rec = window.__pdfs.at(index);
    if (!rec) return null;
    const pages = [];
    for (const page of rec.pages) {
      const out = [];
      for (const im of page) {
        const px = await H.frontPixels(im.data, bleed);
        out.push({ type: im.type, x: im.x, y: im.y, w: im.w, h: im.h, hash: await H.hash(px) });
      }
      pages.push(out);
    }
    return { saved: rec.saved, pages };
  };
  // The pixels of a recorded image, kept as a snapshot for H.diff
  H.pdfImage = async (pageIdx, imgIdx, index = -1, bleed = 7) =>
    H.frontPixels(window.__pdfs.at(index).pages[pageIdx][imgIdx].data, bleed);
  // An image of the app's own, by its path under assets/ (as the app asks for it); cachedAsset
  // asks the server once per page
  H.asset = (p) => H.decode(new URL('assets/' + encodeURI(p), document.baseURI).href);
  H.assetCache = {};
  H.cachedAsset = (p) => (H.assetCache[p] ??= H.asset(p));
  // An image snapshot as a canvas, to draw it like a tile
  H.canvasOf = (img) => {
    const c = document.createElement('canvas');
    c.__helper = true;
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(img, 0, 0);
    return c;
  };
  // The print settings of a fresh page (no saved settings), as print_preview.js reads them
  H.PRINT_DEFAULTS = { format: 'a4', scale: 100, gap: 1, safetyMargin: false, registrationMarks: false, cutBorder: 0 };
  // Each slot of each sheet the preview should show for fronts (tile canvases or images in deck
  // order) and back (an image, a list of one per front for a doctored sheet, or null for no back
  // sheets): { sheet, slot, kind, rect } with kind
  // 'front', 'back' or 'empty' and rect the slot's trim rectangle in sheet pixels, inset by
  // insetMm past the cut border and crop marks. Back sheets mirror the columns, as in the PDF,
  // unless mirror is false (for a doctored sheet).
  H.sheetLayout = async (fronts, back, { settings = H.PRINT_DEFAULTS, insetMm = 1, mirror = true } = {}) => {
    const { computeLayout } = await import(new URL('js/pdf.js', document.baseURI).href);
    const layout = computeLayout(settings);
    const { paper, gapMm, cols, rows, cardW, cardH, startX, startY } = layout;
    const pxPerMm = 1000 / paper.width;
    const perSheet = cols * rows;
    const fronts_ = Math.ceil(fronts.length / perSheet);
    const sheets = [];
    for (let i = 0; i < fronts_; i++) {
      const slice = fronts.slice(i * perSheet, (i + 1) * perSheet);
      for (const isBack of back ? [false, true] : [false]) {
        const slots = [];
        for (let k = 0; k < perSheet; k++) {
          const col = isBack && mirror ? cols - 1 - (k % cols) : k % cols;
          const x = startX + col * (cardW + gapMm), y = startY + Math.floor(k / cols) * (cardH + gapMm);
          const inset = insetMm + (settings.cutBorder || 0);
          const rect = [x + inset, y + inset, x + cardW - inset, y + cardH - inset].map((v) => Math.round(v * pxPerMm));
          const n = i * perSheet + k;
          const source = k >= slice.length ? null : isBack ? (Array.isArray(back) ? back[n] : back) : slice[k];
          slots.push({ slot: k, kind: k < slice.length ? (isBack ? 'back' : 'front') : 'empty', rect, source, mm: [x, y, cardW, cardH] });
        }
        sheets.push({ isBack, slots });
      }
    }
    return { layout, pxPerMm, width: 1000, height: Math.round(paper.height * pxPerMm), sheets };
  };
  // The sheets drawn the way print_preview.js draws a slot (white paper; black under a back; the
  // source at its trim size), without marks or captions: the reference for H.sheetCheck, or a
  // doctored sheet for its negative controls
  H.expectedSheets = async (fronts, back, opts = {}) => {
    const plan = await H.sheetLayout(fronts, back, opts);
    return plan.sheets.map(({ isBack, slots }) => {
      const c = document.createElement('canvas');
      c.__helper = true;
      c.width = plan.width; c.height = plan.height;
      const ctx = c.getContext('2d');
      ctx.scale(plan.pxPerMm, plan.pxPerMm);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, plan.layout.paper.width, plan.layout.paper.height);
      for (const s of slots) {
        if (!s.source) continue;
        const [x, y, w, h] = s.mm;
        if (isBack) { ctx.fillStyle = '#000000'; ctx.fillRect(x, y, w, h); }
        ctx.drawImage(s.source, x, y, w, h);
      }
      return ctx.getImageData(0, 0, c.width, c.height);
    });
  };
  // Compares every slot of the preview's sheets (or of actual, a list of sheet snapshots) with
  // what fronts and back should give, slot by slot: { ok, count, expectedCount, size, slots: [{
  // sheet, slot, kind, diff }] }, diff the mean difference per channel in the slot (H.diff). ok
  // needs the right number and size of sheets and every slot, occupied or empty, within tolerance.
  H.sheetCheck = async (fronts, back, { actual = null, tolerance = 0.5, ...opts } = {}) => {
    const plan = await H.sheetLayout(fronts, back, opts);
    const want = await H.expectedSheets(fronts, back, opts);
    const got = actual ?? H.sheets().map(H.pixels);
    const slots = [];
    plan.sheets.forEach(({ slots: ss }, i) => {
      for (const s of ss) slots.push({ sheet: i, slot: s.slot, kind: s.kind, diff: H.diff(got[i], want[i], s.rect) });
    });
    const size = got.every((g) => g.width === plan.width && g.height === plan.height);
    return {
      ok: got.length === want.length && size && slots.every((s) => s.diff <= tolerance),
      count: got.length, expectedCount: want.length, size, slots,
    };
  };
  H.switchEl = () => document.getElementById('asset-mode-switch');
  H.group = () => document.getElementById('asset-mode-group');
  H.status = () => {
    const el = document.getElementById('status-message');
    return { text: el.textContent, cls: el.className };
  };
})();
`;

/** Waits until the tiles stop being painted and their pixels stop changing. */
export async function settle(page, { which = 'tiles', quietMs = 900, timeoutMs = 40000 } = {}) {
  const end = Date.now() + timeoutMs;
  let last = null;
  let since = Date.now();
  while (Date.now() < end) {
    const now = JSON.stringify([await page.eval('__h.paints()'), await page.eval(`__h.hashes(${JSON.stringify(which)})`)]);
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) return JSON.parse(now);
    await sleep(150);
  }
  throw new Error('the page did not settle');
}

/** The asset paths (relative to the app root, decoded) the page requested, by method. */
export function assetRequests(page, method = 'GET') {
  return page.requests
    .filter((r) => r.method === method && /\/assets\//.test(r.url))
    .map((r) => decodeURIComponent(new URL(r.url).pathname).replace(/^.*?\/assets\//, 'assets/'));
}
