/**
 * api.js — the ONLY file that talks to the backend.
 *
 * Every screen calls api.call('something', {...}). Nothing else in the app
 * knows that the backend happens to be Apps Script, so swapping it for a
 * different server later means rewriting this one file and nothing else.
 *
 * Responsibilities:
 *   - attach the session token
 *   - time out a request that hangs
 *   - retry only failures that are worth retrying
 *   - never report success unless the server actually confirmed the write
 */

import { CONFIG, isConfigured } from './config.js';

/** Thrown for every failure, so callers have one thing to catch. */
export class ApiError extends Error {
  constructor(message, code, meta) {
    super(message);
    this.name = 'ApiError';
    this.code = code || 'ERROR';
    this.meta = meta || {};
  }
}

const listeners = new Set();
let inFlight = 0;

/** Subscribe to sync state: syncing | synced | failed | offline. */
export function onSyncChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(state, detail) {
  listeners.forEach((fn) => {
    try { fn(state, detail); } catch (_) { /* a bad listener must not break a save */ }
  });
}

/* ---------------- token ---------------- */

export function getToken() {
  try { return localStorage.getItem(CONFIG.STORAGE.token) || ''; } catch { return ''; }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(CONFIG.STORAGE.token, token);
    else localStorage.removeItem(CONFIG.STORAGE.token);
  } catch { /* private mode: the session lasts only this tab */ }
}

export function clearToken() { setToken(''); }

/* ---------------- idempotency ---------------- */

/**
 * A key that stays the same across retries of ONE user submission.
 * The backend uses it so a retry after a dropped connection returns the
 * original batch instead of creating a second one.
 */
export function newIdempotencyKey(prefix = 'IDEM') {
  const rand = (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/-/g, '');
  return `${prefix}-${rand.slice(0, 24).toUpperCase()}`;
}

/* ---------------- the call ---------------- */

/** Errors worth retrying: the network, or the server being briefly busy. */
const RETRYABLE = new Set(['NETWORK', 'TIMEOUT', 'BUSY', 'RATE_LIMIT']);

/**
 * Calls one backend action.
 *
 * @param {string} action   e.g. 'items.list'
 * @param {object} payload  action arguments
 * @param {{retry?:boolean, timeoutMs?:number, signal?:AbortSignal}} options
 * @returns {Promise<any>}  the data field of a successful reply
 */
export async function call(action, payload = {}, options = {}) {
  if (!isConfigured()) {
    throw new ApiError(
      'The backend is not connected yet. Paste the Apps Script Web App URL into js/config.js.',
      'NOT_CONFIGURED'
    );
  }

  if (!navigator.onLine) {
    emit('offline');
    throw new ApiError('You appear to be offline. Nothing was saved.', 'OFFLINE');
  }

  const attempts = options.retry === false ? 1 : CONFIG.RETRY.attempts;
  let lastError;

  inFlight += 1;
  emit('syncing', { action });

  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const data = await once(action, payload, options);
        if (inFlight === 1) emit('synced', { action });
        return data;
      } catch (err) {
        lastError = err;

        const retryable = err instanceof ApiError && RETRYABLE.has(err.code);
        if (!retryable || attempt === attempts) break;

        // Back off, with jitter, so retries do not arrive together.
        const wait = CONFIG.RETRY.baseDelayMs * 2 ** (attempt - 1) + Math.random() * 250;
        emit('pending', { action, attempt, nextInMs: Math.round(wait) });
        await sleep(wait);
      }
    }

    emit('failed', { action, error: lastError?.message });
    throw lastError;
  } finally {
    inFlight -= 1;
  }
}

