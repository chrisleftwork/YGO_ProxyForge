/** Project-owned CutOut Studio data. Hosts keep a store per live project. */
import { archiveSize, checkLimit, LIMITS, ProjectError } from './archive.js';
import { attachmentIdOf, ATTACHMENT_ID, IMAGE_MIMES } from './attachments.js';

const own = (value, key) => Object.hasOwn(value, key);
const isRecord = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const isId = value => typeof value === 'string' && ATTACHMENT_ID.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const fail = (path, reason = 'value') => { throw new ProjectError('slot', { slot: 'studio', path, reason }); };

function shape(value, fields, path, optional = []) {
  if (!isRecord(value) || fields.some(key => !own(value, key)) ||
      Object.keys(value).some(key => !fields.includes(key) && !optional.includes(key))) fail(path, 'shape');
}

function json(value, path, depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (depth >= LIMITS.jsonDepth) fail(path, 'depth');
  if (Array.isArray(value)) return Object.freeze(value.map(item => json(item, path, depth + 1)));
  if (!isRecord(value)) fail(path);
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, path, depth + 1)])));
}

function dimensions(width, height, path) {
  if (!positive(width) || !positive(height)) fail(path, 'dimensions');
  checkLimit('sourcePixels', width * height, { path });
}

function checkOriginal(value, path) {
  shape(value, ['attachmentId', 'mime', 'byteLength', 'width', 'height'], path);
  const { attachmentId, mime, byteLength, width, height } = value;
  if (!isId(attachmentId) || !IMAGE_MIMES.includes(mime) || !positive(byteLength)) fail(path);
  dimensions(width, height, path);
  checkLimit('sourceBytes', byteLength, { path });
  return Object.freeze({ attachmentId, mime, byteLength, width, height });
}

function sameOriginal(a, b) {
  return Boolean(a && b && a.attachmentId === b.attachmentId && a.mime === b.mime &&
    a.byteLength === b.byteLength && a.width === b.width && a.height === b.height);
}

function checkRegion(value, path) {
  if (value?.kind === 'whole') {
    shape(value, ['kind'], path);
    return Object.freeze({ kind: 'whole' });
  }
  shape(value, ['kind', 'maskId', 'framing'], path);
  if (value.kind !== 'region' || !isId(value.maskId) || !['enlarge', 'canvas'].includes(value.framing)) fail(path);
  return Object.freeze({ kind: 'region', maskId: value.maskId, framing: value.framing });
}

/** Identical originals and preprocessing can reuse a result across every card and interchange. */
export function resultKey({ original, region }, pin) {
  return JSON.stringify([original.attachmentId, original.width, original.height, region.kind,
    region.maskId ?? null, region.framing ?? null, pin.modelId, pin.weightDigest, pin.recipeVersion]);
}

function checkResult(value, path) {
  shape(value, ['key', 'input', 'pin', 'rawMaskId', 'provenance'], path);
  shape(value.input, ['original', 'region'], path + '.input');
  const original = checkOriginal(value.input.original, path + '.input.original');
  const region = checkRegion(value.input.region, path + '.input.region');
  const input = Object.freeze({ original, region });
  const { pin, provenance, rawMaskId, key } = value;
  shape(pin, ['modelId', 'weightDigest', 'recipeVersion'], path + '.pin');
  if (typeof pin.modelId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(pin.modelId) ||
      typeof pin.weightDigest !== 'string' || !/^(?:sha256:)?[0-9a-f]{64}$/.test(pin.weightDigest) ||
      !positive(pin.recipeVersion) || key !== resultKey(input, pin) || !isId(rawMaskId)) fail(path, 'result');
  shape(provenance, ['runtime', 'effectiveThreads', 'alignment'], path + '.provenance');
  if (!label(provenance.runtime) || !positive(provenance.effectiveThreads) ||
      !(provenance.alignment === null || isRecord(provenance.alignment))) fail(path + '.provenance');
  return Object.freeze({ key, input, pin: Object.freeze({ ...pin }), rawMaskId,
    provenance: json(provenance, path + '.provenance') });
}

