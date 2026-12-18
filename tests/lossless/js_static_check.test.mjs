// verifyLosslessAssetsStatic (js/assets.js): the no-store HEAD check of the 370 lossless masters,
// first with a stubbed fetch, then against a real HTTP static server that serves the app on a
// subpath. Plain Node, no dependencies; the missing-file cases use a disposable tree of small stub
// files in the system temp folder (the tracked assets are only read):
//   node --test tests/lossless/js_static_check.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { losslessAssetPaths, verifyLosslessAssetsStatic } from '../../js/assets.js';
import { fakeListen, listenLocal } from './_app_harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INV = losslessAssetPaths();
const urlOf = (p) => `./assets/${encodeURI(p)}`;
const URLS = INV.map(urlOf);
const idx = (p) => INV.indexOf(p);

const LINK_NESTED = 'lossless frames/link frames/link-5/Card-link-TL-T-TR-L-R.webp';
const STAR = 'lossless icons/Level1_Star.png';
const OG = 'lossless backs/Back_card_yugioh_OG.webp';

const image = (len = 1234, type = 'image/webp') => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': type, 'content-length': String(len) }),
});
const notFound = () => ({ ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }) });

/** A recording stub: answer(url, call) gives the response (or a promise of it, or throws). */
function stub(answer) {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch = (url, init) => {
    const call = { url, init, i: calls.length, inFlightAtStart: inFlight };
    calls.push(call);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const done = () => {
      inFlight--;
    };
    return Promise.resolve()
      .then(() => answer(url, call))
      .then(
        (r) => {
          done();
          return r;
        },
        (e) => {
          done();
          throw e;
        }
      );
  };
  return { fetch, calls, stats: () => ({ maxInFlight }) };
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('stub: complete pack passes with 370 no-store HEAD requests, first alone, pool of 6', async () => {
  const s = stub(async () => {
    await delay(1);
    return image();
  });
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch }), true);
  assert.equal(s.calls.length, 370);
  assert.deepEqual(s.calls.map((c) => c.url).sort(), [...URLS].sort());
  for (const c of s.calls) {
    assert.equal(c.init.method, 'HEAD');
    assert.equal(c.init.cache, 'no-store');
  }
  assert.equal(s.calls[0].url, URLS[0]);
  assert.equal(s.calls[1].inFlightAtStart, 0, 'the first path is checked alone');
  assert.equal(s.stats().maxInFlight, 6);
});

test('stub: concurrency option bounds the pool', async () => {
  const s = stub(async () => {
    await delay(1);
    return image();
  });
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch, concurrency: 3 }), true);
  assert.equal(s.stats().maxInFlight, 3);
});

test('stub: first path missing fails after one request', async () => {
  const s = stub(() => notFound());
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch }), false);
  assert.equal(s.calls.length, 1);
});

for (const [name, failing, answer] of [
  ['one missing nested Link file', LINK_NESTED, notFound],
  ['missing star PNG', STAR, notFound],
  ['missing Original YGO back', OG, notFound],
  ['HTML fallback (200 text/html)', LINK_NESTED, () => image(900, 'text/html; charset=utf-8')],
  ['empty file', STAR, () => image(0, 'image/png')],
  ['no content length', LINK_NESTED, () => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/webp' }) })],
  ['no content type', LINK_NESTED, () => ({ ok: true, status: 200, headers: new Headers({ 'content-length': '10' }) })],
  ['network error', LINK_NESTED, () => Promise.reject(new TypeError('Failed to fetch'))],
  ['fetch throws at once', LINK_NESTED, 'sync-throw'],
  ['server error 500', OG, () => ({ ok: false, status: 500, headers: new Headers() })],
]) {
  test(`stub: ${name} fails and stops scheduling`, async () => {
    const k = idx(failing);
    assert.ok(k > 0);
    const s = stub(async (url) => {
      await delay(1);
      if (url !== urlOf(failing)) return image();
      return answer();
    });
    let fetchFn = s.fetch;
    if (answer === 'sync-throw') {
      fetchFn = (url, init) => {
        if (url === urlOf(failing)) throw new TypeError('bad request');
        return s.fetch(url, init);
      };
    }
    assert.equal(await verifyLosslessAssetsStatic({ fetch: fetchFn }), false);
    // Started before the failure was seen: at most the failing one plus the other five in flight
    assert.ok(s.calls.length <= k + 6, `${s.calls.length} requests for a failure at ${k}`);
    assert.ok(s.calls.length < 370 || k >= 364);
  });
}

test('stub: HEAD not supported (405) fails after one request', async () => {
  const s = stub(() => ({ ok: false, status: 405, headers: new Headers({ allow: 'GET' }) }));
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch }), false);
  assert.equal(s.calls.length, 1);
});