/** One attempt. */
async function once(action, payload, options) {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? CONFIG.REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);

  // The caller may also cancel, e.g. when a screen is closed.
  options.signal?.addEventListener('abort', () => controller.abort('cancelled'), { once: true });

  let response;
  try {
    response = await fetch(CONFIG.API_URL, {
      method: 'POST',
      // text/plain avoids a CORS preflight, which Apps Script cannot answer.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: getToken(), payload }),
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted && controller.signal.reason === 'cancelled') {
      throw new ApiError('Request cancelled.', 'CANCELLED');
    }
    if (controller.signal.aborted) {
      throw new ApiError('The server took too long to answer. Nothing was saved.', 'TIMEOUT');
    }
    throw new ApiError('Could not reach the server. Check your connection.', 'NETWORK');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 429 || response.status === 503) {
    throw new ApiError('The server is busy. Trying again.', 'BUSY');
  }
  if (!response.ok) {
    throw new ApiError(`Server returned ${response.status}.`, 'HTTP_' + response.status);
  }

  const text = await response.text();

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // Apps Script serves a sign-in page as HTML when the deployment is not
    // open to everyone. Say that plainly instead of "unexpected token <".
    if (text.includes('<!DOCTYPE') || text.includes('accounts.google.com')) {
      throw new ApiError(
        'The backend asked for a Google sign-in. Redeploy the Web App with access set to "Anyone".',
        'DEPLOY_ACCESS'
      );
    }
    throw new ApiError('The server sent a reply the app could not read.', 'BAD_RESPONSE');
  }

  if (!json || json.ok !== true) {
    const code = json?.code || 'ERROR';
    if (code === 'UNAUTHENTICATED') clearToken();
    throw new ApiError(json?.error || 'The server rejected the request.', code);
  }

  return json.data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- named endpoints ---------------- */

