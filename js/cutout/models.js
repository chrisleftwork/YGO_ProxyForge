// The local service owns pins, installed files and transfers. Presets just select rows.
export const CUTOUT_MODEL_NAMES = Object.freeze({
  'birefnet-full-fp16': 'BiRefNet V2 Full · FP16',
  'birefnet-lite-fp32': 'BiRefNet V2 Lite · FP32',
  'toonout-fp16': 'ToonOut · FP16',
  'toonout-fp32': 'ToonOut · FP32',
});

const ids = Object.keys(CUTOUT_MODEL_NAMES);
const bundles = [
  { name: 'Complete', ids },
  { name: 'Both FP16', ids: ids.filter(id => id.endsWith('fp16')) },
  { name: 'Both FP32', ids: ids.filter(id => id.endsWith('fp32')) },
  ...ids.map(id => ({ name: CUTOUT_MODEL_NAMES[id], ids: [id] })),
];
const modelId = graph => graph.pin.modelId;
const named = graph => ({ ...graph, name: CUTOUT_MODEL_NAMES[modelId(graph)] });
const running = install => install?.state === 'running' || install?.state === 'cancelling';
const unavailable = { checking: false, available: false, graphs: [], runtime: { available: false }, install: null };
const localOnly = 'Open the local ProxyForge app to manage models. Manual edits and saved results still work here.';