test('stub: a request that never answers times out, aborts, and fails the check', async () => {
  const signals = [];
  const s = stub((url, call) => {
    signals.push(call.init.signal);
    if (url === URLS[1]) return new Promise(() => {}); // never settles
    return delay(5).then(() => image());
  });
  const t0 = Date.now();
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch, timeoutMs: 80 }), false);
  const took = Date.now() - t0;
  assert.ok(took < 2000, `took ${took} ms`);
  // the other workers go on while it hangs, then stop once it has timed out
  assert.ok(s.calls.length < 370, `${s.calls.length} requests`);
  assert.ok(signals[1]?.aborted, 'the timed-out request is aborted');
});

test('stub: in-flight requests are aborted after a failure, and nothing more is asked', async () => {
  const s = stub((url, call) => {
    if (url === URLS[0]) return image();
    if (url === URLS[1]) return delay(20).then(() => notFound());
    // the other five in the pool answer only when aborted (well before the 10 s timeout)
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(image()), 5000);
      call.init.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  });
  const t0 = Date.now();
  assert.equal(await verifyLosslessAssetsStatic({ fetch: s.fetch }), false);
  assert.ok(Date.now() - t0 < 1000, 'ends without waiting for the slow requests');
  assert.equal(s.calls.length, 7, 'first path, then the pool of six; nothing after the failure');
  assert.ok(s.calls.slice(2).every((c) => c.init.signal.aborted));
});

test('stub: no fetch available gives false, never throws', async () => {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    assert.equal(await verifyLosslessAssetsStatic(), false);
  } finally {
    globalThis.fetch = saved;
  }
  assert.equal(await verifyLosslessAssetsStatic({ fetch: 'not a function' }), await verifyLosslessAssetsStatic({ fetch: () => notFound() }));
});

// ---------- a real static server on a subpath ----------

const TYPES = { '.webp': 'image/webp', '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' };

/**
 * Serves <root> at /sub/app/ with Content-Type and Content-Length, HEAD and GET, 404 for a
 * missing file. fallback: 'spa' answers a missing path with index.html (200, text/html);
 * noHead: HEAD answers 405. Records every request and every body byte sent. Rejects with the
 * original error when the port cannot be opened.
 */
function startServer(root, { fallback = null, noHead = false } = {}) {
  const log = [];
  let bodyBytes = 0;
  const server = http.createServer((req, res) => {
    log.push({ method: req.method, url: req.url });
    const prefix = '/sub/app/';
    let rel = null;
    try {
      const u = new URL(req.url, 'http://x');
      if (u.pathname.startsWith(prefix)) rel = decodeURIComponent(u.pathname.slice(prefix.length));
    } catch {}
    if (noHead && req.method === 'HEAD') {
      res.writeHead(405, { Allow: 'GET' });
      return res.end();
    }
    const send = (file) => {
      const st = fs.statSync(file);
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') return res.end();
      const body = fs.readFileSync(file);
      bodyBytes += body.length;
      res.end(body);
    };
    const file = rel !== null && !rel.split('/').includes('..') ? path.join(root, rel) : null;
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return send(file);
    if (fallback === 'spa') return send(path.join(root, 'index.html'));
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end(req.method === 'HEAD' ? undefined : 'not found');
  });
  // A port that cannot be opened rejects with its own error (EADDRINUSE, EPERM) instead of waiting
  return listenLocal(server).then(({ port }) => {
    let closing = null;
    return {
      base: `http://127.0.0.1:${port}/sub/app/`,
      log,
      bodyBytes: () => bodyBytes,
      // Closes once, however often it is called
      close: () => (closing ??= new Promise((r) => server.close(() => r()))),
    };
  });
}

