/**
 * Masters.gs — M1: Item, Vendor and Customer masters.
 *
 * These three tabs are what every later module points at. A purchase line
 * names an item and a vendor; a sales line names an item and a customer. So
 * the rules here are strict on purpose: a bad item code entered once is a bad
 * code in every document that ever refers to it.
 *
 * Three things this file will not do:
 *
 *   1. Delete. Masters carry a Status column; a record that is no longer used
 *      becomes Inactive. Deleting it would orphan every document that names it.
 *
 *   2. Accept opening stock on an edit. Opening stock is posted to
 *      Stock_Ledger as an OPENING movement when the item is created. Allowing
 *      it to be edited afterwards would either post a second OPENING row
 *      (doubling the stock) or silently disagree with the ledger. Changing
 *      stock after creation is an adjustment, and belongs in M5.
 *
 *   3. Trust the browser. Every field is validated again here, because the
 *      frontend is public JavaScript that anyone can edit.
 */

/* ---------------- what a master is ---------------- */

/**
 * One definition per master. `fields` lists exactly which columns a user may
 * write; anything else in the tab (ids, Created At, Modified By) is ours.
 * A field missing from this list can never be set through the API, even if the
 * browser sends it.
 */
var MASTER_DEFS = {
  items: {
    tab: 'Item_Master',
    key: 'Item ID',
    label: 'Item',
    nameCol: 'Item Name',
    perms: ['MASTER', 'MASTER_ITEM'],
    /* Item Type decides which department owns this item, so it is required and
       it is checked against the caller's own modules on every write. */
    moduleField: 'Item Type',
    searchCols: ['Item Code', 'SKU', 'Item Name', 'Barcode', 'Item Type', 'Category', 'Brand', 'HSN Code'],
    required: ['Item Code', 'Item Name', 'UOM', 'Item Type'],
    unique: ['Item Code', 'SKU', 'Barcode'],
    createOnly: ['Opening Stock', 'Opening Rate', 'Opening Date'],
    fields: [
      'Item Code', 'SKU', 'Item Name', 'Barcode',
      'Item Type', 'Category', 'Sub Category', 'Brand', 'Description', 'UOM',
      'HSN Code', 'GST Rate', 'Purchase Rate', 'Sales Rate',
      'Min Stock', 'Max Stock', 'Reorder Level',
      'Avg Daily Consumption', 'Lead Time Days', 'Safety Factor',
      'Opening Stock', 'Opening Rate', 'Opening Date',
      'Image URL', 'Status'
    ],
    numeric: {
      'GST Rate':              { min: 0,  max: 28 },
      'Purchase Rate':         { min: 0 },
      'Sales Rate':            { min: 0 },
      'Min Stock':             { min: 0 },
      'Max Stock':             { min: 0 },
      'Reorder Level':         { min: 0 },
      'Avg Daily Consumption': { min: 0 },
      'Lead Time Days':        { min: 0, max: 3650 },
      'Safety Factor':         { min: 0, max: 10 },
      'Opening Stock':         { min: 0 },
      'Opening Rate':          { min: 0 }
    }
  },

  vendors: {
    tab: 'Vendor_Master',
    key: 'Vendor ID',
    label: 'Vendor',
    nameCol: 'Vendor Name',
    perms: ['MASTER', 'MASTER_VENDOR'],
    searchCols: ['Vendor Name', 'Contact Person', 'Mobile', 'Email', 'City', 'GSTIN'],
    required: ['Vendor Name'],
    unique: ['Vendor Name', 'GSTIN'],
    createOnly: [],
    fields: [
      'Vendor Name', 'Contact Person', 'Mobile', 'Email',
      'Address', 'City', 'State', 'State Code', 'Pincode', 'GSTIN',
      'Opening Balance', 'Payment Terms', 'Status'
    ],
    numeric: {
      'Opening Balance': {}
    }
  },

  customers: {
    tab: 'Customer_Master',
    key: 'Customer ID',
    label: 'Customer',
    nameCol: 'Customer Name',
    perms: ['MASTER', 'MASTER_CUSTOMER'],
    searchCols: ['Customer Name', 'Contact Person', 'Mobile', 'Email', 'City', 'GSTIN'],
    required: ['Customer Name'],
    unique: ['Customer Name', 'GSTIN'],
    createOnly: [],
    fields: [
      'Customer Name', 'Contact Person', 'Mobile', 'Email',
      'Billing Address', 'Shipping Address', 'City', 'State', 'State Code',
      'Pincode', 'GSTIN', 'Opening Balance', 'Credit Limit', 'Payment Terms', 'Status'
    ],
    numeric: {
      'Opening Balance': {},
      'Credit Limit':    { min: 0 }
    }
  }
};