function checkDraft(value, path) {
  shape(value, ['region', 'acceptedMaskId', 'pending', 'edges', 'view', 'motion'], path, ['overlay']);
  const { acceptedMaskId, edges, view, motion } = value;
  const region = checkRegion(value.region, path + '.region');
  shape(edges, ['offset', 'blur'], path + '.edges');
  if (!(acceptedMaskId === null || isId(acceptedMaskId)) ||
      !Number.isInteger(edges.offset) || Math.abs(edges.offset) > 8 ||
      !Number.isFinite(edges.blur) || edges.blur < 0 || edges.blur > 4 ||
      !label(view) || typeof motion !== 'boolean' ||
      (own(value, 'overlay') && typeof value.overlay !== 'boolean')) fail(path);
  let pending = null;
  if (value.pending !== null) {
    shape(value.pending, ['resultKey', 'correctionsId', 'workingKeptId'], path + '.pending');
    const { resultKey, correctionsId, workingKeptId } = value.pending;
    if (typeof resultKey !== 'string' || !resultKey ||
        !(correctionsId === null || isId(correctionsId)) ||
        !(workingKeptId === null || isId(workingKeptId))) fail(path + '.pending');
    pending = Object.freeze({ resultKey, correctionsId, workingKeptId });
  }
  return Object.freeze({ region, acceptedMaskId, pending, edges: Object.freeze({ ...edges }), view, motion,
    ...(own(value, 'overlay') ? { overlay: value.overlay } : {}) });
}

function putDistinct(map, key, row, path) {
  if (map.has(key)) fail(path, 'duplicate');
  map.set(key, row);
}

function* regionRefs(region) {
  if (region.kind === 'region') yield [region.maskId, 'region'];
}

function* draftRefs(draft) {
  if (!draft) return;
  yield* regionRefs(draft.region);
  if (draft.acceptedMaskId) yield [draft.acceptedMaskId, 'matte'];
  if (draft.pending?.correctionsId) yield [draft.pending.correctionsId, 'corrections'];
  if (draft.pending?.workingKeptId) yield [draft.pending.workingKeptId, 'matte'];
}

function* resultRefs(result) {
  yield* regionRefs(result.input.region);
  yield [result.rawMaskId, 'matte'];
}

function requirePending(snapshot, result, source, path) {
  if (snapshot?.pending && (!result || !sameOriginal(result.input.original, source) ||
      result.input.region.kind !== snapshot.region.kind ||
      result.input.region.maskId !== snapshot.region.maskId ||
      result.input.region.framing !== snapshot.region.framing)) fail(path, 'pending-result');
}

function checkMaskRow(row) {
  shape(row, ['id', 'memberId', 'width', 'height', 'byteLength'], 'masks');
  if (!isId(row.id) || !isId(row.memberId) || !positive(row.byteLength)) fail('masks');
  dimensions(row.width, row.height, 'masks');
  checkLimit('sourceBytes', row.byteLength, { path: 'masks' });
  return Object.freeze({ ...row });
}

