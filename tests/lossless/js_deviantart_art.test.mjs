import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { artFailureKey, captureLink } from '../../js/art_sources.js';

const PAGE = 'https://www.deviantart.com/chrisclausolas/art/Dark-Magician-%7C-Render-701617703';
const MEDIA = 'https://images-wixmp-abcd.wixmp.com/path/image.png?token=fixture';
const LOCAL = 'http://127.0.0.1:8000/api/artwork/deviantart/oembed';
const UPSTREAM = 'https://backend.deviantart.com/oembed';
const PHOTO = { type: 'photo', url: MEDIA, width: 1, height: 1 };
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
));
const decode = async () => ({ widthPx: 1, heightPx: 1 });

function installLocation(t, address) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(address) });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else delete globalThis.location;
  });
}

test('local DeviantArt page lookup sends a stripped page and accepts checked original bytes', async (t) => {
  installLocation(t, LOCAL);
  const calls = [];
  const image = await captureLink(PAGE + '?token=private#details', {
    decode,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === LOCAL) return Response.json(PHOTO);
      assert.equal(url, MEDIA);
      return new Response(PNG);
    },
  });
  assert.deepEqual(calls.map(({ url }) => url), [LOCAL, MEDIA]);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.mode, 'same-origin');
  assert.equal(calls[0].init.referrer, 'http://127.0.0.1:8000/');
  assert.equal(calls[0].init.referrerPolicy, 'same-origin');
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(calls[0].init.body), { url: PAGE });
  for (const { init } of calls) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
  }
  assert.equal(calls[1].init.referrerPolicy, 'no-referrer');
  assert.equal(image.origin, 'deviantart-page');
  assert.equal(image.mime, 'image/png');
  assert.equal(image.id, 'sha256:' + createHash('sha256').update(PNG).digest('hex'));
  assert.deepEqual(image.bytes, PNG);
});

test('local lookup preserves provider refusal, rejects substitutes and leaves direct images alone', async (t) => {
  installLocation(t, LOCAL);
  for (const [status, reason, kind] of [[404, 'not-found', 'unavailable'], [429, 'rate', 'restricted']]) {
    await assert.rejects(captureLink(PAGE, {
      decode,
      fetch: async (url) => {
        assert.equal(url, LOCAL);
        return Response.json({ detail: { reason } }, { status });
      },
    }), { kind, reason });
  }
  await assert.rejects(captureLink(PAGE, {
    decode,
    fetch: async (url) => url === LOCAL ? Response.json({ ...PHOTO, width: 2 }) : new Response(PNG),
  }), { kind: 'unusable', reason: 'substitute' });

  for (const [address, origin] of [[MEDIA, 'deviantart-direct'], ['https://i.imgur.com/AbCdE12.png', 'imgur-direct']]) {
    const result = await captureLink(address, {
      decode,
      fetch: async (url, init) => {
        assert.equal(url, address);
        assert.equal(init.method, undefined);
        return new Response(PNG);
      },
    });
    assert.equal(result.origin, origin);
  }
});

test('a hosted page attempts direct oEmbed and offers a recovery if metadata cannot be read', async (t) => {
  installLocation(t, 'https://example.invalid/proxyforge/');
  const calls = [];
  const fetch = async (address) => {
    calls.push(address);
    throw new TypeError('Network failure fixture');
  };
  await assert.rejects(captureLink(PAGE, { fetch, decode }), (error) => {
    assert.equal(error.kind, 'unavailable');
    assert.equal(artFailureKey(error), 'artFailDeviantartPage');
    return true;
  });
  const endpoint = new URL(UPSTREAM);
  endpoint.searchParams.set('url', PAGE);
  endpoint.searchParams.set('format', 'json');
  assert.deepEqual(calls, [endpoint.href]);
  const source = await captureLink(PAGE, {
    decode,
    fetch: async (address) => address === endpoint.href ? Response.json(PHOTO) : new Response(PNG),
  });
  assert.equal(source.origin, 'deviantart-page');
});

test('an older local server falls back to direct oEmbed', async (t) => {
  installLocation(t, LOCAL);
  const calls = [];
  await captureLink(PAGE, {
    decode,
    fetch: async (address) => {
      calls.push(address.split('?')[0]);
      if (address === LOCAL) return new Response('Not found', { status: 404 });
      if (address.startsWith(UPSTREAM + '?')) return Response.json(PHOTO);
      return new Response(PNG);
    },
  });
  assert.deepEqual(calls, [LOCAL, UPSTREAM, MEDIA.split('?')[0]]);
});