function masterDef_(entity) {
  var def = MASTER_DEFS[str(entity).toLowerCase()];
  if (!def) throw new Error('Unknown master: ' + entity);
  return def;
}

/* ---------------- pick lists ---------------- */

/** Units we actually use. Free text would give us PCS, Pcs, pcs and piece. */
var UOM_LIST = [
  'PCS', 'NOS', 'SET', 'PAIR', 'DOZEN', 'BOX', 'PKT', 'BUNDLE',
  'KG', 'GM', 'QTL', 'TON', 'LTR', 'ML',
  'MTR', 'RFT', 'SQFT', 'SQM', 'CFT', 'CBM', 'SHEET', 'ROLL'
];

/** The GST slabs. 18% covers most furniture. */
var GST_RATES = [0, 0.25, 1.5, 3, 5, 12, 18, 28];

var PAYMENT_TERMS = ['Advance', 'Cash', 'COD', 'Net 7', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'Net 90'];

var MASTER_STATUSES = ['Active', 'Inactive'];

/**
 * State to GST state code. The code decides CGST+SGST versus IGST on every
 * invoice, so it is picked from this list rather than typed.
 */
var STATE_CODES = {
  '01': 'Jammu and Kashmir',       '02': 'Himachal Pradesh',
  '03': 'Punjab',                  '04': 'Chandigarh',
  '05': 'Uttarakhand',             '06': 'Haryana',
  '07': 'Delhi',                   '08': 'Rajasthan',
  '09': 'Uttar Pradesh',           '10': 'Bihar',
  '11': 'Sikkim',                  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',                '14': 'Manipur',
  '15': 'Mizoram',                 '16': 'Tripura',
  '17': 'Meghalaya',               '18': 'Assam',
  '19': 'West Bengal',             '20': 'Jharkhand',
  '21': 'Odisha',                  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',          '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',             '29': 'Karnataka',
  '30': 'Goa',                     '31': 'Lakshadweep',
  '32': 'Kerala',                  '33': 'Tamil Nadu',
  '34': 'Puducherry',              '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',               '37': 'Andhra Pradesh',
  '38': 'Ladakh',                  '97': 'Other Territory'
};

/**
 * A GST state code as two characters.
 *
 * Needed because a sheet cell holding 07 reads back as the number 7, and
 * comparing 7 against the '07' at the front of a GSTIN would call a Delhi
 * vendor inter-state and charge IGST instead of CGST+SGST.
 */
function stateCode2_(value) {
  var s = str(value).replace(/\D/g, '');
  if (!s) return '';
  return s.length === 1 ? '0' + s : s.substring(0, 2);
}

/**
 * Writes a state code so the sheet keeps it as text.
 *
 * setValues() parses what it is handed the way a person typing would, so '07'
 * becomes 7. A leading apostrophe tells Sheets to keep the text; it is not
 * part of the value and does not show in the cell.
 */
function stateCodeForSheet_(value) {
  var c = stateCode2_(value);
  return c.charAt(0) === '0' ? "'" + c : c;
}

/**
 * Fields that are identifiers, not quantities. Sheets must keep them exactly
 * as entered.
 */
