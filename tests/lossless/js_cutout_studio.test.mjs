// Synthetic saved predictions exercise the actual shell, viewer, edge worker and
// project store without any model service or deck. No upload or external requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findChrome, startApp } from './_app_harness.mjs';
import { click, convertedDeck } from './_cutout_browser.mjs';

const fixture = `(async () => {
  const { mountCutoutStudio } = await import('./js/cutout/studio.js');
  const { createCutoutStore, resultKey } = await import('./js/project/cutout.js');
  const { attachmentIdOf } = await import('./js/project/attachments.js');
  const { CUTOUT_MODEL_NAMES } = await import('./js/cutout/models.js');
  const canvas = document.createElement('canvas');
  const width = canvas.width = 624, height = canvas.height = 624;
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0,0,0,height);
  sky.addColorStop(0,'#111c41'); sky.addColorStop(1,'#ad627a');
  ctx.fillStyle = sky; ctx.fillRect(0,0,width,height);
  ctx.fillStyle = '#ffe3a6';
  for (let i = 0; i < 90; i++) ctx.fillRect(i*139%width, i*i*17%height, 3, 3);
  const star = new Path2D('M312 48 L375 225 L570 225 L411 345 L472 541 L312 422 L152 541 L213 345 L54 225 L249 225Z');
  ctx.fillStyle = '#ffc452'; ctx.fill(star);
  ctx.lineWidth = 8; ctx.strokeStyle = '#fff5bb'; ctx.stroke(star);
  ctx.fillStyle = '#ffedac';
  ctx.fill(new Path2D('M312 48 L312 300 L54 225 L249 225Z M312 300 L570 225 L411 345 L472 541Z M312 300 L312 422 L152 541Z'));
  const blob = await new Promise(resolve => canvas.toBlob(resolve));
  const original = { attachmentId: await attachmentIdOf(await blob.arrayBuffer()),
    width, height, byteLength: blob.size, mime: blob.type };
  const target = { tileId:'tile1', original, name:'Falling Star' };
  const store = createCutoutStore();
  store.retainOriginal(original, blob);
  const input = { original, region:{ kind:'whole' } };
  async function publish(index) {
    const pin = { modelId:Object.keys(CUTOUT_MODEL_NAMES)[index], weightDigest:'a'.repeat(64), recipeVersion:1 };
    ctx.clearRect(0,0,width,height);
    ctx.fill(star); ctx.lineWidth = 2 + 5*index; ctx.stroke(star);
    const pixels = ctx.getImageData(0,0,width,height).data;
    const samples = Uint8Array.from({length:width*height}, (_,i) => pixels[4*i+3]);
    return store.publishResult({ input, pin, key:resultKey(input,pin), rawMaskId:null,
      provenance:{ runtime:'synthetic', effectiveThreads:1, alignment:null } }, {width,height,samples});
  }
  await publish(0);
  const idle = () => () => {};
  const root = document.querySelector('#cutout-studio');
  const hooks = {
    store:{...store}, readCutoutOriginal:async () => blob, isCutoutTargetCurrent:() => true,
    getCutoutScope:() => ({ foreground:true,background:false,copies:2,tiles:1,canApply:true }),
    applyCardCutout:async item => { window.applied = item; return {state:'staged'}; },
    queue:{ subscribeResults(fn) { window.finish = async i => fn(await publish(i)); return () => {}; },
      submit() { throw Error('Unexpected inference'); } },
    models:{ getSnapshot:() => ({graphs:[],runtime:{available:false}}), subscribe:idle, refresh:async () => {} },
  };
  const api = mountCutoutStudio(root,hooks);
  Object.assign(window, { api, target, store, hooks, el:id=>document.getElementById('cutout-'+id),
    ed:name=>root.querySelector('[data-ed="'+name+'"]'), draft:()=>store.loadDraft(target),
    slide:(id,v)=>{ el(id).value=v; el(id).dispatchEvent(new Event('input')); } });
  return api.open({target});
})()`;