/** Verify the shared manifest, including every source, result and plane reference. */
export function validateCutoutStudio(studio) {
  shape(studio, ['v', 'sources', 'results', 'drafts', 'settings', 'masks'], '');
  if (studio.v !== 1) fail('v', 'version');
  for (const key of ['sources', 'results', 'drafts', 'masks']) {
    if (!Array.isArray(studio[key])) fail(key, 'shape');
  }
  shape(studio.settings, [], 'settings');
  const sources = new Map(), results = new Map(), drafts = new Map(), masks = new Map();
  for (const entry of studio.sources) {
    const original = checkOriginal(entry, 'sources');
    putDistinct(sources, original.attachmentId, original, 'sources');
  }
  for (const row of studio.masks) {
    const mask = checkMaskRow(row);
    putDistinct(masks, mask.id, mask, 'masks');
  }
  const usedSources = new Set(), usedMasks = new Set();
  function requirePlanes(refs, source, path) {
    for (const [id] of refs) {
      const mask = masks.get(id);
      if (!mask || source.width !== mask.width || source.height !== mask.height) fail(path, 'plane-reference');
      usedMasks.add(id);
    }
  }
  for (const entry of studio.results) {
    const result = checkResult(entry, 'results');
    const source = sources.get(result.input.original.attachmentId);
    if (!source || !sameOriginal(source, result.input.original)) fail('results', 'source-reference');
    usedSources.add(source.attachmentId);
    requirePlanes(resultRefs(result), source, 'results');
    putDistinct(results, result.key, result, 'results');
  }
  for (const row of studio.drafts) {
    shape(row, ['tileId', 'attachmentId', 'snapshot'], 'drafts');
    const source = sources.get(row.attachmentId);
    if (!(row.tileId === null || label(row.tileId)) || !source) fail('drafts', 'owner');
    const snapshot = row.snapshot === null ? null : checkDraft(row.snapshot, 'drafts.snapshot');
    usedSources.add(row.attachmentId);
    requirePlanes(draftRefs(snapshot), source, 'drafts');
    if (snapshot?.pending) requirePending(snapshot, results.get(snapshot.pending.resultKey), source, 'drafts');
    putDistinct(drafts, JSON.stringify([row.tileId, row.attachmentId]), Object.freeze({ ...row, snapshot }), 'drafts');
  }
  if (usedSources.size !== sources.size) fail('sources', 'unreferenced');
  if (usedMasks.size !== masks.size) fail('masks', 'unreferenced');
  const checked = Object.freeze({ v: 1, sources: Object.freeze([...sources.values()]),
    results: Object.freeze([...results.values()]), drafts: Object.freeze([...drafts.values()]),
    settings: Object.freeze({}), masks: Object.freeze([...masks.values()]) });
  cutoutMaskMembers(checked);
  return checked;
}

export function cutoutMaskMembers(studio) {
  const members = new Map();
  for (const { memberId, byteLength } of studio.masks) {
    if (members.has(memberId) && members.get(memberId) !== byteLength) fail('masks', 'member-size');
    members.set(memberId, byteLength);
  }
  checkLimit('imageMembers', members.size);
  return members;
}

function planeInput({ width, height, samples }) {
  dimensions(width, height, 'plane');
  if (!(samples instanceof Uint8Array || samples instanceof Uint8ClampedArray) ||
      samples.length !== width * height) fail('plane', 'length');
  return { width, height, samples };
}

function planeBytes(plane) {
  const { width, height, samples } = planeInput(plane);
  const bytes = new Uint8Array(8 + samples.length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  bytes.set(samples, 8);
  return bytes;
}

export function planeIdOf(plane) {
  return attachmentIdOf(planeBytes(plane));
}

function checkSamples(samples, roles) {
  if (roles.has('region') && samples.some(sample => sample !== 0 && sample !== 255)) fail('plane', 'region-samples');
  if (roles.has('corrections') && samples.some(sample => sample > 2)) fail('plane', 'correction-samples');
}

async function inflate({ id, width, height }, blob, roles, signal) {
  signal?.throwIfAborted();
  const samples = new Uint8Array(width * height);
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate'), { signal }).getReader();
  try {
    let position = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      const chunk = next.value;
      if (chunk.byteLength > samples.length - position) fail('plane', 'inflate-length');
      samples.set(chunk, position);
      position += chunk.byteLength;
    }
    if (position !== samples.length) fail('plane', 'inflate-length');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ProjectError) throw error;
    fail('plane', 'inflate');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (await planeIdOf({ width, height, samples }) !== id) fail('plane', 'digest');
  signal?.throwIfAborted();
  checkSamples(samples, roles);
  return { width, height, samples };
}

