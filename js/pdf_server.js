/**
 * Local Python Backend PDF Client
 * Detects whether the app is served by the local FastAPI + Pillow + ReportLab backend
 * and sends deck models to POST /api/export-pdf for fast multi-threaded PDF export.
 */

import { normalizeAssetMode, sourcePath, variantFor } from './assets.js';
import { checkedJobRequirements, computeLayout } from './pdf.js';
import { planCheckedOrdinaryFront } from './model.js';
import { ordinaryFacePolicy } from './typography.js';
import { ATTACHMENT_ID, attachmentIdOf, IMAGE_MIMES } from './project/attachments.js';
import { isLayerValues, isOpacity } from './art_placement.js';
import { LIMITS, parseStrictJson } from './project/archive.js';

/**
 * What the local server offers, from its health answer (read with no-store, so a server restarted
 * since, or a pack installed or removed since, is seen on the next page load).
 * @returns {Promise<{ python: boolean, losslessAssets: boolean }>} python: the page is served by the
 *   local FastAPI backend; losslessAssets: that backend has the whole lossless pack (an older server
 *   without the field has not)
 */
export async function detectLocalBackend() {
  const none = { python: false, losslessAssets: false };
  const host = window.location.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    return none;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return none;
    const data = await resp.json();
    const python = data?.status === 'ok' && data?.engine === 'python-pillow-reportlab';
    return { python, losslessAssets: python && data?.losslessAssets === true };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The server revision this app needs (see health in server/main.py): 2 answers /api/measure-text
 * with omitted counts; 3 takes PDF jobs (copy IDs, job attempt and policy, typed source failures
 * and echoed job headers, C04 v1). A server without "api" in its health answer is revision 1.
 */
export const SERVER_API = 3;

/** How long one local PDF request may take before it is given up (a transport failure). */
export const SERVER_PDF_WAIT_MS = 120000;

/** How long Export PDF waits for the server's text fit check (see measureTextViaPythonServer). */
export const TEXT_MEASURE_WAIT_MS = 30000;

/**
 * The server could not check how the card text fits: it failed, answered with results that are
 * not complete, or did not answer within TEXT_MEASURE_WAIT_MS. A PDF made by the server is not
 * made without that check (the browser's fonts wrap slightly differently from the server's).
 */
export class TextFitCheckError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'TextFitCheckError';
  }
}

/**
 * The text fit check failed because the local server is older than this app (SERVER_API): it was
 * started before the app's files were updated, and only a restart of the server mends it.
 */
export class ServerOutdatedError extends TextFitCheckError {
  constructor(message, options) {
    super(message, options);
    this.name = 'ServerOutdatedError';
  }
}

/** The codes of the server's 409 answers for sources a PDF needs (C04 v1). */
const LOSSLESS_ASSETS_UNAVAILABLE = 'lossless_assets_unavailable';
const REQUIRED_ASSET_UNAVAILABLE = 'required_asset_unavailable';
const ASSET_PLAN_CHANGED = 'asset_plan_changed';

/**
 * The pre-job (API 2) error for a refused lossless pack. No PDF path throws it any more (PDF jobs
 * get typed source results, see requestServerPdf); kept only while js/app.js still imports it.
 */
export class LosslessAssetsUnavailableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LosslessAssetsUnavailableError';
  }
}

/** The server's revision as its health answer gives it (1 if it has none), or null if it does not answer. */
async function serverApi() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return null;
    const api = (await resp.json())?.api;
    return Number.isInteger(api) ? api : 1;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

/**
 * The results of /api/measure-text, if they hold one row for each box `expected` names, card by
 * card, each with whole numbers of lines, of lost lines (no more lost than there are lines) and of
 * characters on those (omitted, none when no line is lost).
 * @throws {TextFitCheckError} for anything else: a missing, extra, repeated or unknown box, a
 *   missing or extra card, or a row that is not a count
 */
function checkedMeasureResults(data, expected) {
  const fail = (why) => {
    throw new TextFitCheckError(`Server text measure answer is not complete: ${why}`);
  };
  const results = data?.results;
  if (!Array.isArray(results)) fail('no results');
  if (results.length !== expected.length) fail(`${results.length} cards for ${expected.length}`);
  return results.map((rows, i) => {
    if (!Array.isArray(rows)) fail(`card ${i} has no boxes`);
    const want = new Set(expected[i]);
    const byKey = new Map();
    for (const row of rows) {
      const key = row?.key;
      if (typeof key !== 'string' || !want.has(key)) fail(`card ${i} has an unknown box ${JSON.stringify(key)}`);
      if (byKey.has(key)) fail(`card ${i} has box ${key} twice`);
      if (
        !isCount(row.lines) ||
        !isCount(row.lost) ||
        row.lost > row.lines ||
        !isCount(row.omitted) ||
        (row.lost === 0 && row.omitted > 0)
      ) {
        const counts = { lines: row.lines, lost: row.lost, omitted: row.omitted };
        fail(`card ${i} box ${key} has ${JSON.stringify(counts)}`);
      }
      byKey.set(key, row);
    }
    for (const key of want) if (!byKey.has(key)) fail(`card ${i} has no box ${key}`);
    return byKey;
  });
}

/**
 * How the local server prints the text boxes of each model (see measure_card_text in
 * server/renderer.py): its fonts wrap slightly differently from the browser's. Waits
 * TEXT_MEASURE_WAIT_MS at most, for the answer and for all of its body; a later answer is dropped.
 * @param {object[]} models CardRenderModels
 * @param {string[][]} expected the keys of the boxes of each model (see measureCardText)
 * @returns {Promise<Map<string, { key: string, size: number, tight: boolean, lines: number,
 *   lost: number, omitted: number }>[]>} each model's boxes by key
 * @throws {TextFitCheckError} if the server fails, does not answer in time or answers with
 *   results that are not complete (see checkedMeasureResults): a ServerOutdatedError if the
 *   server is older than SERVER_API, whatever the failure
 */
export async function measureTextViaPythonServer(models, expected) {
  try {
    return await measureText(models, expected);
  } catch (err) {
    const api = await serverApi();
    if (api !== null && api < SERVER_API) {
      throw new ServerOutdatedError(`Local server is revision ${api}, the app needs ${SERVER_API}: ${err.message}`, {
        cause: err,
      });
    }
    throw err;
  }
}