var SHEET_TEXT_FIELDS = {
  'Item Code': 1, 'SKU': 1, 'Barcode': 1, 'HSN Code': 1,
  'Mobile': 1, 'Pincode': 1, 'GSTIN': 1, 'State Code': 1
};

/**
 * Prepares one value for the sheet.
 *
 * An all-digit identifier is the problem case: setValues() turns '09' into 9
 * and a 13-digit barcode into 1.95304190635800E+12, so the code that was
 * scanned is no longer the code stored. A leading apostrophe keeps the text;
 * it is not part of the value and does not show in the cell.
 */
function cellForSheet_(field, value) {
  if (field === 'State Code') return stateCodeForSheet_(value);
  if (!SHEET_TEXT_FIELDS[field]) return value;

  var s = str(value);
  if (s !== '' && !isNaN(Number(s))) return "'" + s;
  return value;
}

/* ---------------- validation ---------------- */

var GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[0-9A-Z]{1}Z[0-9A-Z]{1}$/;

/**
 * Cleans and checks one record. Returns the values to write.
 *
 * Throws on the first real problem, with a sentence naming the field, because
 * "Validation failed" tells the user nothing about what to fix.
 */
function masterClean_(def, input, isCreate, existing) {
  var out = {};

  def.fields.forEach(function (field) {
    // On an edit, a field the browser did not send keeps its current value.
    if (!isCreate && !Object.prototype.hasOwnProperty.call(input, field)) return;

    // Opening stock and its rate are set once, at creation. See the file header.
    if (!isCreate && def.createOnly.indexOf(field) !== -1) return;

    out[field] = input[field];
  });

  /* ---- text tidying ---- */

  Object.keys(out).forEach(function (f) {
    if (typeof out[f] === 'string') out[f] = out[f].trim();
  });

  if (str(out['Item Code'])) out['Item Code'] = str(out['Item Code']).toUpperCase();
  if (str(out['SKU']))       out['SKU']       = str(out['SKU']).toUpperCase();
  if (str(out['HSN Code']))  out['HSN Code']  = str(out['HSN Code']).replace(/\D/g, '');
  if (str(out['GSTIN']))     out['GSTIN']     = str(out['GSTIN']).toUpperCase().replace(/\s/g, '');
  if (str(out['Email']))     out['Email']     = str(out['Email']).toLowerCase();

  /* ---- required ---- */

  def.required.forEach(function (field) {
    var value = Object.prototype.hasOwnProperty.call(out, field)
      ? out[field]
      : (existing ? existing[field] : '');
    require_(value, field);
  });

  /* ---- status ---- */

  if (Object.prototype.hasOwnProperty.call(out, 'Status')) {
    var st = str(out['Status']) || 'Active';
    // Title case, so 'active' and 'ACTIVE' both land on 'Active'.
    st = st.charAt(0).toUpperCase() + st.substring(1).toLowerCase();
    requireOneOf_(st, MASTER_STATUSES, 'Status');
    out['Status'] = st;
  } else if (isCreate) {
    out['Status'] = 'Active';
  }

  /* ---- numbers ---- */

  Object.keys(def.numeric || {}).forEach(function (field) {
    if (!Object.prototype.hasOwnProperty.call(out, field)) return;

    var raw = out[field];
    if (raw === '' || raw === null || raw === undefined) { out[field] = ''; return; }

    var n = Number(String(raw).replace(/,/g, ''));
    if (isNaN(n)) throw new Error(field + ' must be a number.');

    var rule = def.numeric[field];
    if (rule.min !== undefined && n < rule.min) {
      throw new Error(field + ' cannot be less than ' + rule.min + '.');
    }
    if (rule.max !== undefined && n > rule.max) {
      throw new Error(field + ' cannot be more than ' + rule.max + '.');
    }
    out[field] = money(n);
  });

  /* ---- item specifics ---- */

  /* Item Type is matched case-insensitively and written back in the spelling
     the system uses, so 'raw material' typed in the sheet does not become a
     third kind of item that belongs to nobody. */
  if (Object.prototype.hasOwnProperty.call(out, 'Item Type') && str(out['Item Type'])) {
    var wantType = normKey(out['Item Type']);
    var matched = '';
    moduleItemTypes_().forEach(function (t) {
      if (normKey(t) === wantType) matched = t;
    });
    if (!matched) {
      throw new Error('Item Type must be one of: ' + moduleItemTypes_().join(', ') + '.');
    }
    out['Item Type'] = matched;
  }

  if (Object.prototype.hasOwnProperty.call(out, 'UOM') && str(out['UOM'])) {
    var uom = str(out['UOM']).toUpperCase();
    requireOneOf_(uom, UOM_LIST, 'UOM');
    out['UOM'] = uom;
  }

  if (str(out['HSN Code']) && str(out['HSN Code']).length < 4) {
    throw new Error('HSN Code is 4, 6 or 8 digits.');
  }

  var minS = num(out['Min Stock']);
  var maxS = num(out['Max Stock']);
  if (minS && maxS && maxS < minS) {
    throw new Error('Max Stock cannot be below Min Stock.');
  }

  if (Object.prototype.hasOwnProperty.call(out, 'Opening Date')) {
    var od = toIsoDate(out['Opening Date']);
    if (str(out['Opening Date']) && !od) throw new Error('Opening Date is not a date we can read.');
    out['Opening Date'] = od;
  }
  // An opening quantity without a date is dated today, so the ledger row is
  // never undated.
  if (isCreate && qty(out['Opening Stock']) > 0 && !str(out['Opening Date'])) {
    out['Opening Date'] = today_();
  }

  /* ---- contact specifics ---- */

  if (str(out['Mobile'])) {
    var digits = str(out['Mobile']).replace(/\D/g, '');
    if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.substring(2);
    if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.substring(1);
    if (digits.length !== 10) throw new Error('Mobile must be a 10 digit Indian number.');
    out['Mobile'] = digits;
  }

  if (str(out['Email']) && !isEmail_(out['Email'])) {
    throw new Error('Email is not a valid address.');
  }

  if (str(out['Pincode'])) {
    var pin = str(out['Pincode']).replace(/\D/g, '');
    if (pin.length !== 6) throw new Error('Pincode must be 6 digits.');
    out['Pincode'] = pin;
  }

  /* ---- state and GSTIN, which have to agree ---- */

  if (Object.prototype.hasOwnProperty.call(out, 'State Code')) {
    out['State Code'] = stateCode2_(out['State Code']);
  }

  var gstin = str(out['GSTIN']);
  if (gstin) {
    if (!GSTIN_RE.test(gstin)) {
      throw new Error('GSTIN must be 15 characters, like 07ABCDE1234F1Z5.');
    }

    var fromGstin = gstin.substring(0, 2);
    var given = stateCode2_(
      Object.prototype.hasOwnProperty.call(out, 'State Code') ? out['State Code']
        : (existing ? existing['State Code'] : '')
    );

    if (given && given !== fromGstin) {
      throw new Error(
        'GSTIN starts with ' + fromGstin + ' (' + (STATE_CODES[fromGstin] || 'unknown state') +
        ') but the state code says ' + given + '. One of them is wrong.'
      );
    }

    // No state code given: the GSTIN already carries it, so take it from there.
    out['State Code'] = fromGstin;
    if (!str(out['State']) && !(existing && str(existing['State'])) && STATE_CODES[fromGstin]) {
      out['State'] = STATE_CODES[fromGstin];
    }
  }

  // A state picked without its code, or the other way round: fill the gap.
  if (str(out['State']) && !str(out['State Code'])) {
    Object.keys(STATE_CODES).forEach(function (code) {
      if (normKey(STATE_CODES[code]) === normKey(out['State'])) out['State Code'] = code;
    });
  }
  if (str(out['State Code']) && !str(out['State']) && STATE_CODES[out['State Code']]) {
    out['State'] = STATE_CODES[out['State Code']];
  }

  return out;
}