function roleIndex(studio) {
  const roles = new Map();
  for (const refs of [...studio.results.map(resultRefs), ...studio.drafts.map(row => draftRefs(row.snapshot))]) {
    for (const [id, role] of refs) {
      if (!roles.has(id)) roles.set(id, new Set());
      roles.get(id).add(role);
    }
  }
  return roles;
}

function requireBytes(value, length, path) {
  if (!(value instanceof Blob || value instanceof Uint8Array)) fail(path, 'bytes');
  const blob = value instanceof Blob ? value : new Blob([value]);
  if (blob.size !== length) fail(path, 'length');
  return blob;
}

const bundles = new WeakMap();
const captures = new WeakMap();

/** Portable imports verify content before the caller asks to replace live work. */
export async function validateCutoutBundle(data, { signal } = {}) {
  const studio = validateCutoutStudio(data.studio);
  const members = cutoutMaskMembers(studio);
  if (!(data.masks instanceof Map) || members.size !== data.masks.size) fail('masks', 'member-closure');
  const masks = new Map();
  for (const [memberId, length] of members) {
    signal?.throwIfAborted();
    const blob = requireBytes(data.masks.get(memberId), length, 'masks');
    if (await attachmentIdOf(await blob.arrayBuffer()) !== memberId) fail('masks', 'member-digest');
    masks.set(memberId, blob);
  }
  const roles = roleIndex(studio);
  for (const row of studio.masks) await inflate(row, masks.get(row.memberId), roles.get(row.id), signal);
  const originals = new Map();
  if (data.originals != null) {
    if (!(data.originals instanceof Map)) fail('sources', 'shape');
    for (const source of studio.sources) {
      const bytes = data.originals.get(source.attachmentId);
      if (bytes == null) continue;
      signal?.throwIfAborted();
      const blob = requireBytes(bytes, source.byteLength, 'sources');
      if (await attachmentIdOf(await blob.arrayBuffer()) !== source.attachmentId) fail('sources', 'digest');
      originals.set(source.attachmentId, blob);
    }
    if (originals.size !== data.originals.size) fail('sources', 'member-closure');
  }
  signal?.throwIfAborted();
  const checked = Object.freeze({ studio });
  bundles.set(checked, { studio, masks, originals });
  return checked;
}

function encodedPlane(entry) {
  if (entry.encoded) return Promise.resolve(entry.encoded);
  if (!entry.encoding) {
    entry.encoding = (async () => {
      const bytes = await new Response(new Blob([entry.samples]).stream()
        .pipeThrough(new CompressionStream('deflate'))).blob();
      const { id, width, height } = entry;
      const memberId = await attachmentIdOf(await bytes.arrayBuffer());
      const row = Object.freeze({ id, memberId, width, height, byteLength: bytes.size });
      entry.encoded = { row, bytes };
      entry.samples = null;
      return entry.encoded;
    })().finally(() => { entry.encoding = null; });
  }
  return entry.encoding;
}

function startEncoding(entry) {
  void encodedPlane(entry).catch(() => { /* Save or export retries and reports an encoding error. */ });
}

/** Takes the immutable checkpoint immediately and encodes unique referenced planes as needed. */
export async function encodeCutoutCapture(capture, { existingOriginals, signal } = {}) {
  if (capture === null) return null;
  const data = captures.get(capture);
  if (!data) fail('', 'capture');
  const { sources, results, drafts, planes, originals } = data;
  const masks = new Map(), rows = [];
  let totalBytes = 0;
  for (const entry of planes.values()) {
    signal?.throwIfAborted();
    const { row, bytes } = await encodedPlane(entry);
    rows.push(row);
    if (!masks.has(row.memberId)) {
      totalBytes += row.byteLength;
      checkLimit('fileBytes', totalBytes);
      checkLimit('imageMembers', masks.size + 1);
      masks.set(row.memberId, new Uint8Array(await bytes.arrayBuffer()));
    }
  }
  const studio = validateCutoutStudio({ v: 1, sources, results, drafts, settings: {}, masks: rows });
  const sourceBytes = new Map();
  for (const [id, blob] of originals) {
    if (existingOriginals?.has(id)) continue;
    signal?.throwIfAborted();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (await attachmentIdOf(bytes) !== id) fail('sources', 'digest');
    sourceBytes.set(id, bytes);
  }
  signal?.throwIfAborted();
  return { studio, masks, originals: sourceBytes };
}

