// Deck and result navigation share one view. Targets are bound only on activation.
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function write(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function count(n, singular, plural = singular + 's') {
  return n + ' ' + (n === 1 ? singular : plural);
}

function cardName(row) {
  return row.name || 'Untitled card';
}

function cardInfo(row) {
  return [row.section, row.qty > 1 ? '×' + row.qty : ''].filter(Boolean).join(' · ');
}

function statusOf(row) {
  if (row.unavailable) return row.unavailable;
  const state = row.applied ? 'Applied' : row.changed ? 'Changed since batch' : row.state || '';
  const label = state.charAt(0).toUpperCase() + state.slice(1);
  const progress = row.total ? row.ready + '/' + row.total : '';
  return [label, progress, row.reason].filter(Boolean).join(' · ');
}

export function createFilmstrip({ rows: initialRows, subscribe, resolveTarget }) {
  return { mount(host, { target, selectTarget }) {
    let rows = [];
    const strip = element('nav', 'cutout-strip');
    strip.setAttribute('aria-label', 'Studio cards');
    strip.innerHTML = `
      <div class="cutout-strip-bar">
        <button type="button" aria-label="Previous card">‹ Previous</button>
        <span role="status"></span>
        <button type="button" aria-label="Next card">Next ›</button>
        <button type="button" aria-expanded="true">Hide cards</button>
      </div>
      <div class="cutout-strip-list"></div>
      <div role="alert"></div>`;
    const [bar, list, error] = strip.children;
    const [previous, position, next, toggle] = bar.children;
    let current = target.tileId;
    let busy = false;
    let active = true;
    const buttons = new Map();
    const thumbnails = new IntersectionObserver((entries) => {
      for (const { target: button, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        const source = buttons.get(button.dataset.tileId)?.canvas;
        if (source?.width && source.height) {
          const thumb = element('canvas');
          thumb.width = 64;
          thumb.height = Math.round(64 * source.height / source.width);
          thumb.getContext('2d').drawImage(source, 0, 0, thumb.width, thumb.height);
          button.prepend(thumb);
        }
        thumbnails.unobserve(button);
      }
    }, { root: list });

    let before, after;
    function controls() {
      const index = rows.findIndex(row => row.tileId === current);
      before = rows.findLast((row, i) => i < index && !row.unavailable);
      after = index < 0 ? null : rows.find((row, i) => i > index && !row.unavailable);
      previous.disabled = busy || !before;
      next.disabled = busy || !after;
      list.inert = busy;
      const currentStatus = list.hidden && index >= 0 ? statusOf(rows[index]) : '';
      write(position, index < 0 ? 'Cards' : [(index + 1) + ' of ' + rows.length, currentStatus].filter(Boolean).join(' · '));
    }

    function update(selected) {
      buttons.get(current)?.button.removeAttribute('aria-current');
      current = selected.tileId;
      const button = buttons.get(current)?.button;
      button?.setAttribute('aria-current', 'true');
      if (!list.hidden) button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      controls();
    }

    async function visit(tileId) {
      if (busy || tileId === current) return;
      error.textContent = '';
      busy = true;
      controls();
      try {
        const selected = await resolveTarget(tileId);
        if (!active) return;
        if (!selected || await selectTarget(selected) === false) {
          error.textContent = 'Unable to open this card. Check the artwork and try again.';
        } else if (active && current !== selected.tileId) update(selected);
      } catch (cause) {
        error.textContent = cause.message || 'Could not open this card.';
      } finally {
        busy = false;
        if (active) controls();
      }
    }

    previous.onclick = () => visit(before.tileId);
    next.onclick = () => visit(after.tileId);
    toggle.onclick = () => {
      list.hidden = !list.hidden;
      toggle.setAttribute('aria-expanded', String(!list.hidden));
      toggle.textContent = list.hidden ? 'Show cards' : 'Hide cards';
      update({ tileId: current });
    };
    function addCard(row) {
      const button = element('button');
      button.type = 'button';
      button.dataset.tileId = row.tileId;
      button.onclick = () => visit(row.tileId);
      const status = element('small');
      button.append(element('strong', '', cardName(row)), element('small', '', cardInfo(row)), status);
      buttons.set(row.tileId, { button, status, canvas: row.canvas });
      list.append(button);
      if (row.canvas) thumbnails.observe(button);
    }
    function refresh(snapshot) {
      const changed = rows.length !== snapshot.rows.length || snapshot.rows.some((row, i) =>
        row.tileId !== rows[i].tileId || row.name !== rows[i].name || row.qty !== rows[i].qty ||
        row.section !== rows[i].section || row.canvas !== rows[i].canvas);
      rows = snapshot.rows;
      if (changed) {
        thumbnails.disconnect();
        buttons.clear();
        list.replaceChildren();
        rows.forEach(addCard);
        update({ tileId: current });
      }
      for (const row of rows) {
        const item = buttons.get(row.tileId);
        if (item.button.disabled !== Boolean(row.unavailable)) item.button.disabled = Boolean(row.unavailable);
        const label = statusOf(row);
        if (item.status.textContent !== label) {
          item.status.textContent = label;
          item.status.title = label;
        }
      }
      controls();
    }
    host.append(strip);
    refresh({ rows: initialRows });
    const unsubscribe = subscribe?.(refresh);
    return { update, destroy() {
      active = false;
      unsubscribe?.();
      thumbnails.disconnect();
      strip.remove();
    } };
  } };
}

function duration(ms) {
  if (!Number.isFinite(ms)) return 'unknown';
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return seconds + ' s';
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes + ' min';
  return Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min';
}

function size(bytes) {
  if (!Number.isFinite(bytes)) return 'Unknown';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return Math.ceil(bytes / 1024) + ' KiB';
  return (bytes / 1048576).toFixed(1) + ' MiB';
}

function checkbox(name, value, label) {
  const box = element('input');
  box.type = 'checkbox';
  box.name = name;
  box.value = value;
  const option = element('label');
  option.append(box, element('span', '', label));
  return option;
}

const bulkMarkup = `
  <header>
    <h2 id="cutout-bulk-title">Bulk cutouts</h2>
    <button type="button" class="btn btn-secondary btn-compact" data-action="close">Close</button>
  </header>
  <section class="bulk-setup">
    <div>
      <div class="bulk-tools">
        <strong>Cards</strong>
        <button class="btn btn-secondary btn-compact" data-action="all">Select all eligible</button>
        <button class="btn btn-secondary btn-compact" data-action="clear">Clear</button>
      </div>
      <p data-field="count" role="status"></p>
      <div class="bulk-list" aria-label="Deck cards" role="group"></div>
      <p>Uses the whole original artwork. To edit a single copy, split it in Cards first.</p>
    </div>
    <div>
      <div class="bulk-tools">
        <strong>Models</strong>
        <button class="btn btn-secondary btn-compact" data-action="models">Manage models</button>
      </div>
      <div class="bulk-models" aria-label="Models" role="group"></div>
      <p data-field="availability"></p>
      <label>When processing finishes
        <select name="mode">
          <option value="review">Review each card</option>
          <option value="auto">Apply a preferred model automatically</option>
        </select>
      </label>
      <div class="bulk-auto" hidden>
        <label>Preferred model<select name="preferred"></select></label>
        <div class="bulk-tools">${['foreground', 'background'].map(role => `
          <label>${role === 'foreground' ? 'Foreground' : 'Background'}
            <select name="${role}">
              <option value="skip">Skip</option>
              <option value="add">Add to empty</option>
              <option value="replace">Replace occupied</option>
            </select>
          </label>`).join('')}
        </div>
        <p>Changed cards, conflicting drafts and incomplete linked groups stay in review.</p>
        <div class="bulk-warning">
          <strong>Bulk Apply has no editor Undo.</strong>
          <div data-field="replacements"></div>
        </div>
      </div>
    </div>
  </section>
  <section class="bulk-dashboard" hidden>
    <div class="bulk-tools">
      <strong data-field="progress" role="status"></strong>
      <button class="btn btn-secondary btn-compact" data-action="pause">Pause</button>
      <button class="btn btn-secondary btn-compact" data-action="cancel">Cancel batch</button>
      <button class="btn btn-secondary btn-compact" data-action="retry">Retry failed</button>
    </div>
    <progress aria-label="Processing"></progress>
    <div class="bulk-list"></div>
  </section>
  <p role="alert"></p>
  <footer>
    <div data-field="estimate" role="status"></div>
    <button class="btn btn-primary" data-action="start">Start processing</button>
    <button class="btn btn-secondary" data-action="new" hidden>New batch</button>
    <button class="btn btn-primary" data-action="results" hidden>Open results</button>
  </footer>`;

export function mountBulkView({ host, controller, models }) {
  const launcher = element('button', 'btn btn-secondary btn-compact', 'Bulk cutouts');
  launcher.type = 'button';
  launcher.setAttribute('aria-haspopup', 'dialog');
  const dialog = element('dialog');
  dialog.id = 'cutout-bulk';
  dialog.setAttribute('aria-labelledby', 'cutout-bulk-title');
  dialog.innerHTML = bulkMarkup;
  document.body.append(dialog);
  host.append(launcher);
  const query = selector => dialog.querySelector(selector);
  const action = name => query('[data-action="' + name + '"]');
  const field = name => query('[data-field="' + name + '"]');
  const setup = query('.bulk-setup');
  const deck = setup.querySelector('.bulk-list');
  const modelList = query('.bulk-models');
  const dashboard = query('.bulk-dashboard');
  const progress = query('progress');
  const results = dashboard.querySelector('.bulk-list');
  const alert = query('[role="alert"]');
  const [mode, preferred, foreground, background] = dialog.querySelectorAll('select');
  const cards = new Map();
  const entries = new Map();
  let invoker = launcher;

  function renderSetup({ rows, modelIds, policy, estimate, reason, canStart }) {
    if (rows.length !== cards.size || rows.some((row, i) => deck.children[i].firstChild.value !== row.tileId)) {
      cards.clear();
      deck.replaceChildren();
      for (const row of rows) {
        const option = checkbox('bulk-card', row.tileId, cardName(row));
        option.append(element('small'), element('small', 'bulk-unavailable'));
        cards.set(row.tileId, option.firstChild);
        deck.append(option);
      }
    }
    let tiles = 0, copies = 0;
    for (const row of rows) {
      const box = cards.get(row.tileId);
      const [, name, info, reason] = box.parentElement.children;
      write(name, cardName(row));
      write(info, cardInfo(row));
      write(reason, row.unavailable || '');
      reason.hidden = !row.unavailable;
      box.checked = row.selected;
      box.disabled = Boolean(row.unavailable);
      if (row.selected) {
        tiles++;
        copies += row.qty;
      }
    }
    write(field('count'), rows.length ? `${count(tiles, 'tile')} · ${count(copies, 'copy', 'copies')} selected`
      : 'Add cards to the deck to begin.');
    action('all').disabled = !rows.some(row => !row.selected && !row.unavailable);
    action('clear').disabled = tiles === 0;

    const { graphs, runtime } = models.getSnapshot();
    const ready = graphs.filter(graph => graph.state === 'ready' && runtime.available);
    if (modelList.children.length !== graphs.length || graphs.some((graph, i) =>
      modelList.children[i].firstChild.value !== graph.pin.modelId)) {
      modelList.replaceChildren(...graphs.map(graph => checkbox('bulk-model', graph.pin.modelId, graph.name)));
    }
    graphs.forEach((graph, i) => {
      const box = modelList.children[i].firstChild;
      box.disabled = !ready.includes(graph);
      box.checked = modelIds.includes(graph.pin.modelId);
    });
    write(field('availability'), !runtime.available ? 'Local inference is unavailable. Saved results still open in Studio.'
      : ready.length ? 'Only checked models will run.' : 'Install a model to start processing.');

    mode.value = policy.mode;
    query('.bulk-auto').hidden = mode.value !== 'auto';
    const chosen = ready.filter(graph => modelIds.includes(graph.pin.modelId));
    preferred.replaceChildren(new Option('Choose a model', ''), ...chosen.map(graph => new Option(graph.name, graph.pin.modelId)));
    preferred.value = chosen.some(graph => graph.pin.modelId === policy.preferredModelId) ? policy.preferredModelId : '';
    foreground.value = policy.choices.foreground;
    background.value = policy.choices.background;
    const warnings = [];
    for (const role of ['foreground', 'background']) {
      if (policy.choices[role] !== 'replace' || !estimate?.replacements) continue;
      const names = estimate.replacementNames?.[role] ?? [];
      warnings.push(`Replace ${count(estimate.replacements[role], 'occupied ' + role + ' slot')}` +
        (names.length ? ' on ' + names.join(', ') : '') + '.');
    }
    write(field('replacements'), warnings.join(' '));
    const summary = tiles && modelIds.length && estimate ? [
      `${estimate.hits} cached · ${count(estimate.misses, 'unique run')} · ${estimate.joined} joined`,
      `Estimated time ${duration(estimate.etaMs)} · ${count(estimate.affectedCopies, 'affected copy', 'affected copies')}`,
      `Worst-case project growth ${size(estimate.addedBytes)}. Compression may reduce the saved size.`,
    ] : [];
    if (reason) summary.push(reason);
    write(field('estimate'), summary.join('\n'));
    action('start').disabled = !canStart;
  }

  function renderDashboard(batch) {
    const { done, total, settled, paused, applying, cancelled, openCount, rows } = batch;
    const label = cancelled ? 'Cancelled' : applying ? 'Waiting to apply' : settled ? 'Finished' : paused ? 'Paused' : 'Running';
    write(field('progress'), `${label} · ${done}/${total}` + (settled || paused || cancelled ? '' : ' · ETA ' + duration(batch.etaMs)));
    progress.max = total || 1;
    progress.value = done;
    action('pause').hidden = settled || cancelled;
    action('pause').disabled = !paused && !rows.some(row => row.items.some(item => item.state === 'queued'));
    write(action('pause'), paused ? 'Resume' : 'Pause');
    action('cancel').hidden = (settled && !applying) || cancelled;
    action('retry').hidden = !batch.canRetry;
    action('new').hidden = !settled || applying;
    action('results').disabled = !openCount;
    write(field('estimate'), settled ? '' : 'You can close this window and keep working.');
    const names = new Map(models.getSnapshot().graphs.map(graph => [graph.pin.modelId, graph.name]));
    for (const row of rows) {
      let item = entries.get(row.tileId);
      if (!item) {
        const button = element('button');
        const title = element('strong', '', [cardName(row), cardInfo(row)].filter(Boolean).join(' · '));
        const status = element('span');
        const detail = element('small');
        button.append(title, status, detail);
        button.onclick = () => showResults(row.tileId);
        results.append(button);
        item = { button, status, detail };
        entries.set(row.tileId, item);
      }
      const disabled = !row.ready || Boolean(row.unavailable);
      if (item.button.disabled !== disabled) item.button.disabled = disabled;
      write(item.status, statusOf(row));
      write(item.detail, row.items.map(entry => {
        const state = entry.cached ? 'cached' : entry.draining ? 'finishing cancelled work' : entry.state;
        return (names.get(entry.modelId) || entry.modelId) + ' · ' + state + (entry.error ? ' (' + entry.error + ')' : '');
      }).join('  /  '));
    }
  }

  function resetLists() {
    deck.replaceChildren();
    cards.clear();
    results.replaceChildren();
    entries.clear();
  }

  function render(snapshot) {
    const { batch } = snapshot;
    write(launcher, batch ? `Bulk cutouts · ${batch.done}/${batch.total}` : 'Bulk cutouts');
    if (batch) write(action('results'), 'Open ' + count(batch.openCount, 'result'));
    if (!dialog.open) return;
    if (dashboard.hidden === Boolean(batch)) resetLists();
    setup.hidden = Boolean(batch);
    dashboard.hidden = !batch;
    action('start').hidden = Boolean(batch);
    action('results').hidden = !batch;
    if (batch) {
      renderDashboard(batch);
      write(alert, snapshot.reason || '');
    } else {
      action('new').hidden = true;
      renderSetup(snapshot);
    }
  }

  function open(from = launcher) {
    invoker = from || launcher;
    alert.textContent = '';
    if (!dialog.open) dialog.showModal();
    render(controller.getSnapshot());
  }

  async function run(fn) {
    alert.textContent = '';
    try {
      await fn();
    } catch (cause) {
      if (!dialog.open) open(invoker);
      alert.textContent = cause.message || 'Could not complete this action.';
    }
  }
  function showResults(tileId) {
    dialog.close();
    run(async () => {
      if (!await controller.openResults(tileId, invoker)) {
        throw Error(controller.getSnapshot().reason || 'This artwork changed. Choose another result.');
      }
    });
  }
  launcher.onclick = () => run(() => controller.open(launcher));
  dialog.onclose = () => {
    if (dialog.open) return;
    resetLists();
    controller.close();
  };
  action('close').onclick = () => dialog.close();
  action('all').onclick = () => controller.selectAll();
  action('clear').onclick = () => controller.clearSelection();
  action('models').onclick = event => run(() => models.open(event.currentTarget));
  action('start').onclick = () => run(() => controller.start());
  action('new').onclick = () => run(() => controller.newBatch());
  action('pause').onclick = () => controller.getSnapshot().batch.paused ? controller.resume() : controller.pause();
  action('cancel').onclick = () => controller.cancel();
  action('retry').onclick = () => run(() => controller.retryFailed());
  action('results').onclick = () => showResults();
  deck.onchange = ({ target }) => controller.setSelected(target.value, target.checked);
  modelList.onchange = () => controller.setModels(Array.from(modelList.querySelectorAll(':enabled:checked'), box => box.value));
  for (const select of [mode, preferred, foreground, background]) {
    select.onchange = () => controller.setPolicy({
      mode: mode.value, preferredModelId: preferred.value || null,
      choices: { foreground: foreground.value, background: background.value },
    });
  }
  const unsubscribe = controller.subscribe(render);
  return { open, close: () => dialog.close(), destroy() {
    unsubscribe();
    dialog.onclose = null;
    dialog.close();
    dialog.remove();
    launcher.remove();
  } };
}
