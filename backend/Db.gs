/**
 * Db.gs — data access for the spreadsheet.
 *
 * Every read and write goes through here. Columns are addressed by HEADER
 * NAME, so moving a column in the sheet does not break anything.
 *
 * Reads are batched: one getValues() per tab per request, cached for the life
 * of the request, so a page never triggers dozens of round trips.
 */

var __SS = null;
var __cache = {};   // tabName -> { headers: [], rows: [{}], rowNums: [] }

function ss_() {
  if (!__SS) __SS = SpreadsheetApp.getActiveSpreadsheet();
  return __SS;
}

function sheet_(tab) {
  var s = ss_().getSheetByName(tab);
  if (!s) throw new Error('Tab "' + tab + '" is missing. Run setupDatabase() first.');
  return s;
}

/** Drops the request cache. Call after any write to that tab. */
function dbInvalidate(tab) {
  if (tab) delete __cache[tab]; else __cache = {};
}

/**
 * Reads a whole tab as an array of plain objects.
 * Each object also carries _row, the 1-based sheet row, used only for updating
 * that exact row. It is never treated as the record's identity.
 */
function dbRead(tab) {
  if (__cache[tab]) return __cache[tab].rows;

  var sheet = sheet_(tab);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();

  if (lastRow < 1 || lastCol < 1) {
    __cache[tab] = { headers: [], rows: [] };
    return [];
  }

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h || '').trim(); });

  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var raw = values[i];
    if (raw.join('') === '') continue;           // skip blank rows
    var obj = { _row: i + 1 };
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      obj[headers[c]] = raw[c];
    }
    rows.push(obj);
  }

  __cache[tab] = { headers: headers, rows: rows };
  return rows;
}

function dbHeaders(tab) {
  dbRead(tab);
  return __cache[tab].headers;
}

/** First record whose column equals value, compared case-insensitively. */
function dbFindBy(tab, column, value) {
  var want = normKey(value);
  var rows = dbRead(tab);
  for (var i = 0; i < rows.length; i++) {
    if (normKey(rows[i][column]) === want) return rows[i];
  }
  return null;
}

/** Record by its primary key, as declared in SCHEMA. */
function dbFindById(tab, id) {
  var key = (SCHEMA[tab] && SCHEMA[tab].key) || 'ID';
  return dbFindBy(tab, key, id);
}

/** All records matching a predicate. */
function dbFilter(tab, predicate) {
  return dbRead(tab).filter(predicate);
}

/**
 * Appends one record and returns it, with its generated id filled in.
 * Missing columns are written as ''. Unknown keys are ignored, so a typo in a
 * field name can never create a stray column.
 */
function dbInsert(tab, record) {
  return dbInsertMany(tab, [record])[0];
}

/**
 * Appends many records in ONE write. This is what keeps a 100-line purchase
 * inside the Apps Script execution limit.
 */
function dbInsertMany(tab, records) {
  if (!records || !records.length) return [];

  var def = SCHEMA[tab];
  if (!def) throw new Error('Unknown tab: ' + tab);

  var sheet = sheet_(tab);
  var headers = dbHeaders(tab);
  if (!headers.length) throw new Error('Tab "' + tab + '" has no header row. Run setupDatabase().');

  var stamp = nowStamp_();
  var prepared = records.map(function (rec) {
    var row = {};
    Object.keys(rec).forEach(function (k) {
      if (headers.indexOf(k) !== -1) row[k] = rec[k];
    });

    // Fill the primary key when the caller did not supply one.
    if (def.key && headers.indexOf(def.key) !== -1 && !str(row[def.key])) {
      row[def.key] = nextId(tab);
    }
    if (headers.indexOf('Created At') !== -1 && !str(row['Created At'])) {
      row['Created At'] = stamp;
    }
    return row;
  });

  var matrix = prepared.map(function (row) {
    return headers.map(function (h) {
      var v = row[h];
      return v === undefined || v === null ? '' : v;
    });
  });

  sheet.getRange(sheet.getLastRow() + 1, 1, matrix.length, headers.length).setValues(matrix);
  dbInvalidate(tab);
  return prepared;
}

/**
 * Updates the record with this id. Only the supplied fields are touched;
 * every other cell in the row is left exactly as it was.
 */
function dbUpdate(tab, id, changes, userEmail) {
  var existing = dbFindById(tab, id);
  if (!existing) throw new Error(tab + ': no record with id ' + id);

  var sheet = sheet_(tab);
  var headers = dbHeaders(tab);
  var before = {};

  Object.keys(changes).forEach(function (field) {
    var idx = headers.indexOf(field);
    if (idx === -1) return;                       // unknown field, ignore
    if (field === (SCHEMA[tab] && SCHEMA[tab].key)) return;   // ids are immutable
    before[field] = existing[field];
    sheet.getRange(existing._row, idx + 1).setValue(changes[field]);
  });

  if (headers.indexOf('Modified At') !== -1) {
    sheet.getRange(existing._row, headers.indexOf('Modified At') + 1).setValue(nowStamp_());
  }
  if (userEmail && headers.indexOf('Modified By') !== -1) {
    sheet.getRange(existing._row, headers.indexOf('Modified By') + 1).setValue(userEmail);
  }

  dbInvalidate(tab);
  return { id: id, before: before, after: changes };
}