async function savedStudio(t) {
  const { srv, page, close } = await startApp();
  t.after(close);
  srv.rules.set('js/app.js', { transform: () => "document.querySelector('#total-cards-badge').textContent='0'" });
  await page.send('Emulation.setDeviceMetricsOverride', { width:1280,height:800,deviceScaleFactor:1,mobile:false });
  await page.goto(srv.base);
  assert.equal(await page.eval(fixture), true);
  return page;
}

test('forced native close during load or a failed checkpoint leaves the editable preview available',
  { skip: !findChrome() && 'needs Chrome' }, async t => {
    const page = await savedStudio(t);
    const run = expression => page.eval(expression);
    assert.equal(await run('api.close()'), true);
    await run(`const read = hooks.readCutoutOriginal;
      hooks.readCutoutOriginal = () => new Promise(resolve => { window.ready = () => resolve(read()); });
      window.loading = api.open({target}); void 0`);
    for (let i = 0; i < 2; i++) {
      for (const type of ['keyDown', 'keyUp']) {
        await page.send('Input.dispatchKeyEvent', { type, key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
      }
    }
    await page.waitFor("el('studio').matches(':modal') && el('close').disabled", 3000);
    assert.equal(await run('ready(); loading'), true);
    await run("el('run').click()");
    await page.waitFor("document.querySelector('#cutout-results button:enabled')", 3000);
    await run("document.querySelector('#cutout-results button:enabled').click(); slide('offset',2)");
    await page.waitFor("!ed('accept').disabled", 3000);
    await run(`hooks.store.saveDraft = () => { throw Error('Cannot save this draft.'); };
      window.closing = api.close(); el('studio').close()`);
    assert.equal(await run('closing'), false);
    await page.waitFor("el('studio').matches(':modal') && !el('close').disabled", 3000);
    assert.equal(await run("el('feedback').textContent"), 'Cannot save this draft.');
    assert.equal(await run("ed('accept').hidden"), false);
    assert.equal(await run('hooks.store.saveDraft = store.saveDraft; api.close()'), true);
    assert.equal(await run('draft().edges.offset'), 2);
    assert.ok(await run('draft().pending.resultKey'));
    assert.equal(await run('hooks.readCutoutOriginal = read; api.open({target})'), true);
    await page.waitFor("!ed('accept').disabled", 3000);
    assert.deepEqual(page.errors, []);
  });

test('Studio keeps the native comparison camera, pending edits and explicit role choices offline',
  { skip: !findChrome() && 'needs Chrome' }, async t => {
    const page = await savedStudio(t);
    const run = expression => page.eval(expression);
    assert.deepEqual(await run("[el('studio').clientWidth, el('studio').clientHeight, ed('art').width]"), [1280,800,624]);
    await run("el('run').click()");
    const choices = "document.querySelectorAll('#cutout-results button:enabled')";
    await page.waitFor(choices + '.length === 1');
    await run(`document.querySelector('[data-cv=native]').click();
      window.firstPane = document.querySelector('.cv-pane');
      Promise.all([finish(1), finish(2), finish(3)])`);
    await page.waitFor(choices + '.length === 4');
    assert.equal(await run("firstPane === document.querySelector('.cv-pane')"), true);
    assert.deepEqual(await run(`[...document.querySelectorAll('.cv-pane canvas:first-child')].map(c=>{
      const m = new DOMMatrix(getComputedStyle(c).transform);
      return [c.width,m.a,m.d,m.e,m.f];
    })`), Array(4).fill([624,1,1,-312,-312]));
    assert.equal(await run(`slide('offset',-8);slide('offset',3);slide('blur',1.2); ${choices}.length`), 0);
    await page.waitFor(choices + '.length === 4');
    await run(choices + "[0].click()");
    await page.waitFor("!el('comparison').open && !ed('accept').disabled");
    await run("ed('remove').click()");
    const { x, y } = await run("(()=>{const b=ed('art').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()");
    for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x, y, button:'left', clickCount:1 });
    }
    assert.equal(await run("api.selectTarget({...target,tileId:'tile2'})"), true);
    assert.equal(await run("ed('accept').hidden"), true);
    assert.deepEqual(await run('draft().edges'), { offset:3, blur:1.2 });
    assert.equal(await run("store.readPlane(draft().pending.correctionsId).then(p=>p.samples[312*624+312])"), 2);
    assert.equal(await run("api.selectTarget(target)"), true);
    await page.waitFor("!ed('accept').disabled");
    await run("ed('accept').click(); el('apply').click()");
    assert.match(await run("el('affected').textContent"), /2 copies.*Edit/);
    assert.equal(await run("el('foreground').value"), 'skip');
    await run(`el('foreground').value='replace'; el('background').value='add';
      el('background').dispatchEvent(new Event('change')); el('confirm').click()`);
    await page.waitFor("!el('studio').open");
    assert.deepEqual(await run('applied.choices'), { foreground:'replace', background:'add' });
    assert.equal(await run("store.readPlane(applied.maskId).then(p=>p.samples[312*624+312])"), 0);
    assert.equal(await run("draft().pending"), null);
    assert.deepEqual(page.errors, []);
  });

