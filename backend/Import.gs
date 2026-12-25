/**
 * Import.gs — bringing the old raw-material register into this system.
 *
 * Before this one, raw material was counted in a separate spreadsheet whose
 * "IMS" tab held one row per SKU with Total In, Total Out and Current Stock.
 * That sheet is the only record of what is on the floor today, so the stock it
 * reports has to arrive here as real opening stock: an item in Item_Master and
 * an OPENING line in Stock_Ledger, exactly as if somebody had typed the item
 * in with an opening quantity.
 *
 * Writing the quantity straight into Item_Master would NOT do that. Live stock
 * is derived from the ledger, so an item whose opening quantity never reached
 * the ledger would read as zero on every screen while claiming a figure in its
 * own row. Everything below goes through postMovements for that reason.
 *
 * The script's OAuth scope is `spreadsheets.currentonly`, deliberately: it
 * may touch its own spreadsheet and no other. Reading the old book directly
 * would mean granting this web app every spreadsheet in the Drive, which is
 * far too much to hand over for a one-off. So the old tab is copied into this
 * spreadsheet first and read from there. That also leaves the exact figures
 * that were imported sitting in the database, beside what they became.
 *
 * The run is in two halves on purpose:
 *
 *   importRawMaterialReport()       reads both sheets and reports what it
 *                                   WOULD do. Writes nothing.
 *   importRawMaterialOpeningStock() does it.
 *
 * Both are safe to run twice: an item already in Item_Master under the same
 * code or the same name is skipped, never duplicated or topped up.
 */

/** The tab in THIS spreadsheet holding the copied old register. */
function legacyRawTab_() {
  return str(setting('LEGACY_RAW_TAB', 'Legacy_Raw_Import'));
}

/** The tab holding the hand-entered opening rates, if there is one. */
function legacyRateTab_() {
  return str(setting('LEGACY_RATE_TAB', 'Opening_Rates'));
}

/** Which column is which in that tab, as the old sheet laid them out. */
var LEGACY_RAW = {
  nameCol: 0,      // SKU (Item Name)
  inCol: 1,        // Total In
  outCol: 2,       // Total Out
  currentCol: 3    // Current Stock
};

/**
 * Squeezes the runs of spaces that the old sheet is full of, and trims. Names
 * there were typed by hand over two years, so "Duplex Box Big " and
 * "TOKRA  BIG RED PLY" differ from their neighbours by whitespace alone.
 */
function importNormName_(name) {
  return str(name).replace(/\s+/g, ' ').trim();
}

/** Upper case, no punctuation: what two names are compared as. */
function importNameKey_(name) {
  return importNormName_(name).toUpperCase();
}

/**
 * An item code built from the name, because the old sheet has no codes.
 * Item Code is unique in Item_Master, so the caller must still resolve
 * collisions; importPlanRows_ does that by adding -2, -3 and so on.
 */