/**
 * Financial and stock records are never removed from the sheet.
 * This marks the record Cancelled and leaves the history intact.
 */
function dbCancel(tab, id, userEmail, reason) {
  var headers = dbHeaders(tab);
  if (headers.indexOf('Status') === -1) {
    throw new Error(tab + ' has no Status column, so a record here cannot be cancelled.');
  }
  var changes = { 'Status': 'Cancelled' };
  if (headers.indexOf('Remarks') !== -1 && reason) changes['Remarks'] = reason;
  return dbUpdate(tab, id, changes, userEmail);
}

/* ---------------- settings ---------------- */

var __settings = null;

function settings() {
  if (__settings) return __settings;
  __settings = {};
  dbRead('Settings').forEach(function (r) {
    var k = str(r['Key']);
    if (k) __settings[k] = r['Value'];
  });
  return __settings;
}

function setting(key, fallback) {
  var v = settings()[key];
  return v === undefined || v === '' ? fallback : v;
}

function settingBool(key, fallback) {
  var v = str(setting(key, fallback)).toUpperCase();
  return v === 'TRUE' || v === 'YES' || v === '1';
}

/* ---------------- audit ---------------- */

/**
 * Records who did what. Audit entries are append-only and are never edited.
 * A failure to log must not fail the user's operation, so it is swallowed.
 */
function audit(userEmail, action, entity, entityId, before, after, source) {
  try {
    sheet_('Audit_Log').appendRow([
      randomId('LOG'),
      nowStamp_(),
      str(userEmail),
      str(action),
      str(entity),
      str(entityId),
      before ? JSON.stringify(before).substring(0, 40000) : '',
      after ? JSON.stringify(after).substring(0, 40000) : '',
      str(source || 'api')
    ]);
    dbInvalidate('Audit_Log');
  } catch (e) {
    Logger.log('audit failed: ' + e.message);
  }
}

/* ---------------- idempotency ---------------- */

/**
 * Guards a submission against being saved twice.
 *
 * Returns { status: 'NEW' } the first time a key is seen, and
 * { status: 'DONE', result: ... } if that exact submission already succeeded,
 * so a retry after a dropped connection returns the original batch instead of
 * creating a second one.
 */
function idempotencyBegin(key, entity) {
  if (!str(key)) return { status: 'NEW' };

  var existing = dbFindBy('Idempotency_Keys', 'Key', key);
  if (existing) {
    var st = str(existing['Status']);
    if (st === 'COMPLETED') {
      var parsed = null;
      try { parsed = JSON.parse(existing['Result']); } catch (e) { parsed = existing['Result']; }
      return { status: 'DONE', result: parsed, batchId: existing['Batch ID'] };
    }
    // An earlier attempt started but never finished. Let the caller retry it.
    return { status: 'RETRY', batchId: existing['Batch ID'] };
  }

  sheet_('Idempotency_Keys').appendRow([key, '', str(entity), 'IN_PROGRESS', '', nowStamp_(), '']);
  dbInvalidate('Idempotency_Keys');
  return { status: 'NEW' };
}

function idempotencyComplete(key, batchId, result) {
  if (!str(key)) return;
  try {
    dbUpdate('Idempotency_Keys', key, {
      'Batch ID': batchId,
      'Status': 'COMPLETED',
      'Result': JSON.stringify(result).substring(0, 40000),
      'Completed At': nowStamp_()
    });
  } catch (e) {
    Logger.log('idempotencyComplete failed: ' + e.message);
  }
}

function idempotencyFail(key, message) {
  if (!str(key)) return;
  try {
    dbUpdate('Idempotency_Keys', key, {
      'Status': 'FAILED',
      'Result': String(message).substring(0, 4000),
      'Completed At': nowStamp_()
    });
  } catch (e) { /* ignore */ }
}

/* ---------------- paging ---------------- */

/**
 * Slices a list for the UI and reports the real total, so a table can show
 * "showing 50 of 7,642" without ever sending 7,642 rows to the browser.
 */
function paginate(rows, page, pageSize) {
  var size = Math.max(1, Math.min(num(pageSize) || num(setting('PAGE_SIZE', 50)), 500));
  var p = Math.max(1, num(page) || 1);
  var start = (p - 1) * size;
  return {
    rows: rows.slice(start, start + size),
    page: p,
    pageSize: size,
    total: rows.length,
    totalPages: Math.max(1, Math.ceil(rows.length / size))
  };
}