/**
 * Refuses a value that another record already holds.
 *
 * Compared case-insensitively, because 'OAK-001' and 'oak-001' being two
 * different items is a trap, not a feature.
 */
function masterCheckUnique_(def, values, ownId) {
  var rows = dbRead(def.tab);

  def.unique.forEach(function (field) {
    if (!Object.prototype.hasOwnProperty.call(values, field)) return;
    var wanted = normKey(values[field]);
    if (!wanted) return;                       // blank is allowed to repeat

    for (var i = 0; i < rows.length; i++) {
      if (str(rows[i][def.key]) === str(ownId)) continue;
      if (normKey(rows[i][field]) === wanted) {
        throw new Error(
          def.label + ' ' + field + ' "' + str(values[field]) + '" is already used by ' +
          str(rows[i][def.nameCol]) + ' (' + str(rows[i][def.key]) + ').'
        );
      }
    }
  });
}

/* ---------------- actions ---------------- */

/**
 * A page of records, newest first, with the search and status filters applied.
 * Paged on the server: a 7,000 item catalogue never arrives in the browser.
 */
function mastersList(payload, session) {
  var def = masterDef_(payload.entity);
  var p = payload || {};
  var search = normKey(payload.search);
  var status = normKey(payload.status);

  // Items belong to a department; vendors and customers do not.
  var allowed = def.moduleField ? allowedItemIds_(session) : null;
  var wantType = normKey(p.itemType);

  var rows = dbRead(def.tab).filter(function (r) {
    if (allowed && !allowed[str(r[def.key])]) return false;
    if (wantType && wantType !== 'all' && normKey(r[def.moduleField]) !== wantType) return false;
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;
    if (!search) return true;
    for (var i = 0; i < def.searchCols.length; i++) {
      if (normKey(r[def.searchCols[i]]).indexOf(search) !== -1) return true;
    }
    return normKey(r[def.key]).indexOf(search) !== -1;
  });

  // Newest first. Created At is written by us, so it sorts reliably.
  rows.sort(function (a, b) {
    return String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);

  // Items also carry their live stock, read from the one source that knows it.
  var stock = def.tab === 'Item_Master' ? currentStockMap() : null;

  page.rows = page.rows.map(function (r) {
    return masterPublic_(def, r, stock);
  });

  /* Counts describe what this user can see, not what the tab holds. A total
     that includes the other department's items would be a figure they cannot
     account for, and subtracting it would be guesswork. */
  var visible = dbRead(def.tab).filter(function (r) {
    return !allowed || !!allowed[str(r[def.key])];
  });

  page.counts = {
    all:      visible.length,
    active:   visible.filter(function (r) { return normKey(r['Status']) === 'active'; }).length,
    inactive: visible.filter(function (r) { return normKey(r['Status']) === 'inactive'; }).length
  };

  if (def.moduleField) {
    var byType = {};
    moduleItemTypes_().forEach(function (t) {
      byType[t] = visible.filter(function (r) { return normKey(r[def.moduleField]) === normKey(t); }).length;
    });
    page.byItemType = byType;
    page.itemTypes = sessionItemTypes_(session);
    page.scoped = !!allowed;
    page.moduleLabels = sessionModuleLabels_(session);
    /* Items created before this column existed. Only an Admin sees them, and
       only an Admin can put them right, so only an Admin is told. */
    page.unclassified = allowed ? 0 : visible.filter(function (r) {
      return !str(r[def.moduleField]);
    }).length;
  }

  page.entity = str(payload.entity).toLowerCase();
  return page;
}

/** One record, with every editable field, for the edit form. */
function mastersGet(payload, session) {
  var def = masterDef_(payload.entity);
  var row = dbFindById(def.tab, payload.id);
  if (!row) throw new Error(def.label + ' ' + str(payload.id) + ' was not found.');

  if (def.moduleField) requireItemModule_(session, row);

  var stock = def.tab === 'Item_Master' ? currentStockMap() : null;
  return masterPublic_(def, row, stock);
}

/** Strips _row and normalises what the browser is allowed to see. */
function masterPublic_(def, row, stockMap) {
  var out = {
    id:     str(row[def.key]),
    name:   str(row[def.nameCol]),
    status: str(row['Status']) || 'Active'
  };

  def.fields.forEach(function (f) { out[f] = row[f]; });

  // Dates and codes are normalised here so the browser never has to guess.
  if (Object.prototype.hasOwnProperty.call(out, 'Opening Date')) {
    out['Opening Date'] = toIsoDate(out['Opening Date']);
  }
  if (Object.prototype.hasOwnProperty.call(out, 'State Code')) {
    out['State Code'] = stateCode2_(out['State Code']);
  }

  out.createdAt  = str(row['Created At']);
  out.createdBy  = str(row['Created By']);
  out.modifiedAt = str(row['Modified At']);
  out.modifiedBy = str(row['Modified By']);

  if (stockMap) {
    out.currentStock = qty(stockMap[out.id] || 0);
  }
  return out;
}

/**
 * Creates or updates one record, and returns it as it now stands in the sheet.
 *
 * The record is read back after writing, so what the screen shows is what was
 * actually saved rather than what was sent.
 */
function mastersSave(payload, session) {
  var def = masterDef_(payload.entity);
  requireAnyPermission_(session, def.perms);

  var id = str(payload.id);
  var isCreate = !id;
  var existing = null;

  if (!isCreate) {
    existing = dbFindById(def.tab, id);
    if (!existing) throw new Error(def.label + ' ' + id + ' was not found.');
    // You may not edit an item that is not yours, whatever you are changing.
    if (def.moduleField) requireItemModule_(session, existing);
  }

  var values = masterClean_(def, payload.values || {}, isCreate, existing);
  masterCheckUnique_(def, values, id);

  /* An item may only be created as, or moved to, a type this user holds.
     Otherwise a Store clerk could file raw material as finished goods and
     hand it to the other department, or take a product out of their sight. */
  if (def.moduleField && Object.prototype.hasOwnProperty.call(values, def.moduleField)) {
    requireItemModule_(session, { 'Item Name': str(values['Item Name'] || (existing ? existing['Item Name'] : '') || 'This item'),
                                  'Item Type': values[def.moduleField] });
  }

  // One lock around the whole save, so two people adding the same item code at
  // the same moment cannot both pass the duplicate check.
  return withLock(function () {
    dbInvalidate(def.tab);
    masterCheckUnique_(def, values, id);          // re-checked inside the lock

    var savedId;

    if (isCreate) {
      var record = {};
      Object.keys(values).forEach(function (f) {
        record[f] = cellForSheet_(f, values[f]);
      });
      record['Created By'] = session.email;

      var inserted = dbInsert(def.tab, record);
      savedId = str(inserted[def.key]);

      // Opening stock becomes a ledger movement. Without this the item would
      // claim an opening quantity that the ledger has never heard of.
      var opening = qty(values['Opening Stock']);
      if (opening > 0) {
        postMovements([{
          itemId:        savedId,
          itemCode:      str(values['Item Code']),
          itemName:      str(values['Item Name']),
          movementType:  'OPENING',
          quantity:      opening,
          rate:          money(values['Opening Rate']),
          txnDate:       values['Opening Date'] || today_(),
          sourceDocType: 'Item_Master',
          sourceDocId:   savedId,
          remarks:       'Opening stock entered with the item'
        }], session);
        rebuildStockSnapshot();
      }

      audit(session.email, 'MASTER_CREATE', def.tab, savedId, null, values, 'api');

    } else {
      savedId = id;
      var changes = {};
      var before = {};

      Object.keys(values).forEach(function (f) {
        var now = values[f];
        var was = existing[f];
        // Compare as text, so 18 and '18' are not treated as a change.
        if (String(was === undefined || was === null ? '' : was).trim() === String(now).trim()) return;
        before[f] = was;
        changes[f] = cellForSheet_(f, now);
      });

      if (!Object.keys(changes).length) {
        return { saved: false, unchanged: true, record: masterPublic_(def, existing, null) };
      }

      dbUpdate(def.tab, id, changes, session.email);
      audit(session.email, 'MASTER_UPDATE', def.tab, id, before, changes, 'api');
    }

    dbInvalidate(def.tab);
    var fresh = dbFindById(def.tab, savedId);
    if (!fresh) throw new Error('The record was written but could not be read back. Check the sheet.');

    var stock = def.tab === 'Item_Master' ? currentStockMap() : null;
    return {
      saved: true,
      created: isCreate,
      record: masterPublic_(def, fresh, stock)
    };
  });
}

/**
 * Activates or deactivates a record. This is what we have instead of delete.
 *
 * An inactive item stays in every document that already names it; it simply
 * stops being offered for new ones.
 */
function mastersSetStatus(payload, session) {
  var def = masterDef_(payload.entity);
  requireAnyPermission_(session, def.perms);

  var id = str(payload.id);
  var row = dbFindById(def.tab, id);
  if (!row) throw new Error(def.label + ' ' + id + ' was not found.');

  if (def.moduleField) requireItemModule_(session, row);

  var want = str(payload.status);
  want = want.charAt(0).toUpperCase() + want.substring(1).toLowerCase();
  requireOneOf_(want, MASTER_STATUSES, 'Status');

  if (str(row['Status']) === want) {
    return { changed: false, status: want };
  }

  dbUpdate(def.tab, id, { 'Status': want }, session.email);
  audit(session.email, 'MASTER_STATUS', def.tab, id,
        { 'Status': row['Status'] }, { 'Status': want }, 'api');

  return { changed: true, status: want, id: id, name: str(row[def.nameCol]) };
}

/**
 * The pick lists a master form needs, in one call.
 *
 * Categories and brands are collected from what has already been entered, so
 * the form can suggest them without anyone maintaining a separate list.
 */
function mastersOptions(payload, session) {
  var states = Object.keys(STATE_CODES).sort().map(function (code) {
    return { code: code, name: STATE_CODES[code] };
  });

  // Suggestions are drawn only from the items this user is allowed to see, so
  // a category list cannot hint at what the other department stocks.
  var allowedItems = allowedItemIds_(session);

  var distinct = function (tab, column) {
    var seen = {};
    dbRead(tab).forEach(function (r) {
      if (tab === 'Item_Master' && allowedItems && !allowedItems[str(r['Item ID'])]) return;
      var v = str(r[column]);
      if (v) seen[v] = true;
    });
    return Object.keys(seen).sort();
  };

  return {
    uoms:         UOM_LIST,
    /* Only the types this user may file an item under. A single-module user
       gets one, so the form has nothing to get wrong. */
    itemTypes:    sessionItemTypes_(session),
    modules:      sessionModules_(session).map(function (c) {
      return { code: c, label: MODULES[c].label, itemType: MODULES[c].itemType };
    }),
    gstRates:     GST_RATES,
    paymentTerms: PAYMENT_TERMS,
    statuses:     MASTER_STATUSES,
    states:       states,
    categories:    distinct('Item_Master', 'Category'),
    subCategories: distinct('Item_Master', 'Sub Category'),
    brands:        distinct('Item_Master', 'Brand'),
    cities:        distinct('Vendor_Master', 'City').concat(distinct('Customer_Master', 'City'))
                     .filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(),
    company: {
      stateCode: stateCode2_(setting('COMPANY_STATE_CODE', '')),
      state:     setting('COMPANY_STATE', '')
    }
  };
}