async function measureText(models, expected) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEXT_MEASURE_WAIT_MS);
  try {
    const resp = await fetch('/api/measure-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ models }),
      signal: controller.signal,
    });
    if (!resp.ok) throw new TextFitCheckError(`Server text measure error (${resp.status})`);
    return checkedMeasureResults(await resp.json(), expected);
  } catch (err) {
    if (err instanceof TextFitCheckError) throw err;
    const why = controller.signal.aborted ? `no answer in ${TEXT_MEASURE_WAIT_MS / 1000} s` : err.message;
    throw new TextFitCheckError(`Server text measure failed: ${why}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

// ---- PDF jobs (API 3, C04 v1) -----------------------------------------------------------------

const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;
const POLICIES = new Set(['requested', 'all-standard', 'mixed']);
const VARIANTS = new Set(['lossless', 'standard', 'shared']);
const REASONS = new Set(['missing', 'load', 'decode', 'invalid', 'timeout']);

/**
 * The local server could not make a job's PDF for a reason that says nothing about the card
 * images: no answer in time, a network or server error, a refused request or an answer that is
 * not what was asked for. It never counts as a failed Hi-Fi file (C04 v1): the user can retry or
 * cancel. kind: 'timeout', 'network', 'server', 'request' or 'protocol'.
 */
export class ServerJobError extends Error {
  constructor(kind, message, options) {
    super(message, options);
    this.name = 'ServerJobError';
    this.kind = kind;
  }
}

/**
 * The server's revision and model capabilities from a fresh health answer.
 * @returns {Promise<{ api: number, capabilities: object } | null>} null if it does not answer
 */
export async function serverCapabilities() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return null;
    const data = await resp.json();
    const api = Number.isInteger(data?.api) ? data.api : 1;
    const caps = data?.capabilities && typeof data.capabilities === 'object' ? data.capabilities : {};
    return { api, capabilities: caps };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a Blob as a data: URL. */
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * The issues of a typed 409 answer for this job, checked: each names a source, the copies of this
 * request it affects, its failures and whether its Lo-Fi file was usable. Anything else is not
 * a source failure (null): it can never open the job's recovery choices.
 */
function checkedIssues(detail, job, copyIds) {
  if (detail?.jobId !== job.jobId || detail?.attempt !== job.attempt || !Array.isArray(detail?.issues)) return null;
  const seen = new Set();
  const issues = [];
  for (const issue of detail.issues) {
    const { assetId, copyIds: ids, failures, standardUsable } = issue ?? {};
    if (typeof assetId !== 'string' || !assetId || seen.has(assetId)) return null;
    seen.add(assetId);
    if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) return null;
    if (!ids.every((id) => copyIds.has(id))) return null;
    if (!Array.isArray(failures) || failures.length === 0) return null;
    if (!failures.every((f) => VARIANTS.has(f?.variant) && REASONS.has(f?.reason))) return null;
    if (!(standardUsable === null || typeof standardUsable === 'boolean')) return null;
    issues.push({
      assetId,
      copyIds: [...ids],
      failures: failures.map(({ variant, reason }) => ({ variant, reason })),
      standardUsable,
    });
  }
  return issues;
}

// Checked native v2 has its own owner/transport boundary. A matching health
// response enables selection for a new click; only the authenticated reservation,
// checked receipt and terminal retirement establish an actual operation.
let pendingNativeAttempt = null;
const nativeTransports = new WeakSet();
const NATIVE_FORMATS = new Set(['a5', 'a4', 'letter', 'legal', 'a3', 'tabloid', 'a2']);
const SHA256 = /^[0-9a-f]{64}$/;
const NATIVE_TICKET = /^[A-Za-z0-9_-]{43}$/;
const NATIVE_PREFIX = '/api/export-pdf/v2';
const NATIVE_PDF_ENVELOPE = 'application/vnd.proxyforge.native-pdf-v2';
const MAX_NATIVE_REQUEST_BYTES = 256 * 1024 * 1024;
const MAX_NATIVE_SNAPSHOT_CHARS = 256;
const MAX_NATIVE_PDF_BYTES = 128 * 1024 * 1024;
const MAX_NATIVE_CONTROL_BYTES = 64 * 1024;
const NATIVE_CAPABILITY = Object.freeze({
  version: 2,
  cookieRecovery: true,
  declarationSha256: '485fabbf413caf895bc38d0355fd0ca30cf72130844ca367a4e55dc5a4bf4405',
  optionalAuthoritySha256: '7ce0b0b7d81e372568556c5d179b25e64b87adcce0d9608b5e863a578cf28820',
});
const NATIVE_PRINT_CAPABILITY = Object.freeze({
  version: 1,
  backModes: Object.freeze(['none']),
  registrationMarks: true,
  cropMarks: true,
  bleed: true,
  cutBorder: true,
});
const NATIVE_CUSTOM_BACK_CAPABILITY = Object.freeze({
  ...NATIVE_PRINT_CAPABILITY,
  backModes: Object.freeze(['none', 'custom']),
});

function dense(value) {
  if (!Array.isArray(value) || Object.keys(value).length !== value.length) return false;
  for (let index = 0; index < value.length; index++) if (!Object.hasOwn(value, index)) return false;
  return true;
}
const nonempty = (value) => typeof value === 'string' && value.length > 0;
function sameWireValue(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') return false;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return dense(actual) && dense(expected) && actual.length === expected.length &&
      expected.every((value, index) => sameWireValue(actual[index], value));
  }
  const keys = Object.keys(expected);
  return Object.keys(actual).length === keys.length &&
    keys.every((key) => Object.hasOwn(actual, key) && sameWireValue(actual[key], expected[key]));
}

function requireNative(condition, message, kind = 'request') {
  if (!condition) throw new ServerJobError(kind, message);
}

function nativeContentType(response) {
  return String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
}

function checkNativeResponse(response, condition, message, kind = 'protocol') {
  if (condition) return;
  void response.body?.cancel().catch(() => {});
  throw new ServerJobError(kind, message);
}

async function readNativeBody(response, limit, signal) {
  const declared = response.headers.get('content-length');
  checkNativeResponse(response, declared === null || (/^[0-9]+$/.test(declared) &&
    Number.isSafeInteger(Number(declared)) && Number(declared) <= limit),
  'Checked native response exceeds its body budget', 'protocol');
  requireNative(response.body, 'Checked native response body is unavailable', 'protocol');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0, complete = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      requireNative(size <= limit, 'Checked native response exceeds its body budget', 'protocol');
      chunks.push(value);
    }
    signal.throwIfAborted();
    requireNative(declared === null || size === Number(declared), 'Checked native response length differs', 'protocol');
    complete = true;
    return new Blob(chunks);
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function nativeJson(response, signal) {
  checkNativeResponse(response, nativeContentType(response) === 'application/json', 'Checked native JSON response is unavailable');
  const body = await readNativeBody(response, MAX_NATIVE_CONTROL_BYTES, signal);
  try {
    return parseStrictJson(new Uint8Array(await body.arrayBuffer()));
  } catch (cause) {
    throw new ServerJobError('protocol', 'Invalid checked native JSON response', { cause });
  }
}

/** Qualify a new click for the supported requested native print route.
 * Return null when the options or fresh first-party capability are unavailable.
 * Keep the selected transport for the click, including Retry; qualification
 * neither reserves an operation nor retires an earlier one. */
export async function createCheckedNativeTransport(options) {
  if (!checkedNativeOptions(options, true, true)) return null;
  const location = globalThis.location;
  if (location?.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(location.hostname)) return null;
  const origin = location.origin;
  let expandedPrint = false;
  let customBackSupported = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const target = new URL('/api/health', origin).href;
    const response = await fetch(target, { method: 'GET', signal: controller.signal,
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    checkNativeResponse(response, response.status === 200 && response.url === target && !response.redirected,
      'Checked native capability response is unavailable');
    const data = await nativeJson(response, controller.signal);
    if (controller.signal.aborted || globalThis.location?.origin !== origin || data?.status !== 'ok' ||
        data.engine !== 'python-pillow-reportlab' || !Number.isSafeInteger(data.api) || data.api < SERVER_API ||
        !sameWireValue(data.capabilities?.checkedNativePdf, NATIVE_CAPABILITY)) return null;
    const printCapability = data.capabilities?.checkedNativePdfPrint;
    customBackSupported = sameWireValue(printCapability, NATIVE_CUSTOM_BACK_CAPABILITY);
    expandedPrint = customBackSupported || sameWireValue(printCapability, NATIVE_PRINT_CAPABILITY);
    if (!checkedNativeOptions(options, expandedPrint, customBackSupported)) return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  const post = async (path, body, signal, ticket = null, recoveryCredential = null) => {
    requireNative(globalThis.location?.origin === origin && signal instanceof AbortSignal,
      'Checked native transport origin or owner changed');
    requireNative(!signal.aborted, 'Checked native operation ended', 'timeout');
    const target = new URL(NATIVE_PREFIX + path, origin).href;
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (ticket !== null) {
      requireNative(typeof ticket === 'string' && NATIVE_TICKET.test(ticket),
        'Invalid checked native reservation', 'protocol');
      headers['X-PF-Native-Ticket'] = ticket;
    }
    if (path === '/reserve' || path === '/recover-retire') {
      requireNative(typeof recoveryCredential === 'string' && SHA256.test(recoveryCredential),
        'Invalid checked native recovery credential', 'protocol');
      const header = path === '/reserve' ? 'X-PF-Native-Recovery-Commitment' : 'X-PF-Native-Recovery-Proof';
      headers[header] = recoveryCredential;
    }
    let response;
    try {
      response = await fetch(target, { method: 'POST', body, headers, signal, mode: 'same-origin',
        credentials: path === '/recover-retire' ? 'omit' : 'same-origin', redirect: 'error', cache: 'no-store' });
    } catch (cause) {
      const details = recoveryCredential === null ? { cause } : undefined;
      throw new ServerJobError(signal.aborted ? 'timeout' : 'network', 'Checked native transport failed', details);
    }
    checkNativeResponse(response, response.url === target && !response.redirected, 'Checked native response origin differs');
    return response;
  };
  const transport = Object.freeze({
    version: 2,
    expandedPrint,
    customBackSupported,
    async reserve(identity, commitment, signal) {
      const response = await post('/reserve', JSON.stringify(identity), signal, null, commitment);
      checkNativeResponse(response, response.status === 200, 'Checked native reservation was refused', 'request');
      return nativeJson(response, signal);
    },
    async admit(ticket, body, signal) {
      const response = await post('/admit', body, signal, ticket);
      checkNativeResponse(response, response.status === 200, 'Checked native admission was refused', 'request');
      return nativeJson(response, signal);
    },
    async render(ticket, admission, signal) {
      const response = await post('/render', JSON.stringify(admission), signal, ticket);
      checkNativeResponse(response, response.status === 200 && nativeContentType(response) === NATIVE_PDF_ENVELOPE,
        'Checked native rendering response is unavailable');
      const output = await readNativeBody(response, 4 + MAX_NATIVE_REQUEST_BYTES + MAX_NATIVE_PDF_BYTES, signal);
      requireNative(output.size > 4, 'Checked native response envelope is incomplete', 'protocol');
      const length = new DataView(await output.slice(0, 4).arrayBuffer()).getUint32(0);
      const pdfSize = output.size - 4 - length;
      requireNative(length > 0 && length <= MAX_NATIVE_REQUEST_BYTES && pdfSize > 0 && pdfSize <= MAX_NATIVE_PDF_BYTES,
        'Invalid checked native response envelope', 'protocol');
      signal.throwIfAborted();
      let receipt;
      try {
        receipt = parseStrictJson(new Uint8Array(await output.slice(4, 4 + length).arrayBuffer()));
      } catch (cause) {
        throw new ServerJobError('protocol', 'Invalid checked native rendered receipt', { cause });
      }
      signal.throwIfAborted();
      return { receipt, blob: output.slice(4 + length, output.size, 'application/pdf') };
    },
    async retire(ticket, request, signal) {
      const response = await post('/retire', JSON.stringify(request), signal, ticket);
      checkNativeResponse(response, response.status === 200 || response.status === 202,
        'Checked native retirement is unconfirmed');
      return { status: response.status, body: await nativeJson(response, signal) };
    },
    async recoverRetire(ticket, requestSha256, request, proof, signal) {
      requireNative(typeof ticket === 'string' && NATIVE_TICKET.test(ticket),
        'Invalid checked native reservation', 'protocol');
      requireNative(typeof requestSha256 === 'string' && SHA256.test(requestSha256),
        'Invalid checked native recovery identity', 'protocol');
      const body = JSON.stringify({ requestSha256, disposition: request.disposition,
        admission: request.admission, pdfSha256: request.pdfSha256 });
      const response = await post('/recover-retire', body, signal, ticket, proof);
      checkNativeResponse(response, response.status === 200 || response.status === 202,
        'Checked native retirement is unconfirmed');
      return { status: response.status, body: await nativeJson(response, signal) };
    },
  });
  nativeTransports.add(transport);
  return transport;
}

const omitRegisteredPath = ({ path, ...identity }) => identity;

// Paths are checked against the retained material locally, then omitted
// from selected identity descriptors on this side of the wire. The native
// owner must recompute its full plan and derive all installed paths itself.
function nativeFrontPlan(front, watermark) {
  const title = front.front.titlePlan;
  const { ordinary } = front;
  return {
    tileId: front.tileId, editGroupId: front.editGroupId, copyIds: front.copyIds,
    model: front.model, watermark, editionPlan: front.editionPlan, drawPlan: front.front.drawPlan,
    titlePlan: title && { ...title, recipeProvider: title.recipeProvider && omitRegisteredPath(title.recipeProvider) },
    ordinary: {
      roles: ordinary.roles,
      plan: { ...ordinary.plan, faces: ordinary.plan.faces.map(omitRegisteredPath),
        roles: ordinary.plan.roles.map((role) => ({ ...role, faces: role.faces.map(omitRegisteredPath) })) },
      sourceEntries: ordinary.sourceEntries.map((entry) => ({ ...entry, identity: omitRegisteredPath(entry.identity) })),
    },
  };
}

function checkedNativeOptions(options, expandedPrint = false, customBackSupported = false) {
  if (!options) return null;
  const { format, scale, gap, safetyMargin, registrationMarks, cropMarks, bleed, cutBorder, backMode } = options;
  if (!(NATIVE_FORMATS.has(format) && Number.isInteger(scale) && scale >= 70 && scale <= 130 &&
    Number.isFinite(gap) && gap >= 0 && gap <= 10 && Number.isInteger(gap * 2) &&
    typeof safetyMargin === 'boolean' && typeof registrationMarks === 'boolean' &&
    typeof cropMarks === 'boolean' && typeof bleed === 'boolean' && [0, 0.5, 1].includes(cutBorder) &&
    !(registrationMarks && cropMarks))) return null;
  if (!expandedPrint && (registrationMarks || cropMarks || bleed || cutBorder !== 0)) return null;
  if (backMode === 'none') {
    if (options.customBack != null) return null;
  } else if (!(customBackSupported && backMode === 'custom' && options.customBack instanceof Blob &&
      options.customBack.size > 0 && options.customBack.size <= LIMITS.sourceBytes)) return null;
  return { format, scale, gap, safetyMargin, registrationMarks, cropMarks, bleed, cutBorder, backMode };
}

/** Build the proposed path-free v2 request from the actual checked click and its
 * attempt lease. The server must independently admit the request and reconstruct
 * its native front/material plan; this projection is not a server credential. */
async function prepareNativeRequest(job, items, options, input, transport, assertCurrent) {
  assertCurrent();
  const projection = input.projection();
  const basePrintOptions = checkedNativeOptions(options, transport.expandedPrint, transport.customBackSupported);
  requireNative(basePrintOptions !== null, 'These checked native print options are unavailable');
  const assetMode = normalizeAssetMode(options.assetMode);
  const artPlan = projection?.art?.plan;
  const backAttachmentId = projection?.art?.backAttachmentId;
  const customBack = basePrintOptions.backMode === 'custom';
  requireNative(projection && Object.isFrozen(projection) && dense(projection.fronts) && Object.isFrozen(projection.fronts) &&
    dense(projection.runs) && Object.isFrozen(projection.runs) && projection.runs === input.runs &&
    projection.runs.length === items.length && artPlan && Object.isFrozen(projection.art) && Object.isFrozen(artPlan) &&
    projection.art.record && Object.isFrozen(projection.art.record) &&
    projection.art.backMode === basePrintOptions.backMode &&
    (customBack ? typeof backAttachmentId === 'string' && ATTACHMENT_ID.test(backAttachmentId) : backAttachmentId === null) &&
    dense(artPlan.tiles) && Object.isFrozen(artPlan.tiles) && dense(artPlan.copies) && Object.isFrozen(artPlan.copies),
    'Checked native job does not match its accepted copy and artwork plan');
  const printOptions = customBack ? { ...basePrintOptions, backAttachmentId } : basePrintOptions;
  const requirements = checkedJobRequirements(projection);
  requireNative(sameWireValue(requirements, job.requirements), 'Checked native job does not match its accepted copy plan');
  const fronts = new Map(projection.fronts.map((front) => [front.tileId, front]));
  const copies = new Map(projection.fronts.map((front) => [front.tileId, []]));
  requireNative(fronts.size === projection.fronts.length && fronts.size > 0, 'Invalid checked native fronts');
  let artCopyIndex = 0;
  for (const [index, run] of projection.runs.entries()) {
    const item = items[index], front = fronts.get(run.tileId);
    requireNative(front && run.index === index && run.editGroupId === front.editGroupId && dense(run.copyIds) &&
      run.copyIds.length > 0 && run.copyIds.length === item?.qty &&
      sameWireValue(run.copyIds, item.copyIds) && sameWireValue(front.model, item.model) &&
      sameWireValue(run.model, front.model), 'Checked native run does not match its accepted copies');
    for (const copyId of run.copyIds) {
      const artCopy = artPlan.copies[artCopyIndex++];
      requireNative(artCopy && Object.isFrozen(artCopy) && artCopy.copyId === copyId &&
        artCopy.tileId === run.tileId && artCopy.editGroupId === run.editGroupId && artCopy.section === run.section,
      'Checked native artwork copy owner differs');
    }
    copies.get(run.tileId).push(...run.copyIds);
  }
  requireNative(artCopyIndex === artPlan.copies.length && artPlan.tiles.length === fronts.size,
    'Checked native artwork owners are incomplete');
  const artByTile = new Map();
  for (const [index, front] of projection.fronts.entries()) {
    requireNative(sameWireValue(copies.get(front.tileId), front.copyIds),
      'Checked native front does not match its accepted copies');
    const art = artPlan.tiles[index];
    const values = art?.values;
    requireNative(art && Object.isFrozen(art) && art.tileId === front.tileId && art.editGroupId === front.editGroupId &&
      ['normal', 'overframe'].includes(art.mode) && typeof art.identity === 'boolean' && values && Object.isFrozen(values) &&
      Object.isFrozen(values.foreground) && isLayerValues(values.foreground) &&
      Object.isFrozen(values.background) && isLayerValues(values.background) && isOpacity(values.frameOpacity) &&
      [art.base, art.foreground, art.background].every((ref) => ref === null ||
        (ref && typeof ref === 'object' && !Array.isArray(ref) && Object.isFrozen(ref) &&
          typeof ref.attachmentId === 'string' && ATTACHMENT_ID.test(ref.attachmentId))),
    'Checked native artwork owner differs');
    artByTile.set(front.tileId, art);
    const expected = planCheckedOrdinaryFront(front.model, options.watermark, front.editionPlan, ordinaryFacePolicy,
      values.frameOpacity);
    requireNative(sameWireValue(expected.front, front.front) && sameWireValue(expected.ordinary, front.ordinary),
      'Checked native front or watermark differs from its accepted plan');
    const effectRoles = expected.ordinary.roles.filter((row) => row.geometry.kind === 'effect');
    const boxes = front.fit?.boxes;
    requireNative(front.fit?.engine === 'python' && front.fit.measured === true &&
      dense(boxes) && boxes.length === effectRoles.length &&
      boxes.every((box, index) => box?.key === effectRoles[index].input.role &&
        Number.isSafeInteger(box.lines) && box.lines >= 0 && box.lost === 0 && box.omitted === 0),
    'Checked native front requires a complete no-loss fit');
  }
  const material = await input.prepareMaterial();
  assertCurrent(material);
  requireNative(Object.isFrozen(material) && material.jobId === job.jobId && material.attempt === job.attempt &&
    material.policy === job.policy && material.snapshotId === job.snapshotId &&
    material.declarationSha256 === NATIVE_CAPABILITY.declarationSha256 &&
    material.fronts === projection.fronts && material.runs === projection.runs &&
    material.requirements === projection.requirements && material.art && Object.isFrozen(material.art) &&
    material.art.backMode === printOptions.backMode && material.art.backAttachmentId === backAttachmentId &&
    material.art.plan === artPlan && material.art.record === projection.art.record &&
    material.art.originalIds === projection.art.originalIds && dense(material.entries) &&
    material.entries.length === requirements.length, 'Checked native material is outside the accepted attempt');
  const selected = material.entries.map((entry, index) => {
    const { requirement, copyIds } = projection.requirements[index];
    const variant = variantFor(requirement.id, assetMode);
    const expected = requirement.files?.[0];
    const registeredPath = expected?.path ?? 'assets/' + sourcePath(requirement.id, variant);
    requireNative(entry.kind === requirement.kind && entry.id === requirement.id && entry.path === registeredPath &&
      nonempty(entry.version) && SHA256.test(entry.sha256) &&
      (!expected || (entry.version === requirement.version && entry.sha256 === expected.sha256)),
    'Invalid checked native selected material');
    return { kind: entry.kind, assetId: entry.id, variant, version: entry.version, sha256: entry.sha256, copyIds };
  });
  const selectedById = new Map(selected.map((entry) => [entry.assetId, entry]));
  const originalIds = new Set();
  const frontRecords = projection.fronts.map((front) => {
    const art = artByTile.get(front.tileId);
    const ids = [...new Set([art.base, art.foreground, art.background].filter(Boolean).map((ref) => ref.attachmentId))];
    for (const id of ids) originalIds.add(id);
    const images = front.front.imageEntries.filter((entry) => entry.role !== 'name-pattern').map(({ assetId }) => {
      const entry = selectedById.get(assetId);
      requireNative(entry && front.copyIds.every((id) => entry.copyIds.includes(id)), 'Checked native image is outside its copy plan');
      const { variant, version, sha256 } = entry;
      return { assetId, variant, version, sha256 };
    });
    return { front: nativeFrontPlan(front, options.watermark), fit: front.fit, assetMode, selected: images, art, originalIds: ids };
  });
  if (customBack) originalIds.add(backAttachmentId);
  requireNative(dense(material.art.rows) && material.art.rows.length === originalIds.size &&
    dense(material.art.originalIds) && material.art.originalIds.length === originalIds.size &&
    new Set(material.art.originalIds).size === originalIds.size && material.art.originalIds.every((id) => originalIds.has(id)),
  'Checked native original custody is incomplete');
  requireNative(material.art.rows.length <= LIMITS.imageMembers &&
    material.art.rows.every((row) => Number.isSafeInteger(row.byteLength) && row.byteLength > 0) &&
    material.art.rows.reduce((total, row) => total + row.byteLength, 0) <= LIMITS.fileBytes,
  'Checked native original byte budget exceeded');
  // Base64 alone is a lower bound on the serialized request, before JSON
  // metadata and model text. Refuse impossible bodies before copying originals.
  requireNative(material.art.rows.reduce((total, row) => total + 4 * Math.ceil(row.byteLength / 3), 0) <= MAX_NATIVE_REQUEST_BYTES,
    'Checked native encoded request exceeds the 256 MiB server budget');
  const originals = [];
  let back = null;
  for (const row of material.art.rows) {
    requireNative(originalIds.delete(row.id) && IMAGE_MIMES.includes(row.mime) &&
      Number.isSafeInteger(row.byteLength) && row.byteLength > 0 && row.byteLength <= LIMITS.sourceBytes &&
      Number.isSafeInteger(row.widthPx) && row.widthPx > 0 && Number.isSafeInteger(row.heightPx) && row.heightPx > 0 &&
      row.widthPx * row.heightPx <= LIMITS.sourcePixels, 'Invalid checked native original');
    const bytes = material.copyOriginal(row.id);
    requireNative(bytes instanceof Uint8Array && bytes.length === row.byteLength &&
      await attachmentIdOf(bytes) === row.id, 'Checked native original bytes differ');
    assertCurrent(material);
    if (customBack && row.id === backAttachmentId) {
      requireNative(options.customBack.size === row.byteLength, 'Checked native custom back bytes differ');
      const clickedBytes = new Uint8Array(await options.customBack.arrayBuffer());
      assertCurrent(material);
      requireNative(clickedBytes.byteLength === row.byteLength && await attachmentIdOf(clickedBytes) === row.id,
        'Checked native custom back bytes differ');
      assertCurrent(material);
      back = { attachmentId: row.id, mime: row.mime, byteLength: row.byteLength,
        widthPx: row.widthPx, heightPx: row.heightPx, copyIds: projection.runs.flatMap((run) => run.copyIds) };
    }
    const prefix = 'data:' + row.mime + ';base64,';
    const dataUrl = await blobToDataUrl(new Blob([bytes], { type: row.mime }));
    assertCurrent(material);
    requireNative(dataUrl.startsWith(prefix) && dataUrl.length > prefix.length, 'Checked native original encoding failed');
    originals.push({ id: row.id, mime: row.mime, byteLength: row.byteLength,
      widthPx: row.widthPx, heightPx: row.heightPx, base64: dataUrl.slice(prefix.length) });
  }
  requireNative(originalIds.size === 0 && (!customBack || back !== null),
    'Checked native original custody is incomplete');
  const runs = projection.runs.map(({ tileId, editGroupId, section, index, copyIds }) =>
    ({ tileId, editGroupId, section, index, copyIds }));
  const identity = { version: 2, jobId: job.jobId, attempt: job.attempt, policy: job.policy, snapshotId: job.snapshotId };
  const body = JSON.stringify({ ...identity, approved: [], options: printOptions, runs, requirements,
    materials: selected, fronts: frontRecords, originals });
  requireNative(body.length <= MAX_NATIVE_REQUEST_BYTES, 'Checked native encoded request exceeds the 256 MiB server budget');
  const bodyBytes = new TextEncoder().encode(body);
  requireNative(bodyBytes.byteLength <= MAX_NATIVE_REQUEST_BYTES, 'Checked native encoded request exceeds the 256 MiB server budget');
  const digest = (await attachmentIdOf(bodyBytes)).slice(7);
  assertCurrent(material);
  return { identity: { ...identity, requestSha256: digest }, body, material, projection, requirements,
    selected, printOptions, runs, fronts: projection.fronts, back };
}

function validateNativeAdmission(admission, identity) {
  requireNative(nonempty(admission?.operationId) && Number.isSafeInteger(admission.generation) &&
    admission.generation >= 0 && sameWireValue(admission, {
      ...identity, operationId: admission.operationId, generation: admission.generation,
    }), 'Checked native admission identity differs', 'protocol');
}

async function validateNativeReceipt(result, admission, request, assertCurrent) {
  const receipt = result?.receipt, blob = result?.blob;
  requireNative(sameWireValue(receipt?.admission, admission) &&
    sameWireValue(receipt?.options, request.printOptions) && sameWireValue(receipt?.runs, request.runs) &&
    sameWireValue(receipt?.materials, request.selected) && dense(receipt?.fronts) &&
    receipt.fronts.length === request.fronts.length, 'Checked native receipt does not match its admitted request', 'protocol');
  requireNative(request.back === null ? receipt.back == null : sameWireValue(receipt.back, request.back),
    'Checked native back receipt differs from its original and copies', 'protocol');
  if (request.back !== null || receipt.layout !== undefined) {
    const { cols, rows } = computeLayout(request.printOptions);
    const copies = request.runs.flatMap((run) => run.copyIds);
    const perPage = cols * rows;
    const pages = [];
    for (let offset = 0; offset < copies.length; offset += perPage) {
      const slots = copies.slice(offset, offset + perPage).map((copyId, index) => ({
        copyId, row: Math.floor(index / cols), col: index % cols,
      }));
      pages.push({ side: 'front', slots });
      if (request.back !== null) {
        pages.push({ side: 'back', slots: slots.map(({ copyId, row, col }) => ({
          copyId, row, col: cols - 1 - col,
        })) });
      }
    }
    requireNative(sameWireValue(receipt.layout, { cols, rows, pages }),
      'Checked native page and copy placement differs from its plan', 'protocol');
  }
  const drawnByTile = new Map();
  for (const [index, front] of request.fronts.entries()) {
    const actual = receipt.fronts[index];
    const expected = new Map(request.selected.filter((row) => front.copyIds.every((id) => row.copyIds.includes(id)))
      .map((row) => [row.assetId, row.variant]));
    const effectRoles = front.ordinary.roles.filter((row) => row.geometry.kind === 'effect');
    requireNative(actual?.tileId === front.tileId && actual.editGroupId === front.editGroupId &&
      sameWireValue(actual.copyIds, front.copyIds) && dense(actual.fits) && actual.fits.length === effectRoles.length &&
      actual.fits.every(({ fit }, i) => fit?.key === effectRoles[i].input.role && fit.lost === 0 &&
        fit.omitted === 0 && Number.isSafeInteger(fit.lines) && fit.lines >= 0 && fit.shown === fit.lines &&
        dense(fit.omittedRanges) && fit.omittedRanges.length === 0) &&
      dense(actual.sourceResults) && actual.sourceResults.length === expected.size,
    'Incomplete checked native front receipt', 'protocol');
    const drawn = new Map();
    for (const row of actual.sourceResults) {
      requireNative(expected.has(row?.assetId) && expected.get(row.assetId) === row.drawn &&
        dense(row.failures) && row.failures.length === 0, 'Invalid checked native source receipt', 'protocol');
      expected.delete(row.assetId);
      drawn.set(row.assetId, row.drawn);
    }
    drawnByTile.set(actual.tileId, drawn);
  }
  // Each native front is painted once. Join its verified drawn results to
  // the physical copy runs in the server receipt, including separated runs
  // of the same front. The independently verified material rows must agree
  // with that complete drawn-copy association.
  const drawnByAsset = new Map();
  for (const run of receipt.runs) {
    const drawn = drawnByTile.get(run.tileId);
    requireNative(drawn, 'Checked native drawn front is unavailable', 'protocol');
    for (const [assetId, variant] of drawn) {
      let source = drawnByAsset.get(assetId);
      if (!source) {
        source = { drawn: variant, copyIds: [] };
        drawnByAsset.set(assetId, source);
      }
      requireNative(source.drawn === variant, 'Conflicting checked native drawn variants', 'protocol');
      source.copyIds.push(...run.copyIds);
    }
  }
  requireNative(drawnByAsset.size === receipt.materials.length, 'Incomplete checked native drawn sources', 'protocol');
  const sourceResults = Object.freeze(receipt.materials.map(({ assetId, variant, copyIds }) => {
    const source = drawnByAsset.get(assetId);
    requireNative(source && source.drawn === variant && sameWireValue(source.copyIds, copyIds),
      'Checked native drawn copies differ from their material receipt', 'protocol');
    return Object.freeze({ assetId, drawn: source.drawn, copyIds: Object.freeze(source.copyIds) });
  }));
  requireNative(blob instanceof Blob && blob.type === 'application/pdf' && blob.size > 0 &&
    blob.size <= MAX_NATIVE_PDF_BYTES && receipt.pdf?.type === blob.type && receipt.pdf.byteLength === blob.size &&
    SHA256.test(receipt.pdf.sha256), 'Invalid checked native PDF receipt', 'protocol');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assertCurrent();
  requireNative(new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-' &&
    (await attachmentIdOf(bytes)).slice(7) === receipt.pdf.sha256,
  'Checked native PDF bytes differ from the receipt', 'protocol');
  assertCurrent();
  return { blob, sourceResults, pdfSha256: receipt.pdf.sha256 };
}

/** Stop waiting locally even if a transport operation neglects its signal.
 * Its eventual resolution is still consumed by the owning promise. */
function waitForNative(operation, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => {
      signal.removeEventListener('abort', aborted);
      reject(new ServerJobError('timeout', 'Checked native operation ended'));
    };
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve(operation).then((value) => {
      signal.removeEventListener('abort', aborted);
      resolve(value);
    }, (error) => {
      signal.removeEventListener('abort', aborted);
      reject(error);
    });
    if (signal.aborted) aborted();
  });
}

function validateNativeReservation(value) {
  requireNative(typeof value?.ticket === 'string' && NATIVE_TICKET.test(value.ticket) &&
    Number.isSafeInteger(value.expiresAt) && value.expiresAt >= 0 && value.expiresAt <= Date.now() + 300000 &&
    sameWireValue(value, { version: 2, ticket: value.ticket, expiresAt: value.expiresAt }),
  'Invalid checked native reservation', 'protocol');
  return Object.freeze({ ...value });
}

function validateNativeTerminal(result, pending) {
  const ack = result.body;
  const correlation = { version: 2, ticket: pending.reservation.ticket, requestSha256: pending.identity.requestSha256 };
  if (result.status === 202) {
    requireNative(sameWireValue(ack, { ...correlation, closed: false, status: 'pending' }),
      'Invalid checked native pending retirement', 'protocol');
    throw new ServerJobError('protocol', 'Checked native retirement is still pending');
  }
  requireNative(result.status === 200 && ack && sameWireValue(ack, { ...correlation,
    admission: ack.admission, closed: true, disposition: ack.disposition, publication: ack.publication,
    pdfSha256: ack.pdfSha256 }), 'Checked native retirement is unconfirmed', 'protocol');
  if (ack.admission !== null) validateNativeAdmission(ack.admission, pending.identity);
  requireNative((pending.admitDispatched || ack.admission === null) &&
    (pending.admission === null || sameWireValue(ack.admission, pending.admission)),
    'Checked native retirement admission differs', 'protocol');
  if (ack.disposition === 'delivered') {
    requireNative(pending.disposition === 'delivered' && pending.admission !== null &&
      ack.publication === 'complete' && typeof ack.pdfSha256 === 'string' &&
      SHA256.test(ack.pdfSha256) && ack.pdfSha256 === pending.pdfSha256,
    'Checked native delivery is unconfirmed', 'protocol');
  } else if (ack.disposition === 'cancelled') {
    requireNative(ack.publication === 'not-committed' && !pending.renderReceived &&
      ack.pdfSha256 === null && pending.pdfSha256 === null,
      'Checked native cancellation is unconfirmed', 'protocol');
  } else {
    requireNative(ack.disposition === 'discarded' && ack.admission !== null &&
      ['complete', 'unknown'].includes(ack.publication) &&
      ((ack.publication === 'unknown' && ack.pdfSha256 === null) ||
        (typeof ack.pdfSha256 === 'string' && SHA256.test(ack.pdfSha256))) &&
      (pending.pdfSha256 === null || ack.pdfSha256 === pending.pdfSha256),
    'Checked native discarded publication is unconfirmed', 'protocol');
  }
  return Object.freeze({ ...ack, admission: ack.admission === null ? null : Object.freeze({ ...ack.admission }) });
}

function releaseNativeRetention(pending) {
  if (pending.retention) {
    pending.retention.release();
    pending.retention = null;
  }
  if (pending.recoverySecret) {
    pending.recoverySecret.fill(0);
    pending.recoverySecret = null;
  }
  if (pendingNativeAttempt === pending) pendingNativeAttempt = null;
}

async function nativeRecoveryCommitment(secret) {
  const domain = new TextEncoder().encode('PF_NATIVE_V2_RETIRE_RECOVERY\0');
  const bytes = new Uint8Array(domain.byteLength + secret.byteLength);
  bytes.set(domain);
  bytes.set(secret, domain.byteLength);
  try {
    return (await attachmentIdOf(bytes)).slice(7);
  } finally {
    bytes.fill(0);
  }
}

async function retireNativePending(pending, disposition, recover = false) {
  // No late reservation or admission result may open work after retirement
  // begins, including the worker-free lost-reserve case.
  pending.admitClosed = true;
  if (pending.terminal) {
    releaseNativeRetention(pending);
    return pending.terminal;
  }
  if (pending.retirement) return pending.retirement;
  if (!pending.reservation) {
    requireNative(!pending.admitDispatched, 'Checked native reservation ownership is unconfirmed', 'protocol');
    releaseNativeRetention(pending);
    return null;
  }
  pending.disposition ??= disposition;
  const request = Object.freeze({ disposition: pending.disposition, admission: pending.admission,
    pdfSha256: pending.disposition === 'delivered' ? pending.pdfSha256 : null });
  const cleanup = new AbortController();
  const limit = setTimeout(() => cleanup.abort(), SERVER_PDF_WAIT_MS);
  const operation = Promise.resolve().then(() => {
    if (!recover) return pending.transport.retire(pending.reservation.ticket, request, cleanup.signal);
    const secret = pending.recoverySecret;
    requireNative(secret instanceof Uint8Array && secret.byteLength === 32,
      'Checked native retirement recovery is unavailable', 'protocol');
    const proof = Array.from(secret, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return pending.transport.recoverRetire(pending.reservation.ticket, pending.identity.requestSha256,
      request, proof, cleanup.signal);
  });
  pending.retirement = waitForNative(operation, cleanup.signal).then((reply) => {
    requireNative(!cleanup.signal.aborted, 'Checked native retirement is unconfirmed', 'protocol');
    pending.terminal = validateNativeTerminal(reply, pending);
    releaseNativeRetention(pending);
    return pending.terminal;
  }).catch((error) => {
    pending.retirementFailed = true;
    throw error;
  }).finally(() => clearTimeout(limit));
  return pending.retirement;
}

/** Await the previous exact ticket's retirement BEFORE the application calls
 * beginAttempt for a native checked Retry or a new native checked click.
 * An unconfirmed operation retains the original material and blocks reserve. */
export async function retirePendingCheckedNativePdf() {
  const pending = pendingNativeAttempt;
  if (!pending) return;
  requireNative(!pending.active, 'A checked native attempt remains active', 'protocol');
  const recover = pending.retirementFailed;
  if (recover) {
    pending.retirement = null;
    pending.retirementFailed = false;
  }
  // Only a later, explicit native attempt can recover an unresolved
  // retirement. Its original pending owner supplies the proof.
  await retireNativePending(pending, pending.disposition ?? 'cancelled', recover);
  requireNative(pendingNativeAttempt === null, 'Checked native retirement is unconfirmed', 'protocol');
}

/** The real accepted-click adapter retains material before requesting a
 * worker-free reservation. The ticket owns any subsequently admitted native
 * operation even if the admission response is lost. Only a correlated terminal
 * response establishes remote retirement; the application then owns local
 * checked PDF acceptance. */
async function requestCheckedNativePdf(job, items, options, control) {
  const input = control.checkedInput, signal = control.signal, transport = control.checkedNativeTransport;
  requireNative(JOB_ID.test(job.jobId ?? '') && Number.isSafeInteger(job.attempt) && job.attempt >= 0 &&
    job.policy === 'requested' && dense(job.approved) && job.approved.length === 0 &&
    nonempty(job.snapshotId) && Array.from(job.snapshotId).length <= MAX_NATIVE_SNAPSHOT_CHARS &&
    input && Object.isFrozen(input) && input.jobId === job.jobId && input.attempt === job.attempt &&
    input.policy === job.policy && sameWireValue(input.approved, job.approved) &&
    input.snapshotId === job.snapshotId && signal instanceof AbortSignal && input.signal === signal &&
    typeof input.assertCurrent === 'function' && typeof input.projection === 'function' &&
    typeof input.prepareMaterial === 'function' && typeof input.release === 'function',
  'Missing genuine checked native attempt owner');
  requireNative(nativeTransports.has(transport) && pendingNativeAttempt === null,
    'Checked native admission or retirement authority is unavailable');
  const controller = new AbortController();
  const pending = { transport, identity: null, retention: null, reservation: null, admission: null, recoverySecret: null,
    active: true, admitClosed: false, admitDispatched: false, renderReceived: false, pdfSha256: null, disposition: null,
    terminal: null, retirement: null, retirementFailed: false };
  pendingNativeAttempt = pending;
  let material;
  const assertCurrent = (lease = material) => {
    if (signal.aborted || controller.signal.aborted) throw new ServerJobError('timeout', 'Checked native attempt ended');
    input.assertCurrent();
    lease?.assertCurrent();
  };
  const abort = () => {
    pending.admitClosed = true;
    controller.abort();
    if (pending.reservation) void retireNativePending(pending, 'cancelled').catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, SERVER_PDF_WAIT_MS);
  try {
    assertCurrent();
    const request = await waitForNative(prepareNativeRequest(job, items, options, input, transport, assertCurrent), controller.signal);
    material = request.material;
    assertCurrent();
    pending.identity = Object.freeze(request.identity);
    requireNative(typeof material.retainForNativeTransport === 'function', 'Checked native material retention is unavailable');
    pending.retention = material.retainForNativeTransport(input);
    const retention = pending.retention;
    requireNative(retention && Object.isFrozen(retention) && retention.checkedInput === input &&
      retention.material === material && retention.projection === request.projection &&
      retention.signal === signal && typeof retention.release === 'function',
    'Checked native material retention differs');
    assertCurrent();
    requireNative(typeof globalThis.crypto?.getRandomValues === 'function', 'Checked native recovery is unavailable');
    pending.recoverySecret = new Uint8Array(32);
    globalThis.crypto.getRandomValues(pending.recoverySecret);
    const commitment = await waitForNative(nativeRecoveryCommitment(pending.recoverySecret), controller.signal);
    assertCurrent();
    const reserving = Promise.resolve(transport.reserve(pending.identity, commitment, controller.signal)).then((value) => {
      pending.reservation = validateNativeReservation(value);
      if (pending.admitClosed) void retireNativePending(pending, 'cancelled').catch(() => {});
      return pending.reservation;
    });
    const reservation = await waitForNative(reserving, controller.signal);
    assertCurrent();
    requireNative(!pending.admitClosed && pendingNativeAttempt === pending && Date.now() < reservation.expiresAt,
      'Checked native reservation ended', 'timeout');
    pending.admitDispatched = true;
    const admitting = Promise.resolve(transport.admit(reservation.ticket, request.body, controller.signal)).then((value) => {
      validateNativeAdmission(value, pending.identity);
      // A terminal response already proves the operation closed. A late
      // admission answer cannot revive it or begin another native render.
      requireNative(!pending.terminal && pendingNativeAttempt === pending,
        'Checked native admission retired', 'timeout');
      pending.admission = Object.freeze({ ...value });
      return pending.admission;
    });
    const admission = await waitForNative(admitting, controller.signal);
    assertCurrent();
    requireNative(!pending.admitClosed && Date.now() < reservation.expiresAt, 'Checked native reservation ended', 'timeout');
    const rendering = transport.render(reservation.ticket, admission, controller.signal).then((result) => {
      pending.renderReceived = true;
      return result;
    });
    const result = await waitForNative(rendering, controller.signal);
    assertCurrent();
    const { blob, sourceResults, pdfSha256 } = await waitForNative(
      validateNativeReceipt(result, admission, request, assertCurrent), controller.signal);
    pending.pdfSha256 = pdfSha256;
    assertCurrent();
    const terminal = await retireNativePending(pending, 'delivered');
    requireNative(terminal?.disposition === 'delivered', 'Checked native PDF was not delivered', 'protocol');
    assertCurrent();
    return { kind: 'pdf', blob, checked: Object.freeze({
      version: 2, jobId: job.jobId, attempt: job.attempt, policy: job.policy,
      snapshotId: job.snapshotId, requirements: request.requirements, sourceResults,
      assertCurrent, release: () => input.release(),
    }) };
  } catch (error) {
    try {
      await retireNativePending(pending, 'cancelled');
    } catch (cleanup) {
      // Retain the ticket and original material through an unconfirmed
      // cleanup. Only explicit reconciliation may allow another reserve.
      throw new ServerJobError('protocol', 'Checked native operation cleanup is unconfirmed', {
        cause: new AggregateError([error, cleanup]),
      });
    }
    throw error;
  } finally {
    pending.active = false;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

/**
 * Asks the local server for one attempt of a PDF job and returns what it answered, without
 * downloading anything: only the PDF job controller publishes (C04 v1). The images, the custom back
 * and every photo are sent from the job's own bytes, never from a page URL that may be gone.
 * @param {{ jobId: string, attempt: number, policy: 'requested' | 'all-standard' | 'mixed',
 *   approved: { assetId: string, copyIds: string[] }[] }} job
 * @param {{ model: object, qty: number, copyIds: string[], photo?: Blob }[]} items in print order
 * @param {object} options the print options, with assetMode (the requested mode, always) and
 *   customBack (a Blob) for a custom back
 * @param {{ signal?: AbortSignal, checkedInput?: object }} [control] aborting gives up the attempt
 *   (a transport failure). The accepted click supplies its retained attempt owner.
 * @returns {Promise<{ kind: 'pdf', blob: Blob } | { kind: 'issues', code: string, issues: object[] }
 *   | { kind: 'plan-changed', issues: object[] }>}
 * @throws {ServerOutdatedError} the server is older than SERVER_API: nothing was sent
 * @throws {ServerJobError} for anything that is not a source result (see ServerJobError)
 * @throws {TypeError} for an unknown mode or policy, or a malformed job: nothing was sent
 */
export async function requestServerPdf(job, items, options, control = {}) {
  if (job?.checkedOutputVersion !== undefined) {
    requireNative(job.checkedOutputVersion === 2, 'Unknown checked native PDF output version');
    return requestCheckedNativePdf(job, items, options, control);
  }
  requireNative(pendingNativeAttempt === null, 'A previous checked native operation remains unresolved', 'protocol');
  const assetMode = normalizeAssetMode(options.assetMode);
  if (!JOB_ID.test(job?.jobId ?? '') || !Number.isInteger(job.attempt) || job.attempt < 0) {
    throw new TypeError('Malformed PDF job');
  }
  if (!POLICIES.has(job.policy)) throw new TypeError(`Unknown PDF policy: ${String(job.policy)}`);
  const approved = job.policy === 'mixed' ? job.approved ?? [] : [];
  const input = control.checkedInput;
  const signal = control.signal;
  if (input !== undefined) {
    requireNative(input && Object.isFrozen(input) && nonempty(input.snapshotId) &&
      input.jobId === job.jobId && input.attempt === job.attempt && input.policy === job.policy &&
      sameWireValue(input.approved, approved) && signal instanceof AbortSignal && input.signal === signal &&
      typeof input.assertCurrent === 'function' && dense(input.runs) &&
      Object.isFrozen(items) && dense(items) && input.runs.length === items.length &&
      input.runs.every((run, index) => {
        const item = items[index];
        return run && dense(run.copyIds) && item && run.index === index &&
          Object.isFrozen(item) && Object.isFrozen(item.model) &&
          Object.isFrozen(item.copyIds) && item.qty === run.copyIds.length &&
          sameWireValue(item.copyIds, run.copyIds) && sameWireValue(item.model, run.model);
      }), 'Local PDF input does not match its accepted attempt');
  }
  const wireJob = { v: 1, jobId: job.jobId, attempt: job.attempt, policy: job.policy,
    approved: input === undefined ? approved : input.approved };
  const assertAttempt = () => {
    if (signal?.aborted) throw new ServerJobError('timeout', 'Local PDF attempt ended');
    input?.assertCurrent();
  };
  const copyIds = new Set();
  for (const item of items) {
    if (!Array.isArray(item.copyIds) || item.copyIds.length !== item.qty) throw new TypeError('Copy IDs do not match quantity');
    for (const id of item.copyIds) {
      if (copyIds.has(id)) throw new TypeError('Duplicate copy ID');
      copyIds.add(id);
    }
  }

  assertAttempt();
  const caps = await serverCapabilities();
  assertAttempt();
  if (caps === null) throw new ServerJobError('network', 'Local server did not answer its health check');
  if (caps.api < SERVER_API) {
    throw new ServerOutdatedError(`Local server is revision ${caps.api}, the app needs ${SERVER_API}`);
  }

  const payloadItems = await Promise.all(
    items.map(async ({ model, qty, copyIds: ids, photo }) => ({
      qty,
      copyIds: [...ids],
      model: photo ? { ...model, artworkUrl: await blobToDataUrl(photo), artworkFallbackUrl: '' } : { ...model },
    }))
  );
  const customBackDataUrl =
    options.backMode === 'custom' && options.customBack ? await blobToDataUrl(options.customBack) : '';

  assertAttempt();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, SERVER_PDF_WAIT_MS);
  let resp;
  let body;
  try {
    try {
      resp = await fetch('/api/export-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: payloadItems,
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
            assetMode,
          },
          job: wireJob,
        }),
        signal: controller.signal,
      });
      body = resp.ok ? await resp.blob() : await resp.text();
    } catch (err) {
      const kind = controller.signal.aborted ? 'timeout' : 'network';
      throw new ServerJobError(kind, `Local PDF request failed (${kind})`, { cause: err });
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }

  if (controller.signal.aborted) throw new ServerJobError('timeout', 'Local PDF attempt ended');
  assertAttempt();
  if (resp.ok) {
    const type = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const echoed =
      resp.headers.get('X-PF-Job') === wireJob.jobId &&
      resp.headers.get('X-PF-Attempt') === String(wireJob.attempt) &&
      resp.headers.get('X-PF-Policy') === wireJob.policy;
    if (type !== 'application/pdf' || !(body.size > 0) || !echoed) {
      throw new ServerJobError('protocol', 'Local server answer does not match the PDF job');
    }
    return { kind: 'pdf', blob: body };
  }
  if (resp.status === 409) {
    let detail = null;
    try {
      detail = JSON.parse(body)?.detail;
    } catch {
      // not JSON: not a source result
    }
    const issues = checkedIssues(detail, wireJob, copyIds);
    if (issues !== null) {
      if (detail.code === ASSET_PLAN_CHANGED && wireJob.policy === 'mixed') return { kind: 'plan-changed', issues };
      if ((detail.code === LOSSLESS_ASSETS_UNAVAILABLE || detail.code === REQUIRED_ASSET_UNAVAILABLE) && issues.length > 0) {
        return { kind: 'issues', code: detail.code, issues };
      }
    }
    throw new ServerJobError('protocol', 'Local server answered 409 without a usable source result');
  }
  if (resp.status === 400) {
    const error = new ServerJobError('request', 'Local PDF rejected the captured content');
    try {
      const detail = JSON.parse(body)?.detail;
      if (typeof detail === 'string') error.detail = detail;
    } catch {
      // A non-JSON reply still represents a refused request, never a source failure.
    }
    throw error;
  }
  throw new ServerJobError('server', `Local PDF request failed (${resp.status})`);
}