// The queue must drop a superseded regional request, but keep the completed
// pass available after the artist changes framing and returns to Whole.
function regionalModels(prefetch) {
  const fallback = window.fetch.bind(window);
  const pin = { modelId:'toonout-fp16', weightDigest:'b'.repeat(64), recipeVersion:1 };
  const graphs = [{ pin, state:'ready', byteLength:1 }];
  if (prefetch) graphs.push({ ...graphs[0], pin:{...pin, modelId:'toonout-fp32'} });
  window.regions = [];
  window.fetch = async (url, options) => {
    if (url === '/api/cutout/v1/models') {
      return Response.json({ runtime:{ available:true }, graphs });
    }
    if (url !== '/api/cutout/v1/run') return fallback(url, options);
    const { attemptId, original, region } = JSON.parse(options.body.get('meta'));
    const coverage = new Uint8Array(await options.body.get('coverage').arrayBuffer());
    regions.push([region.framing, coverage[0], coverage[64*128+64]]);
    await new Promise(resolve => { window.releaseMask = resolve; });
    return new Response(coverage, { headers:{
      'Content-Type':'application/octet-stream',
      'X-Cutout-Result':JSON.stringify({ attemptId, width:original.width, height:original.height,
        recipeVersion:1, provenance:{ runtime:'fixture', effectiveThreads:1, alignment:null } }),
    } });
  };
}