function importItemCode_(name) {
  var base = importNormName_(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
  return base || 'RAW-ITEM';
}

/**
 * Decides, without touching any sheet, what the import would do.
 *
 * source:   [{ name, totalIn, totalOut, current }] straight from the old tab
 * existing: { codes: {CODE: true}, names: {NAMEKEY: true} } already here
 * opts:     { includeZero: bool, openingRate: number, rates, itemType, uom }
 *           rates is { NAMEKEY: rate } and beats openingRate wherever it
 *           holds one above zero, so a rate list can cover some items and
 *           not others.
 *
 * Returns { create: [...], blank: n, duplicate: [...], already: [...],
 *           negative: [...], zero: n, totalQty: n }
 *
 * Nothing in here reads or writes a sheet, so it is tested directly.
 */
function importPlanRows_(source, existing, opts) {
  opts = opts || {};
  var includeZero = opts.includeZero !== false;
  var openingRate = num(opts.openingRate);
  var rates = opts.rates || {};
  var itemType = str(opts.itemType) || MODULES.RAW.itemType;
  var uom = str(opts.uom) || 'PCS';

  var haveCodes = (existing && existing.codes) || {};
  var haveNames = (existing && existing.names) || {};

  var out = {
    create: [], blank: 0, duplicate: [], already: [],
    negative: [], zero: 0, totalQty: 0, rated: 0, totalValue: 0
  };
  var seenNames = {};
  var usedCodes = {};
  Object.keys(haveCodes).forEach(function (c) { usedCodes[c] = true; });

  (source || []).forEach(function (row) {
    var name = importNormName_(row && row.name);
    if (!name) { out.blank++; return; }

    var key = importNameKey_(name);

    if (seenNames[key]) { out.duplicate.push(name); return; }
    seenNames[key] = true;

    if (haveNames[key]) { out.already.push(name); return; }

    /* Current Stock below zero means the old sheet is missing an entry, not
       that there is less than nothing on the floor. Opening Stock will not
       take a negative, so the item is created empty and reported, for
       somebody to settle with a stock adjustment. */
    var current = num(row.current);
    var opening = current;
    if (current < 0) {
      out.negative.push({ name: name, current: current });
      opening = 0;
    } else if (current === 0) {
      out.zero++;
      if (!includeZero) return;
    }

    var code = importItemCode_(name);
    if (usedCodes[code]) {
      var n = 2;
      while (usedCodes[code + '-' + n]) n++;
      code = code + '-' + n;
    }
    usedCodes[code] = true;

    /* A rate of zero is no rate, not a free item, so it falls back rather
       than valuing the stock at nothing. The rule lives here so it holds
       however the rates arrived. */
    var listed = num(rates[key]);
    var rate = listed > 0 ? listed : openingRate;
    if (listed > 0) out.rated++;

    out.totalQty += opening;
    out.totalValue += opening * rate;
    out.create.push({
      code: code,
      name: name,
      itemType: itemType,
      uom: uom,
      opening: opening,
      openingRate: rate,
      legacyIn: num(row.totalIn),
      legacyOut: num(row.totalOut),
      legacyCurrent: current
    });
  });

  return out;
}

/** Reads the copied tab into the shape importPlanRows_ wants. */
function legacyRawRows_() {
  var name = legacyRawTab_();
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) {
    throw new Error('There is no "' + name + '" tab in this spreadsheet. Copy ' +
                    'the old register\'s IMS tab in under that name first, or ' +
                    'point LEGACY_RAW_TAB in Settings at the tab you used.');
  }

  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < values.length; i++) {   // row 1 is the header
    var r = values[i];
    if (!importNormName_(r[LEGACY_RAW.nameCol])) continue;
    rows.push({
      name:     r[LEGACY_RAW.nameCol],
      totalIn:  r[LEGACY_RAW.inCol],
      totalOut: r[LEGACY_RAW.outCol],
      current:  r[LEGACY_RAW.currentCol]
    });
  }
  return rows;
}

/**
 * The rate list, if somebody has filled one in.
 *
 * Column A is the item name as the old sheet spells it, column B the rate
 * per unit. A blank or missing rate is not an error: that item falls back to
 * the rate in opts, which is zero unless told otherwise. So a list covering
 * the items worth valuing is enough, and the rest come in at zero and take
 * their value from the first purchase instead.
 */
function legacyRates_() {
  var sheet = SpreadsheetApp.getActive().getSheetByName(legacyRateTab_());
  if (!sheet) return {};

  var values = sheet.getDataRange().getValues();
  var rates = {};
  for (var i = 1; i < values.length; i++) {   // row 1 is the header
    var key = importNameKey_(values[i][0]);
    if (!key) continue;
    var rate = num(values[i][1]);
    if (rate > 0) rates[key] = rate;
  }
  return rates;
}

/** What is already here, so nothing is imported twice. */
function existingItemKeys_() {
  var items = dbRead('Item_Master');
  var codes = {};
  var names = {};
  items.forEach(function (it) {
    var c = str(it['Item Code']).toUpperCase();
    if (c) codes[c] = true;
    var n = importNameKey_(it['Item Name']);
    if (n) names[n] = true;
  });
  return { codes: codes, names: names };
}

/** The plan, read from the real sheets. Writes nothing. */
function importRawMaterialPlan_(opts) {
  opts = opts || {};
  if (!opts.rates) {
    opts = {
      includeZero: opts.includeZero,
      openingRate: opts.openingRate,
      itemType:    opts.itemType,
      uom:         opts.uom,
      email:       opts.email,
      rates:       legacyRates_()
    };
  }
  return importPlanRows_(legacyRawRows_(), existingItemKeys_(), opts);
}