/** Rebuild the live root from a project candidate whose encoded members were staged on Open. */
export function restoreCutoutStore(cutout) {
  return createCutoutStore(cutout);
}

export function createCutoutStore(cutout = null) {
  const sources = new Map(), results = new Map(), planes = new Map();
  const byTile = new Map(), byReservation = new Map();

  function draftOwner(target) {
    if (target.reservation != null) return [byReservation, target.reservation];
    if (label(target.tileId)) return [byTile, target.tileId];
    const key = target.binding;
    if (key == null) fail('drafts', 'owner');
    return [byReservation, key];
  }

  function draftRow(target) {
    const [owners, key] = draftOwner(target);
    return owners.get(key)?.get(target.original.attachmentId);
  }

  function putDraft(target, snapshot) {
    const [owners, key] = draftOwner(target);
    if (!owners.has(key)) owners.set(key, new Map());
    const { attachmentId } = target.original;
    const tileId = owners === byTile ? key : null;
    owners.get(key).set(attachmentId, Object.freeze({ tileId, attachmentId, snapshot }));
  }

  function discardDraft(target) {
    const [owners, key] = draftOwner(target);
    const drafts = owners.get(key);
    drafts?.delete(target.original.attachmentId);
    if (drafts?.size === 0) owners.delete(key);
  }

  function discardTileDrafts(tileId, { exceptAttachmentId } = {}) {
    const kept = byTile.get(tileId)?.get(exceptAttachmentId);
    if (kept) byTile.set(tileId, new Map([[exceptAttachmentId, kept]]));
    else byTile.delete(tileId);
  }

  function originalEntry(original, bytes) {
    const descriptor = checkOriginal(original, 'sources');
    const prior = sources.get(descriptor.attachmentId);
    if (prior && !sameOriginal(prior.descriptor, descriptor)) fail('sources', 'identity');
    const blob = bytes != null || !prior ? requireBytes(bytes, descriptor.byteLength, 'sources') : null;
    if (prior) return prior;
    const typed = blob.type === descriptor.mime ? blob : blob.slice(0, blob.size, descriptor.mime);
    return { descriptor, bytes: typed };
  }

  function retainOriginal(original, bytes, { target } = {}) {
    const entry = originalEntry(original, bytes);
    if (target && !sameOriginal(entry.descriptor, target.original)) fail('drafts', 'source-reference');
    if (target && !draftRow(target)) putDraft(target, null);
    sources.set(entry.descriptor.attachmentId, entry);
  }

  function getOriginalForTile(tileId, attachmentId) {
    const rows = byTile.get(tileId);
    const id = attachmentId ?? (rows?.size === 1 ? rows.keys().next().value : null);
    return rows?.has(id) ? sources.get(id).descriptor : null;
  }

  function getOriginalBytes(original) {
    const entry = sources.get(original.attachmentId);
    return entry && sameOriginal(original, entry.descriptor) ? entry.bytes : null;
  }

  function requireRefs(refs, source) {
    for (const [id, role] of refs) {
      const entry = planes.get(id);
      if (!entry || entry.width !== source.width || entry.height !== source.height) fail('plane', 'reference');
      if (role !== 'matte' && entry.kinds && !entry.kinds[role]) fail('plane', role + '-samples');
    }
  }

  function markRefs(refs) {
    for (const [id, role] of refs) planes.get(id).roles.add(role);
  }

  function checkedDraft(target, snapshot) {
    const source = sources.get(target.original.attachmentId)?.descriptor;
    if (!source || !sameOriginal(source, target.original)) fail('drafts', 'source-reference');
    if (snapshot === null) return null;
    const draft = checkDraft(snapshot, 'drafts.snapshot');
    requirePending(draft, results.get(draft.pending?.resultKey), source, 'drafts');
    requireRefs(draftRefs(draft), source);
    return draft;
  }

  function saveDraft(target, snapshot) {
    const draft = checkedDraft(target, snapshot);
    putDraft(target, draft);
    markRefs(draftRefs(draft));
  }

  function loadDraft(target) {
    return draftRow(target)?.snapshot ?? null;
  }

  function forkDraft(from, to, { move = false } = {}) {
    if (!sameOriginal(from.original, to.original)) fail('drafts', 'source-reference');
    const prior = draftRow(from);
    if (!prior) return false;
    const existing = draftRow(to);
    if (prior !== existing) {
      saveDraft(to, prior.snapshot);
      if (move) discardDraft(from);
    }
    return true;
  }

  function addPlane(entry) {
    planes.set(entry.id, entry);
    startEncoding(entry);
  }

  async function preparePlane(plane) {
    const { width, height } = plane;
    const bytes = planeBytes(plane);
    const samples = bytes.subarray(8);
    const id = await attachmentIdOf(bytes);
    return { id, width, height, samples, kinds: sampleKinds(samples), roles: new Set(), encoded: null };
  }

  async function internPlane(plane) {
    const entry = await preparePlane(plane);
    if (!planes.has(entry.id)) addPlane(entry);
    return entry.id;
  }

  async function readPlane(id, { signal } = {}) {
    signal?.throwIfAborted();
    const entry = planes.get(id);
    if (!entry) fail('plane', 'missing');
    const { width, height, samples, roles } = entry;
    if (samples) {
      checkSamples(samples, roles);
      return { width, height, samples: samples.slice() };
    }
    const { row, bytes } = entry.encoded;
    const plane = await inflate(row, bytes, roles, signal);
    entry.kinds ??= sampleKinds(plane.samples);
    return plane;
  }

  function listResults(original) {
    return [...results.values()].filter(row => sameOriginal(row.input.original, original));
  }

  async function publishResult(result, plane, { isCurrent = () => true, originalBytes } = {}) {
    if (!isCurrent()) return null;
    const rawMaskId = result.rawMaskId;
    const candidate = checkResult({ ...result, rawMaskId: rawMaskId ?? 'sha256:' + '0'.repeat(64) }, 'results');
    const entry = await preparePlane(plane);
    if (!isCurrent()) return null;
    if (rawMaskId != null && candidate.rawMaskId !== entry.id) fail('results', 'plane-identity');
    if (entry.width !== candidate.input.original.width || entry.height !== candidate.input.original.height) {
      fail('results', 'plane-reference');
    }
    const { original, region } = candidate.input;
    const originalData = originalEntry(original, originalBytes);
    requireRefs(regionRefs(region), original);
    const admitted = Object.freeze({ ...candidate, rawMaskId: entry.id });
    const prior = results.get(admitted.key);
    if (prior) return prior;
    sources.set(original.attachmentId, originalData);
    if (!planes.has(entry.id)) addPlane(entry);
    markRefs(resultRefs(admitted));
    results.set(admitted.key, admitted);
    return admitted;
  }

  function capture(options = {}) {
    const { target, resultKeys, tileIds, attachmentIds } = options;
    const chosenDrafts = [], chosenResults = new Map();
    if (target) {
      const snapshot = own(options, 'draft') ? checkedDraft(target, options.draft) : loadDraft(target);
      if (snapshot) chosenDrafts.push(Object.freeze({ tileId: null, attachmentId: target.original.attachmentId, snapshot }));
      const keys = resultKeys ?? listResults(target.original).map(result => result.key);
      for (const key of keys) {
        const result = results.get(key);
        if (!result || !sameOriginal(result.input.original, target.original)) fail('results', 'source-reference');
        chosenResults.set(key, result);
      }
      if (snapshot?.pending) {
        const result = results.get(snapshot.pending.resultKey);
        chosenResults.set(result.key, result);
      }
    } else {
      const live = tileIds == null ? null : new Set(tileIds);
      for (const [tileId, drafts] of byTile) {
        if (!live || live.has(tileId)) chosenDrafts.push(...drafts.values());
      }
      // Only the live project contributes art to Save. A running or completed
      // request may still hold an original for a tile that was since removed.
      const activeSources = live || attachmentIds != null
        ? new Set([...(attachmentIds ?? []), ...chosenDrafts.map(row => row.attachmentId)])
        : null;
      for (const row of results.values()) {
        if (activeSources && !activeSources.has(row.input.original.attachmentId)) continue;
        chosenResults.set(row.key, row);
      }
    }
    if (!chosenResults.size && !chosenDrafts.length) return null;
    const retained = new Map(), usedPlanes = new Map();
    function collect(sourceId, refs) {
      retained.set(sourceId, sources.get(sourceId));
      for (const [id] of refs) usedPlanes.set(id, planes.get(id));
    }
    for (const row of chosenDrafts) collect(row.attachmentId, draftRefs(row.snapshot));
    for (const result of chosenResults.values()) collect(result.input.original.attachmentId, resultRefs(result));
    const token = Object.freeze({});
    captures.set(token, { sources: [...retained.values()].map(entry => entry.descriptor),
      results: [...chosenResults.values()], drafts: chosenDrafts, planes: usedPlanes,
      originals: new Map([...retained].map(([id, entry]) => [id, entry.bytes])) });
    return token;
  }

  function installPlanes(studio, masks, roles = roleIndex(studio)) {
    for (const row of studio.masks) {
      const used = roles.get(row.id);
      if (!used) continue;
      if (!planes.has(row.id)) {
        planes.set(row.id, { id: row.id, width: row.width, height: row.height, samples: null,
          roles: used, encoded: { row, bytes: masks.get(row.memberId) } });
      } else {
        for (const role of used) planes.get(row.id).roles.add(role);
      }
    }
  }

  function importBundle(target, checked) {
    const bundle = bundles.get(checked);
    if (!bundle) fail('', 'unchecked-bundle');
    const { studio, originals, masks } = bundle;
    if (studio.sources.length !== 1 || !sameOriginal(studio.sources[0], target.original) ||
        studio.drafts.length > 1 || studio.drafts.some(row => row.tileId !== null || row.snapshot === null)) {
      fail('sources', 'identity');
    }
    const source = originalEntry(target.original, originals.get(target.original.attachmentId));
    draftOwner(target);
    // Pending follows the existing local result key. The sender's exact planes
    // are still kept wherever the draft refers to them directly.
    const additions = studio.results.filter(result => !results.has(result.key));
    const roles = roleIndex({ results: additions, drafts: studio.drafts });

    sources.set(source.descriptor.attachmentId, source);
    installPlanes(studio, masks, roles);
    for (const result of additions) results.set(result.key, result);
    if (studio.drafts.length) putDraft(target, studio.drafts[0].snapshot);
    return loadDraft(target);
  }

  function estimateBytes({ inputs = [], missingInputs = [], baseBytes = 0, baseMembers = 0,
    baseAttachmentIds = [], baseManifestBytes = 0 } = {}) {
    const snapshot = captures.get(capture());
    const seen = new Set(baseAttachmentIds), seenPlanes = new Set();
    let bytes = baseBytes, members = baseMembers;

    function include(id, size) {
      if (seen.has(id)) return;
      seen.add(id);
      bytes += size + MEMBER_OVERHEAD;
      members++;
    }
    function includePlane(entry) {
      if (!entry || seenPlanes.has(entry.id)) return;
      seenPlanes.add(entry.id);
      const row = entry.encoded?.row;
      include(row?.memberId ?? entry.id, row?.byteLength ?? deflateBound(entry.width * entry.height));
    }
    for (const source of snapshot?.sources ?? []) include(source.attachmentId, source.byteLength);
    for (const plane of snapshot?.planes.values() ?? []) includePlane(plane);
    const studioBytes = snapshot ? new TextEncoder().encode(JSON.stringify({ v: 1, sources: snapshot.sources,
      results: snapshot.results, drafts: snapshot.drafts, settings: {}, masks: [...snapshot.planes.values()].map(entry =>
        entry.encoded?.row ?? { id: entry.id, memberId: entry.id, width: entry.width, height: entry.height,
          byteLength: deflateBound(entry.width * entry.height) }) })).byteLength : 0;
    bytes += studioBytes;
    const knownBytes = bytes, knownMembers = members;
    let manifestBytes = baseManifestBytes + studioBytes;
    function includeInput(input) {
      const original = input.original ?? input;
      const hadOriginal = seen.has(original.attachmentId);
      include(original.attachmentId, original.byteLength);
      if (!hadOriginal) manifestBytes += JSON.stringify(original).length * 2;
      const plane = planes.get(input.region?.maskId);
      if (plane && !seenPlanes.has(plane.id)) manifestBytes += 256;
      includePlane(plane);
      return original;
    }
    for (const input of inputs) includeInput(input);
    const keys = new Set();
    for (const [index, entry] of missingInputs.entries()) {
      const input = entry.input ?? entry;
      const key = entry.key ?? index;
      if (keys.has(key) || results.has(key)) continue;
      keys.add(key);
      const original = includeInput(input);
      include(key, deflateBound(original.width * original.height));
      manifestBytes += JSON.stringify(input).length * 3 + 1024;
    }
    bytes += manifestBytes - baseManifestBytes - studioBytes;
    return { knownBytes, projectedBytes: bytes, addedBytes: bytes - knownBytes,
      knownMembers, projectedMembers: members, projectedManifestBytes: manifestBytes,
      exceeds: bytes > LIMITS.fileBytes || members > LIMITS.imageMembers || manifestBytes > LIMITS.manifestBytes };
  }

  if (cutout) {
    const studio = validateCutoutStudio(cutout.studio);
    const masks = new Map();
    for (const [id, size] of cutoutMaskMembers(studio)) {
      masks.set(id, requireBytes(cutout.masks.get(id), size, 'masks'));
    }
    for (const source of studio.sources) retainOriginal(source, cutout.originals.get(source.attachmentId));
    installPlanes(studio, masks);
    for (const result of studio.results) results.set(result.key, result);
    for (const row of studio.drafts) {
      if (row.tileId === null) fail('drafts', 'owner');
      putDraft({ tileId: row.tileId, original: sources.get(row.attachmentId).descriptor }, row.snapshot);
    }
  }

  return Object.freeze({ getResult: key => results.get(key) ?? null, getOriginalBytes, getOriginalForTile,
    publishResult, listResults, retainOriginal, internPlane, readPlane, loadDraft, saveDraft,
    forkDraft, discardDraft, discardTileDrafts, capture, estimateBytes, importBundle });
}

function sampleKinds(samples) {
  let region = true, corrections = true;
  for (const sample of samples) {
    if (sample !== 0 && sample !== 255) region = false;
    if (sample > 2) corrections = false;
    if (!region && !corrections) break;
  }
  return { region, corrections };
}

function deflateBound(size) {
  return size + Math.ceil(size / 1000) + 128;
}

const MEMBER_OVERHEAD = archiveSize([{ name: 'images/' + '0'.repeat(64), size: 0 }]) - archiveSize([]);