async function regionalRun(t, prefetch) {
  const page = await convertedDeck(t, 1, { setup: page => page.send('Page.addScriptToEvaluateOnNewDocument',
    { source:'(' + regionalModels + ')(' + prefetch + ')' }) });
  await click(page, '.btn-cutout-studio');
  await page.waitFor("document.querySelector('#cutout-studio[open] #cutout-run:enabled')");
  const [x,y] = await page.eval(`(() => {
    const r = document.querySelector('[data-ed=art]').getBoundingClientRect();
    return [r.x+r.width/2, r.y+r.height/2];
  })()`);
  for (const type of ['mousePressed','mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x,y, button:'left', clickCount:1 });
  }
  await page.eval(`__h.setValue(document.querySelector('#cutout-model'),'toonout-fp16');
    __h.setValue(document.querySelector('#cutout-layout'),'canvas')`);
  await click(page, '#cutout-run');
  await page.waitFor('!!window.releaseMask', 5000);
  return page;
}

test('regional Accept keeps the prefetched result available for that exact region',
  { skip: !findChrome() && 'needs Chrome' }, async t => {
    const page = await regionalRun(t, true);
    await page.eval('releaseMask(); window.releaseMask = null');
    await page.waitFor("regions.length === 2 && !!window.releaseMask && !document.querySelector('[data-ed=accept]').disabled", 5000);
    await click(page, '[data-ed=accept]');
    await page.eval("__h.setValue(document.querySelector('#cutout-saved'),'0')");
    await page.waitFor("document.querySelectorAll('#cutout-results button:enabled').length === 1", 5000);
    await page.eval('releaseMask()');
    await page.waitFor("document.querySelectorAll('#cutout-results button:enabled').length === 2", 5000);
    assert.deepEqual(await page.eval('regions'), [['canvas',0,255], ['canvas',0,255]]);
    assert.deepEqual(page.errors, []);
  });

test('one installed model retires superseded framing and restores the completed region',
  { skip: !findChrome() && 'needs Chrome' }, async t => {
    const page = await regionalRun(t, false);
    await page.eval("__h.setValue(document.querySelector('#cutout-layout'),'enlarge')");
    await click(page, '#cutout-run');
    await page.eval('releaseMask(); window.releaseMask = null');
    await page.waitFor('regions.length === 2 && !!window.releaseMask', 5000);
    await page.eval('releaseMask()');
    await page.waitFor("!document.querySelector('[data-ed=accept]').disabled", 5000);
    await click(page, '[data-ed=reject]');
    await click(page, '[data-ed=whole]');
    await page.waitFor("document.querySelector('#cutout-saved').length === 2", 5000);
    assert.equal(await page.eval("document.querySelector('[data-ed=accept]').hidden"), true);
    await page.eval("__h.setValue(document.querySelector('#cutout-saved'),'0')");
    await page.waitFor("document.querySelector('#cutout-results button:enabled')", 5000);
    assert.equal(await page.eval("document.querySelectorAll('#cutout-results .cv-pane').length"), 4);
    await click(page, '#cutout-results button:enabled');
    assert.equal(await page.eval("document.querySelector('#cutout-layout').value"), 'enlarge');
    assert.deepEqual(await page.eval('regions'), [['canvas',0,255], ['enlarge',0,255]]);
    await click(page, '[data-ed=reject]');
    await page.eval(`window.releaseMask = null;
      __h.setValue(document.querySelector('#cutout-layout'),'canvas')`);
    await click(page, '#cutout-run');
    await page.waitFor('regions.length === 3 && !!window.releaseMask', 5000);
    await click(page, '#cutout-close');
    await page.waitFor("!document.querySelector('#cutout-studio').open", 5000);
    await page.eval('releaseMask()');
    await click(page, '.btn-cutout-studio');
    await page.waitFor("document.querySelector('#cutout-studio[open] #cutout-compare:enabled')", 5000);
    assert.equal(await page.eval("document.querySelector('#cutout-layout').value"), 'canvas');
    assert.equal(await page.eval('regions.length'), 3);
    assert.deepEqual(page.errors, []);
  });

test('Apply routes linked cards with different artwork to Split and keeps the draft',
  { skip: !findChrome() && 'needs Chrome' }, async t => {
    const page = await savedStudio(t);
    await page.eval(`hooks.getCutoutScope = () => ({foreground:false, background:false, copies:3, tiles:2, canApply:false});
      el('run').click()`);
    await page.waitFor("document.querySelector('#cutout-results button:enabled')", 3000);
    await page.eval("document.querySelector('#cutout-results button:enabled').click(); ed('accept').click(); el('apply').click()");
    assert.equal(await page.eval("el('roles').open && el('confirm').disabled && el('foreground').disabled && el('background').disabled"), true);
    assert.match(await page.eval("el('placement').textContent"), /different artwork/);
    assert.match(await page.eval("el('review').textContent"), /Split.*Edit/);
    await page.eval("el('roles').close(); api.close()");
    assert.ok(await page.eval('draft().acceptedMaskId'));
    assert.equal(await page.eval('!!window.applied'), false);
    assert.deepEqual(page.errors, []);
  });