/** fetch as a page at <base> sees it: relative URLs resolve against the page. */
const pageFetch = (base) => (url, init) => fetch(new URL(url, base), init);

/** A disposable app tree: assets/ with a small stub file for every master, plus index.html. */
function stubTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-2b-static-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
  for (const p of INV) {
    const f = path.join(dir, 'assets', p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'RIFF0000WEBP');
  }
  return dir;
}

test('server: the real tracked pack on a subpath passes with 370 HEADs and no bodies', async () => {
  const srv = await startServer(ROOT);
  try {
    const ok = await verifyLosslessAssetsStatic({ fetch: pageFetch(srv.base) });
    assert.equal(ok, true);
    assert.equal(srv.log.length, 370);
    assert.ok(srv.log.every((r) => r.method === 'HEAD'));
    assert.equal(srv.bodyBytes(), 0);
    assert.deepEqual(
      srv.log.map((r) => decodeURIComponent(r.url.replace('/sub/app/assets/', ''))).sort(),
      [...INV].sort()
    );
    console.log(`# real pack: ${srv.log.length} requests, methods ${[...new Set(srv.log.map((r) => r.method))]}, body bytes ${srv.bodyBytes()}`);
  } finally {
    await srv.close();
  }
});

test('server: complete stub tree passes; each PACK-2 case fails', async (t) => {
  const dir = stubTree();
  const run = async (opts = {}) => {
    const srv = await startServer(dir, opts);
    try {
      const ok = await verifyLosslessAssetsStatic({ fetch: pageFetch(srv.base), timeoutMs: opts.timeoutMs });
      return { ok, n: srv.log.length, methods: new Set(srv.log.map((r) => r.method)), bytes: srv.bodyBytes() };
    } finally {
      await srv.close();
    }
  };
  const a = (p) => path.join(dir, 'assets', p);
  try {
    let r = await run();
    assert.deepEqual([r.ok, r.n, [...r.methods], r.bytes], [true, 370, ['HEAD'], 0]);

    await t.test('missing nested Link file', async () => {
      fs.renameSync(a(LINK_NESTED), a(LINK_NESTED) + '.off');
      r = await run();
      fs.renameSync(a(LINK_NESTED) + '.off', a(LINK_NESTED));
      assert.equal(r.ok, false);
      assert.ok(r.n <= idx(LINK_NESTED) + 6 && r.n < 370, `${r.n} requests`);
    });
    await t.test('wrong file name, same count', async () => {
      const wrong = a('lossless frames/link frames/link-5/Card-link-T-TL-TR-L-R.webp');
      fs.renameSync(a(LINK_NESTED), wrong);
      const count = fs.readdirSync(path.dirname(wrong)).length;
      r = await run();
      fs.renameSync(wrong, a(LINK_NESTED));
      assert.equal(count, 56);
      assert.equal(r.ok, false);
    });
    await t.test('missing star PNG', async () => {
      fs.renameSync(a(STAR), a(STAR) + '.off');
      r = await run();
      fs.renameSync(a(STAR) + '.off', a(STAR));
      assert.equal(r.ok, false);
    });
    await t.test('missing Original YGO back', async () => {
      fs.renameSync(a(OG), a(OG) + '.off');
      r = await run();
      fs.renameSync(a(OG) + '.off', a(OG));
      assert.equal(r.ok, false);
      assert.ok(r.n <= 370);
    });
    await t.test('missing directory', async () => {
      fs.renameSync(a('lossless attributes'), a('lossless attributes.off'));
      r = await run();
      fs.renameSync(a('lossless attributes.off'), a('lossless attributes'));
      assert.equal(r.ok, false);
    });
    await t.test('empty file', async () => {
      fs.writeFileSync(a(STAR), '');
      r = await run();
      fs.writeFileSync(a(STAR), 'PNG0');
      assert.equal(r.ok, false);
    });
    await t.test('no pack at all, SPA host answering index.html', async () => {
      fs.renameSync(path.join(dir, 'assets'), path.join(dir, 'assets.off'));
      r = await run({ fallback: 'spa' });
      const plain = await run();
      fs.renameSync(path.join(dir, 'assets.off'), path.join(dir, 'assets'));
      assert.deepEqual([r.ok, r.n], [false, 1]);
      assert.deepEqual([plain.ok, plain.n], [false, 1]);
    });
    await t.test('HEAD not supported', async () => {
      r = await run({ noHead: true });
      assert.deepEqual([r.ok, r.n], [false, 1]);
    });
    await t.test('restored tree passes again', async () => {
      r = await run();
      assert.deepEqual([r.ok, r.n, r.bytes], [true, 370, 0]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server: unreachable host fails', async () => {
  const srv = await startServer(ROOT);
  const base = srv.base;
  await srv.close();
  assert.equal(await verifyLosslessAssetsStatic({ fetch: pageFetch(base), timeoutMs: 2000 }), false);
});

// ---------- the server's own start (LL1-F-009) ----------
// A port that cannot be opened must fail the test that asked for it, at once and with the cause,
// not leave it waiting. The stand-in servers (fakeListen) never open a socket.

/** p's outcome within ms: { value }, { error } or { pending: true }. */
const within = (p, ms) =>
  Promise.race([p.then((value) => ({ value }), (error) => ({ error })), delay(ms).then(() => ({ pending: true }))]);

for (const code of ['EADDRINUSE', 'EPERM']) {
  test(`server: a start that fails with ${code} rejects at once with that error`, async () => {
    const fake = fakeListen(code);
    let r;
    try {
      r = await within(startServer(ROOT), 2000);
    } finally {
      fake.restore();
    }
    const [s] = fake.made;
    assert.ok(!r.pending, `still waiting after 2 s (error listeners at the bind: ${s.errorListeners})`);
    assert.equal(r.error?.code, code, `the original error: ${r.error}`);
    assert.equal(r.error.syscall, 'listen');
    assert.equal(s.listenerCount('error'), 0, 'no setup handler left behind');
    assert.equal(s.listenerCount('listening'), 0);
    assert.equal(s.closes, 0, 'nothing listening, nothing to close');
  });
}

test('server: a start that succeeds drops its error handler and closes once', async () => {
  const fake = fakeListen('ok');
  let r;
  try {
    r = await within(startServer(ROOT), 2000);
  } finally {
    fake.restore();
  }
  const [s] = fake.made;
  assert.ok(r.value, `started (${r.pending ? 'still waiting' : r.error})`);
  assert.equal(s.errorListeners, 1, 'a start error would have been caught');
  assert.equal(s.listenerCount('error'), 0, 'and the handler is gone once listening');
  assert.equal(r.value.base, 'http://127.0.0.1:9/sub/app/');
  await Promise.all([r.value.close(), r.value.close()]);
  await r.value.close();
  assert.equal(s.closes, 1);
});

test('server: a real port already in use rejects with EADDRINUSE', async () => {
  const taken = http.createServer();
  const { port } = await listenLocal(taken);
  try {
    const second = http.createServer();
    const r = await within(listenLocal(second, port), 2000);
    assert.equal(r.error?.code, 'EADDRINUSE', `got ${r.pending ? 'still waiting' : r.error ?? 'a listening server'}`);
    assert.equal(second.listenerCount('error'), 0);
    assert.equal(second.listening, false);
  } finally {
    await new Promise((r) => taken.close(r));
  }
});
