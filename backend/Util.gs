/**
 * Util.gs — small shared helpers: ids, dates, numbers, responses, locking.
 */

var TZ = 'Asia/Kolkata';

/* ---------------- identifiers ---------------- */

/**
 * Next sequential id for an entity, e.g. PUR-2026-27-000041.
 * The counter is held in Script Properties and bumped inside a lock, so two
 * simultaneous submissions can never be handed the same number.
 */
function nextId(entity) {
  var prefix = ID_PREFIX[entity] || entity.substring(0, 3).toUpperCase();
  var fy = currentFinancialYear();
  var propKey = 'SEQ::' + prefix + '::' + fy;
  var props = PropertiesService.getScriptProperties();

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var n = Number(props.getProperty(propKey) || 0) + 1;
    props.setProperty(propKey, String(n));
    return prefix + '-' + fy + '-' + padLeft_(n, 6);
  } finally {
    lock.releaseLock();
  }
}

/** Batch id for one multi-vendor / multi-customer submission. */
function newBatchId() {
  return nextId('Batch');
}

/** Random, non-sequential id. Used for logs where order does not matter. */
function randomId(prefix) {
  return (prefix || 'ID') + '-' + Utilities.getUuid().replace(/-/g, '').substring(0, 16).toUpperCase();
}

function padLeft_(n, width) {
  var s = String(n);
  while (s.length < width) s = '0' + s;
  return s;
}

/* ---------------- dates ---------------- */

/** 'yyyy-MM-dd HH:mm:ss' in IST. Used for every Created At / Modified At. */
function nowStamp_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

/** 'yyyy-MM-dd' in IST. */
function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

/**
 * Normalises any date the user or the sheet gives us into 'yyyy-MM-dd'.
 * Accepts a Date, 'yyyy-MM-dd', 'dd/MM/yyyy' and ISO strings.
 * Returns '' when the value cannot be read as a date, never a wrong guess.
 */
function toIsoDate(value) {
  if (value === null || value === undefined || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  }

  var s = String(value).trim();
  var m;

  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) {
    return m[1] + '-' + padLeft_(Number(m[2]), 2) + '-' + padLeft_(Number(m[3]), 2);
  }
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s))) {
    return m[3] + '-' + padLeft_(Number(m[2]), 2) + '-' + padLeft_(Number(m[1]), 2);
  }

  var d = new Date(s);
  return isNaN(d.getTime()) ? '' : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/** Financial year such as '2026-27'. April to March. */
function currentFinancialYear(dateStr) {
  var d = dateStr ? new Date(toIsoDate(dateStr)) : new Date();
  if (isNaN(d.getTime())) d = new Date();
  var y = d.getFullYear();
  var startYear = d.getMonth() + 1 >= 4 ? y : y - 1;
  return startYear + '-' + String(startYear + 1).substring(2);
}

/* ---------------- numbers ---------------- */

/** Number or 0. Never NaN. */
function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  var n = Number(String(v).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
}

/** Rounds money to 2 decimals without floating point drift. */
function money(v) {
  return Math.round((num(v) + Number.EPSILON) * 100) / 100;
}

/** Rounds a quantity to 3 decimals. */
function qty(v) {
  return Math.round((num(v) + Number.EPSILON) * 1000) / 1000;
}

/* ---------------- text ---------------- */

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

/** Lower-cased, whitespace-collapsed key used for matching names. */
function normKey(v) {
  return str(v).toLowerCase().replace(/\s+/g, ' ');
}

/* ---------------- responses ---------------- */

function ok(data) {
  return { ok: true, data: data === undefined ? null : data };
}

function fail(message, code) {
  return { ok: false, error: String(message), code: code || 'ERROR' };
}

/** Wraps any object as a JSON response for doGet / doPost. */
function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- locking ---------------- */

/**
 * Runs fn while holding the script lock, so stock writes are serialised.
 * Throws if the lock cannot be taken, rather than writing without it.
 */
function withLock(fn, waitMs) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs || 30000)) {
    throw new Error('System is busy with another submission. Please try again in a few seconds.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- validation ---------------- */

/** Throws a readable error when a required field is empty. */
function require_(value, label) {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new Error(label + ' is required.');
  }
  return value;
}

/** Throws when value is not in the allowed list. */
function requireOneOf_(value, allowed, label) {
  if (allowed.indexOf(value) === -1) {
    throw new Error(label + ' must be one of: ' + allowed.join(', '));
  }
  return value;
}

function isEmail_(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(v));
}