export const api = {
  call,

  ping:         () => call('ping', {}, { retry: false, timeoutMs: 15000 }),
  requestOtp:   (email) => call('auth.requestOtp', { email, userAgent: navigator.userAgent }, { retry: false }),
  verifyOtp:    (email, otp) => call('auth.verifyOtp', { email, otp }, { retry: false }),
  me:           () => call('auth.me'),
  logout:       () => call('auth.logout', {}, { retry: false }),
  bootstrap:    () => call('meta.bootstrap'),

  /* M1 — masters. `entity` is 'items', 'vendors' or 'customers'. */
  mastersList:    (entity, opts = {}) => call('masters.list', { entity, ...opts }),
  mastersGet:     (entity, id) => call('masters.get', { entity, id }),
  mastersOptions: () => call('masters.options'),

  /**
   * Saves one record. No retry: a save that times out may still have been
   * written, and sending it again could create a second record. The user is
   * told to check instead of being quietly duplicated.
   */
  mastersSave: (entity, id, values) =>
    call('masters.save', { entity, id, values }, { retry: false }),

  mastersSetStatus: (entity, id, status) =>
    call('masters.setStatus', { entity, id, status }, { retry: false }),

  /* M2 — purchase. */
  purchaseList:    (opts = {}) => call('purchase.list', opts),
  purchaseGet:     (id) => call('purchase.get', { id }),
  purchaseOptions: () => call('purchase.options'),

  /**
   * Saves one submission. No retry here: a save that times out may already
   * have reached the sheet, and sending it again could buy the same stock
   * twice. The idempotency key inside the payload is the second guard — if a
   * retry does happen, the server returns the original batch instead of
   * creating another.
   */
  purchaseSave: (payload) => call('purchase.save', payload, { retry: false, timeoutMs: 120000 }),

  purchaseCancel: (id, reason) =>
    call('purchase.cancel', { id, reason }, { retry: false }),

  /* M3 — sales. */
  salesList:    (opts = {}) => call('sales.list', opts),
  salesGet:     (id) => call('sales.get', { id }),
  salesOptions: () => call('sales.options'),

  /**
   * Saves one submission. No retry, for the same reason as a purchase: a save
   * that times out may already have reached the sheet, and sending it again
   * could take the same stock out twice. The idempotency key inside the
   * payload is the second guard.
   */
  salesSave: (payload) => call('sales.save', payload, { retry: false, timeoutMs: 120000 }),

  salesCancel: (id, reason) =>
    call('sales.cancel', { id, reason }, { retry: false }),

  /* M4 — returns. `kind` is 'PURCHASE' or 'SALES' throughout. */
  returnsList:     (opts = {}) => call('returns.list', opts),
  returnGet:       (kind, id) => call('returns.get', { kind, id }),
  returnOriginals: (kind, search = '') => call('returns.originals', { kind, search }),
  returnOriginal:  (kind, originalId) => call('returns.original', { kind, originalId }),

  /**
   * Records one return. No retry, for the same reason as a purchase or a
   * sale: a save that times out may already have moved the stock, and a
   * second attempt would move it twice. The idempotency key inside the
   * payload is the second guard.
   */
  returnSave: (payload) => call('returns.save', payload, { retry: false, timeoutMs: 120000 }),

  returnCancel: (kind, id, reason) =>
    call('returns.cancel', { kind, id, reason }, { retry: false }),

  /* M6 — payments and receipts. `kind` is 'PAYMENT' or 'RECEIPT' throughout. */
  paymentsList:       (opts = {}) => call('payments.list', opts),
  paymentGet:         (kind, id) => call('payments.get', { kind, id }),
  paymentOptions:     (kind) => call('payments.options', { kind }),
  paymentOutstanding: (kind, partyId) => call('payments.outstanding', { kind, partyId }),

  /**
   * Records money. No retry, for the same reason as a purchase or a sale: a
   * save that times out may already have reached the sheet, and a second
   * attempt would record the money twice. The idempotency key inside the
   * payload is the second guard.
   */
  paymentSave: (payload) => call('payments.save', payload, { retry: false, timeoutMs: 120000 }),

  paymentCancel: (kind, id, reason) =>
    call('payments.cancel', { kind, id, reason }, { retry: false }),

  /**
   * M7 — reports. Every one is derived on request and writes nothing, so all
   * of them are safe to retry. They read whole tabs, so they are given longer
   * than an ordinary call before being given up on.
   */
  reportOptions:        () => call('reports.options'),
  reportSummary:        (opts = {}) => call('reports.summary', opts, { timeoutMs: 90000 }),
  reportGst:            (opts = {}) => call('reports.gst', opts, { timeoutMs: 90000 }),
  reportAgeing:         (opts = {}) => call('reports.ageing', opts, { timeoutMs: 90000 }),
  reportStockValuation: (opts = {}) => call('reports.stockValuation', opts, { timeoutMs: 90000 }),
  reportItemMovement:   (opts = {}) => call('reports.itemMovement', opts, { timeoutMs: 90000 }),
  reportProfitability:  (opts = {}) => call('reports.profitability', opts, { timeoutMs: 90000 }),

  /**
   * The same report as a CSV, built by the server from the same functions the
   * screen uses, so an export can never disagree with the figures on screen.
   */
  reportExport: (opts = {}) => call('reports.export', opts, { timeoutMs: 120000 }),

  /* M5 — stock. The reads are safe to retry; they change nothing. */
  stockLive:        (opts = {}) => call('stock.live', opts),
  stockItem:        (itemId, opts = {}) => call('stock.item', { itemId, ...opts }),
  stockLedger:      (opts = {}) => call('stock.ledger', opts),
  stockAdjustments: (opts = {}) => call('stock.adjustments', opts),
  stockOptions:     () => call('stock.options'),

  /**
   * Records adjustments. No retry, for the same reason as a purchase: a save
   * that times out may already have written to the ledger, and a second
   * attempt would move the stock twice. The idempotency key guards a retry
   * that happens anyway.
   */
  stockAdjust: (payload) => call('stock.adjust', payload, { retry: false, timeoutMs: 120000 }),

  /**
   * Rebuilds the snapshot from the ledger. Safe to repeat — it overwrites a
   * derived cache and cannot change what was bought, sold or adjusted.
   */
  stockRebuild: () => call('stock.rebuild', {}, { timeoutMs: 120000 }),

  /**
   * M9 — users and access. Admin only; the server refuses every one of these
   * to any other role, whatever the browser sends.
   */
  usersOptions: () => call('users.options'),
  usersList:    (opts = {}) => call('users.list', opts),
  usersGet:     (id) => call('users.get', { id }),

  /**
   * Saves one user. No retry: a save that times out may already have granted
   * access, and sending it twice could create a second account for the same
   * person under a different id.
   */
  usersSave: (id, values) => call('users.save', { id, values }, { retry: false }),

  usersSetStatus: (id, status) => call('users.setStatus', { id, status }, { retry: false }),

  /** Grants or revokes inventory modules. `modules` is an array of codes. */
  usersSetModules: (id, modules) => call('users.setModules', { id, modules }, { retry: false }),

  /**
   * M8 — documents. All three only read; the server renders the document from
   * the transaction exactly as it was stored. Safe to retry, and safe to open
   * twice: the only thing a print adds is the audit line saying it happened.
   */
  documentOptions: () => call('documents.options'),
  documentList:    (opts = {}) => call('documents.list', opts, { timeoutMs: 90000 }),
  documentGet:     (kind, id, opts = {}) => call('documents.get', { kind, id, ...opts }, { timeoutMs: 90000 })
};

/* Report connection changes as they happen, so the indicator is honest. */
window.addEventListener('online',  () => emit('synced',  { reason: 'online' }));
window.addEventListener('offline', () => emit('offline', { reason: 'offline' }));