/** One line per outcome, for the log and the dialog. */
function importPlanSummary_(plan) {
  var lines = [
    'Would create: ' + plan.create.length + ' item(s)',
    'Opening quantity in total: ' + plan.totalQty,
    'Already here, skipped: ' + plan.already.length,
    'Repeated in the old sheet: ' + plan.duplicate.length,
    'Zero stock: ' + plan.zero,
    'Rates found in the list: ' + plan.rated +
      ', opening value in total: ' + plan.totalValue,
    'Negative in the old sheet, created empty: ' + plan.negative.length
  ];
  if (plan.negative.length) {
    lines.push('  ' + plan.negative.map(function (n) {
      return n.name + ' (' + n.current + ')';
    }).join(', '));
  }
  if (plan.duplicate.length) {
    lines.push('  repeated: ' + plan.duplicate.join(', '));
  }
  return lines.join('\n');
}

/**
 * Reports what the import would do. Run this first, every time.
 */
function importRawMaterialReport(opts) {
  var plan = importRawMaterialPlan_(opts);
  var message = importPlanSummary_(plan);
  Logger.log(message);
  menuAlert_('Raw material import — report only', message);
  return plan;
}

/**
 * Creates the items and their opening stock.
 *
 * opts: { includeZero, openingRate, itemType, uom } — all optional.
 * Returns { created, movements, skipped, negative, totalQty }.
 */
function importRawMaterialOpeningStock(opts) {
  opts = opts || {};
  var plan = importRawMaterialPlan_(opts);

  if (!plan.create.length) {
    var none = 'Nothing to import: every item in the old sheet is already here.';
    Logger.log(none);
    menuAlert_('Raw material import', none);
    return { created: 0, movements: 0, skipped: plan.already.length,
             negative: plan.negative.length, totalQty: 0 };
  }

  /* Everywhere else the actor comes from the signed-in app session. A menu
     run has none, and Session.getActiveUser needs a scope this script does
     not ask for, so the audit line says plainly that it was the importer
     rather than naming a person it cannot actually identify. */
  var who = str(opts.email) || 'raw material import';
  var session = { email: who };
  var stamp = today_();

  var records = plan.create.map(function (p) {
    return {
      'Item Code':     p.code,
      'Item Name':     p.name,
      'Item Type':     p.itemType,
      'UOM':           p.uom,
      'Status':        'Active',
      'Opening Stock': p.opening,
      'Opening Rate':  p.openingRate,
      'Opening Date':  p.opening > 0 ? stamp : '',
      'Description':   'Imported from the old raw material sheet. ' +
                       'There: in ' + p.legacyIn + ', out ' + p.legacyOut +
                       ', current ' + p.legacyCurrent + '.',
      'Created By':    who
    };
  });

  var inserted = dbInsertMany('Item_Master', records);
  dbInvalidate('Item_Master');

  /* postMovements refuses a quantity of zero, which is right: a movement of
     nothing is not a movement. Items that came in empty simply have no
     opening line, and read as out of stock, which is what they are. */
  var movements = [];
  inserted.forEach(function (row, i) {
    var p = plan.create[i];
    if (p.opening <= 0) return;
    movements.push({
      itemId:        str(row['Item ID']),
      itemCode:      p.code,
      itemName:      p.name,
      movementType:  'OPENING',
      quantity:      p.opening,
      rate:          p.openingRate,
      txnDate:       stamp,
      sourceDocType: 'Item_Master',
      sourceDocId:   str(row['Item ID']),
      remarks:       'Opening stock imported from the old raw material sheet'
    });
  });

  if (movements.length) postMovements(movements, session);

  /* Once, at the end. Rebuilding after each item would read the whole ledger
     once per item, and there are hundreds. */
  rebuildStockSnapshot();

  audit(who, 'IMPORT_RAW_OPENING', 'Item_Master', '',
        null, { items: inserted.length, quantity: plan.totalQty }, 'script');

  var result = {
    created:   inserted.length,
    movements: movements.length,
    skipped:   plan.already.length,
    negative:  plan.negative.length,
    totalQty:  plan.totalQty
  };

  var message = 'Imported ' + result.created + ' raw material item(s), ' +
                result.movements + ' with opening stock, ' +
                result.totalQty + ' units in all.' +
                (result.negative ? '\n' + result.negative +
                 ' item(s) were negative in the old sheet and came in empty.' : '');
  Logger.log(message);
  menuAlert_('Raw material import', message);
  return result;
}

/** Menu wrappers, so the dialogs appear only when a person asked for them. */
function menuImportRawReport() { return fromMenu_(importRawMaterialReport); }
function menuImportRawRun()    { return fromMenu_(importRawMaterialOpeningStock); }