async function request(path = '', method = 'GET', body) {
  const host = globalThis.location?.hostname;
  if (host && !['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new Error(localOnly);
  const response = await fetch('/api/cutout/v1/models' + path, {
    method, mode: 'same-origin', redirect: 'error', cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 204) return;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.detail?.message || (path ? 'Could not reach the local model service. Refresh to retry.' : localOnly));
  }
  return data;
}

export function createCutoutModelManager() {
  // Studio can paint before the first digest check completes. Later refreshes retain the verified inventory.
  let snapshot = { ...unavailable, checking: true };
  let queue, view, loading, timer;
  let busy = false;
  const listeners = new Set();

  function publish(next, notify = true) {
    snapshot = next;
    view?.render();
    if (notify) for (const listener of listeners) listener(snapshot);
    return snapshot;
  }

  // Follow just the active transfer, including one found after a page reload.
  function follow(install) {
    clearTimeout(timer);
    if (running(install)) timer = setTimeout(() => checkInstall(install.id), 500);
  }

  async function checkInstall(id, cancel = false) {
    clearTimeout(timer);
    try {
      const install = await request('/install/' + encodeURIComponent(id), cancel ? 'DELETE' : 'GET');
      if (loading || snapshot.install?.id !== id || !running(snapshot.install)) return;
      if (snapshot.install.state === 'cancelling' && install.state === 'running') return;
      updateInstall(install);
    } catch (error) {
      if (!loading && snapshot.install?.id === id && running(snapshot.install)) {
        publish({ ...snapshot, error: 'Refresh to check the download. ' + error.message });
      }
    }
  }

  function updateInstall(install) {
    const graphs = snapshot.graphs.map(graph => {
      const current = install.graphs.find(item => modelId(item) === modelId(graph));
      return current ? named(current) : graph;
    });
    follow(install);
    // Byte counters belong to the dialog. Don't re-run bulk preflight on each chunk.
    const changed = install.state !== snapshot.install?.state || graphs.some((g, i) => g.state !== snapshot.graphs[i].state);
    publish({ ...snapshot, graphs, install, error: install.error?.message }, changed || !!snapshot.error);
  }

  function refresh() {
    if (busy) return Promise.resolve(snapshot);
    if (loading) return loading;
    clearTimeout(timer);
    loading = request().then(data => {
      const graphs = data.graphs.map(named);
      // Keep a failure from this session visible on reopen. The server also retains historical transfers.
      const failed = data.install?.state === 'failed' && data.install.id === snapshot.install?.id;
      const install = running(data.install) || failed ? data.install : null;
      follow(install);
      return publish({ ...data, graphs, install, checking: false, available: true, error: install?.error?.message });
    }, error => publish({ ...unavailable, error: error instanceof TypeError ? localOnly : error.message })).finally(() => {
      loading = null;
      view?.render();
    });
    view?.render();
    return loading;
  }

  async function change(action) {
    if (busy || loading || running(snapshot.install)) throw new Error('Wait for the current operation to finish.');
    busy = true;
    view?.render();
    try {
      await action();
    } catch (error) {
      publish({ ...snapshot, error: error.message });
      throw error;
    } finally {
      busy = false;
      view?.render();
    }
  }

  function install(modelIds) {
    return change(async () => {
      const missing = snapshot.graphs.filter(g => modelIds.includes(modelId(g)) && g.state !== 'ready');
      if (missing.length) updateInstall(await request('/install', 'POST', { modelIds: missing.map(modelId) }));
    });
  }

  function remove(id) {
    return change(async () => {
      if (queue?.isModelInUse(id)) throw new Error('This model is queued or running. Finish or cancel its jobs first.');
      const before = snapshot;
      const mark = state => publish({ ...before, install: null, error: null,
        graphs: before.graphs.map(g => modelId(g) === id ? { ...g, state, bytesReceived: 0 } : g) });
      // Stop new dispatches before yielding. The server also refuses a live lease.
      mark('removing');
      try {
        await request('/' + encodeURIComponent(id), 'DELETE');
      } catch (error) {
        publish(before);
        throw error;
      }
      mark('missing');
    });
  }

  function open(invoker) {
    view ??= modelDialog({
      getSnapshot: () => snapshot, getQueue: () => queue,
      pending: () => busy || !!loading, refresh, install, remove, cancel,
    });
    return view.show(invoker);
  }

  function cancel() {
    if (snapshot.install?.state === 'running') return checkInstall(snapshot.install.id, true);
  }

  const button = globalThis.document?.getElementById('cutout-models-btn');
  button?.addEventListener('click', () => open(button));
  return {
    getSnapshot: () => snapshot, refresh, open, install, remove, cancel,
    bindQueue(value) { queue = value; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function size(bytes) {
  return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.round(bytes / 1e6) + ' MB';
}

function modelDialog({ getSnapshot, getQueue, pending, refresh, install, remove, cancel }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'cutout-models-dialog';
  dialog.className = 'modal';
  dialog.setAttribute('aria-labelledby', 'cutout-models-title');
  dialog.innerHTML = `
    <div class="modal-card">
      <header class="modal-header">
        <h2 id="cutout-models-title">CutOut models</h2>
        <button class="btn btn-secondary" data-refresh>Refresh</button>
        <button class="btn btn-secondary" data-close autofocus>Close</button>
      </header>
      <div role="status" data-notice></div>
      <section data-inventory hidden>
        <div class="model-actions">
          <label>Model bundle<select></select></label>
          <button class="btn btn-accent" data-install>Install</button>
          <button class="btn btn-secondary" data-cancel hidden>Cancel download</button>
        </div>
        <div data-size></div>
        <div data-rows></div>
        <p>Models are shared across bundles. Removing a model keeps saved results and edits.</p>
      </section>
      <section data-settings hidden>
        <label><input type="checkbox" data-prefetch> Run other installed models in the background</label>
        <p>Applies to individual runs only. Bulk runs use exactly the models you choose.</p>
        <form class="model-actions">
          <label>Inference threads<input type="number" min="1" step="1" required data-threads aria-describedby="cutout-thread-hint"></label>
          <button class="btn btn-secondary">Apply CPU settings</button>
        </form>
        <p id="cutout-thread-hint">One model runs at a time. This browser remembers the thread count for this app address when storage is available.</p>
        <p role="status" data-budget></p>
      </section>
    </div>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const select = find('select');
  for (const bundle of bundles) select.add(new Option(bundle.name));
  select.onchange = render;
  find('[data-close]').onclick = () => dialog.close();
  find('[data-refresh]').onclick = refreshDialog;
  find('[data-cancel]').onclick = cancel;
  const installButton = find('[data-install]');
  installButton.onclick = () => install(bundles[select.selectedIndex].ids).catch(() => {}); // Shown in data-notice.

  const rows = new Map();
  for (const id of ids) {
    const row = document.createElement('div');
    row.className = 'model-row';
    row.dataset.modelId = id;
    row.innerHTML = `
      <div><strong></strong><div><a target="_blank" rel="noreferrer"></a> · <a target="_blank" rel="noreferrer"></a></div></div>
      <span></span><button class="btn btn-secondary" hidden>Remove</button>
      <progress hidden></progress>`;
    const name = CUTOUT_MODEL_NAMES[id];
    row.querySelector('strong').textContent = name;
    const [source, license] = row.querySelectorAll('a');
    const button = row.querySelector('button');
    const progress = row.querySelector('progress');
    button.setAttribute('aria-label', 'Remove ' + name);
    progress.setAttribute('aria-label', 'Downloading ' + name);
    button.onclick = () => {
      const graph = getSnapshot().graphs.find(g => modelId(g) === id);
      const affected = bundles.filter(b => b.ids.length > 1 && b.ids.includes(id));
      if (confirm(`Remove ${name} (${size(graph.byteLength)})?\n\nThis also removes it from ${affected.map(b => b.name).join(' and ')}. Saved results stay in your project.`)) {
        remove(id).catch(() => {}); // Shown in data-notice.
      }
    };
    find('[data-rows]').append(row);
    rows.set(id, { row, source, license, button, progress, status: row.querySelector('span') });
  }

  const labels = { missing: 'Not installed', ready: 'Installed', unusable: 'Needs reinstall',
    downloading: 'Downloading', verifying: 'Verifying', removing: 'Removing' };

  function render() {
    if (!dialog.open) return;
    const { available, runtime, graphs, install, error } = getSnapshot();
    const active = running(install);
    const locked = active || pending();
    find('[data-refresh]').disabled = pending();
    find('[data-inventory]').hidden = !available;
    find('[data-settings]').hidden = !available || !runtime.available || !getQueue();
    let notice = error;
    if (!available && pending()) notice = 'Checking local models…';
    else if (available && !runtime.available) {
      notice = [notice, 'Automatic runs need the CutOut runtime. Use the native app or install it once with Python 3.12+ and compatible wheels. For Portable, run ./start-local.sh --cutout (Mac/Linux) or .\\Start-Local-Windows.bat --cutout (Windows), then start normally.'].filter(Boolean).join(' ');
    } else if (!notice && active) {
      const done = install.graphs.filter(graph => graph.state === 'ready').length;
      notice = install.state === 'cancelling' ? 'Cancelling download…'
        : `${done} of ${install.graphs.length} completed. Downloads continue if you close this window.`;
    } else if (!notice && install) {
      notice = { complete: 'Installation complete.', cancelled: 'Download cancelled. Completed models are installed.' }[install.state];
    }
    const message = find('[data-notice]');
    if (message.textContent !== (notice || '')) message.textContent = notice || '';
    if (!available) return;
    const selected = bundles[select.selectedIndex].ids;
    const missing = graphs.filter(g => selected.includes(modelId(g)) && g.state !== 'ready');
    const bytes = missing.reduce((n, g) => n + g.byteLength, 0);
    find('[data-size]').textContent = bytes
      ? `${selected.length - missing.length} of ${selected.length} installed · ${size(bytes)} download and disk space (${bytes.toLocaleString()} bytes)`
      : 'All selected models are installed.';
    select.disabled = locked;
    installButton.disabled = locked || !bytes;
    installButton.hidden = active;
    installButton.textContent = install?.state === 'failed' ? 'Retry install' : 'Install';
    find('[data-cancel]').hidden = !active;
    find('[data-cancel]').disabled = pending() || install?.state === 'cancelling';
    for (const graph of graphs) {
      const id = modelId(graph);
      const { row, source, license, status, button, progress } = rows.get(id);
      row.classList.toggle('is-selected', selected.includes(id));
      // The publisher link opens the pinned source page. Only Install should fetch a weight file.
      source.href = graph.sourceUrl.replace('/resolve/', '/blob/');
      source.textContent = id.startsWith('toonout') ? 'sprited' : 'ZhengPeng7';
      license.href = graph.licenseUrl;
      license.textContent = graph.license;
      button.hidden = !['ready', 'unusable'].includes(graph.state);
      button.disabled = locked;
      progress.hidden = graph.state !== 'downloading';
      progress.max = graph.byteLength;
      progress.value = graph.bytesReceived || 0;
      const received = progress.hidden ? '' : size(progress.value) + ' / ';
      status.textContent = `${labels[graph.state]} · ${received}${size(graph.byteLength)}`;
    }
  }

  const form = find('form');
  const threads = find('[data-threads]');
  const budget = find('[data-budget]');
  const prefetch = find('[data-prefetch]');
  prefetch.onchange = () => getQueue().setPrefetch(prefetch.checked);
  let changing = false;
  async function loadSettings(change) {
    const queue = getQueue();
    if (!queue || changing) return;
    prefetch.checked = queue.getPrefetch();
    changing = true;
    form.inert = true;
    budget.textContent = change ? 'Applying after the current run finishes…' : 'Checking CPU settings…';
    try {
      const capacity = await (change ? queue.setCapacity(change) : queue.getCapacity());
      threads.max = capacity.visibleLogicalCPUs;
      threads.value = capacity.inferenceThreads;
      budget.textContent = `${capacity.visibleLogicalCPUs} logical CPUs available · ${capacity.threadsPerSlot} ${capacity.threadsPerSlot === 1 ? 'thread' : 'threads'} per run. More threads can slow other work.`;
      form.inert = false;
    } catch (error) {
      budget.textContent = error.message || 'Refresh to retry CPU settings.';
      form.inert = !change;
    } finally {
      changing = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    loadSettings({ inferenceThreads: threads.valueAsNumber, slots: 1 });
  };

  async function refreshDialog() {
    const snapshot = await refresh();
    if (dialog.open && snapshot.runtime.available) await loadSettings();
    return snapshot;
  }

  function show(invoker) {
    if (!dialog.open) {
      dialog.onclose = () => invoker?.focus?.({ preventScroll: true });
      dialog.showModal();
    }
    return refreshDialog();
  }
  return { render, show };
}
