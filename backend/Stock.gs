/**
 * Stock.gs — the stock engine.
 *
 * Stock_Ledger is the only place stock is recorded. Nothing anywhere else in
 * this system calculates a quantity on its own; every screen reads either the
 * ledger or the snapshot that is derived from it.
 *
 *   Closing Stock = Opening + Stock In - Stock Out + Adjustments
 *
 * Stock_Snapshot exists purely so a 7,000 row ledger does not have to be read
 * on every page load. It is a cache and can be thrown away and rebuilt at any
 * time without losing information.
 */

/* ---------------- writing movements ---------------- */

/**
 * Appends movements to the ledger in one write.
 *
 * Every movement must name where it came from, so any quantity on screen can
 * be traced back to the document that caused it.
 *
 * entries: [{
 *   itemId, itemCode, itemName, movementType, quantity, rate,
 *   txnDate, locationId, partyType, partyId, partyName, issuedTo,
 *   sourceDocType, sourceDocId, sourceLineId, batchId, remarks
 * }]
 */
function postMovements(entries, session) {
  if (!entries || !entries.length) return [];

  var stamp = nowStamp_();
  var rows = entries.map(function (m) {
    var typeDef = MOVEMENT_TYPES[m.movementType];
    if (!typeDef) {
      throw new Error('Unknown movement type: ' + m.movementType);
    }
    require_(m.itemId, 'Item');
    var q = qty(m.quantity);
    if (q <= 0) throw new Error('Quantity must be more than zero for ' + (m.itemName || m.itemId) + '.');

    return {
      'Ledger ID':      nextId('Stock_Ledger'),
      'Txn Date':       toIsoDate(m.txnDate) || today_(),
      'Entry Time':     stamp,
      'Item ID':        str(m.itemId),
      'Item Code':      str(m.itemCode),
      'Item Name':      str(m.itemName),
      'Movement Type':  typeDef.label,
      'Direction':      typeDef.direction,
      'Quantity':       q,
      'Rate':           money(m.rate),
      'Value':          money(q * num(m.rate)),
      'Location ID':    str(m.locationId) || setting('DEFAULT_LOCATION', 'MAIN'),
      'Party Type':     str(m.partyType),
      'Party ID':       str(m.partyId),
      'Party Name':     str(m.partyName),
      'Issued To':      str(m.issuedTo),
      'Source Doc Type': str(m.sourceDocType),
      'Source Doc ID':  str(m.sourceDocId),
      'Source Line ID': str(m.sourceLineId),
      'Batch ID':       str(m.batchId),
      'Remarks':        str(m.remarks),
      'Status':         'Active',
      'Reversal Of':    '',
      'Created By':     session ? session.email : 'system',
      'Created At':     stamp
    };
  });

  return dbInsertMany('Stock_Ledger', rows);
}

/**
 * Checks, before writing anything, that no item would go below zero.
 * Returns a list of shortages so the user can be told exactly which item is
 * short and by how much, rather than a vague failure.
 *
 * Skipped entirely when ALLOW_NEGATIVE_STOCK is TRUE in Settings.
 */
function checkStockAvailable(outEntries) {
  if (settingBool('ALLOW_NEGATIVE_STOCK', 'FALSE')) return [];
  if (!outEntries || !outEntries.length) return [];

  var levels = currentStockMap();
  var wanted = {};

  outEntries.forEach(function (m) {
    var id = str(m.itemId);
    wanted[id] = (wanted[id] || 0) + qty(m.quantity);
  });

  var shortages = [];
  Object.keys(wanted).forEach(function (id) {
    var have = num(levels[id]);
    if (wanted[id] > have) {
      var item = dbFindById('Item_Master', id);
      shortages.push({
        itemId: id,
        itemName: item ? str(item['Item Name']) : id,
        available: have,
        requested: wanted[id],
        short: qty(wanted[id] - have)
      });
    }
  });
  return shortages;
}

/* ---------------- deriving stock ---------------- */

/**
 * Walks the whole ledger once and returns totals per item.
 * Cancelled and reversed rows are ignored.
 */
function computeStockFromLedger() {
  var byItem = {};

  dbRead('Stock_Ledger').forEach(function (r) {
    if (normKey(r['Status']) !== 'active') return;

    var id = str(r['Item ID']);
    if (!id) return;

    if (!byItem[id]) {
      byItem[id] = {
        itemId: id,
        itemCode: str(r['Item Code']),
        itemName: str(r['Item Name']),
        opening: 0, totalIn: 0, totalOut: 0, damaged: 0,
        inValue: 0, inQty: 0,
        lastIn: '', lastOut: ''
      };
    }

    var b = byItem[id];
    var q = qty(r['Quantity']);
    var type = str(r['Movement Type']);
    var date = toIsoDate(r['Txn Date']);

    if (type === MOVEMENT_TYPES.OPENING.label) {
      b.opening += q;
    }

    if (str(r['Direction']) === 'IN') {
      b.totalIn += q;
      if (date > b.lastIn) b.lastIn = date;
      // Only real inward purchases feed the weighted average rate.
      if (type === MOVEMENT_TYPES.PURCHASE.label || type === MOVEMENT_TYPES.OPENING.label) {
        b.inQty += q;
        b.inValue += num(r['Value']);
      }
    } else {
      b.totalOut += q;
      if (date > b.lastOut) b.lastOut = date;
      if (type === MOVEMENT_TYPES.DAMAGE.label) b.damaged += q;
    }
  });

  Object.keys(byItem).forEach(function (id) {
    var b = byItem[id];
    b.current = qty(b.totalIn - b.totalOut);
    b.avgRate = b.inQty > 0 ? money(b.inValue / b.inQty) : 0;
    b.value = money(b.current * b.avgRate);
  });

  return byItem;
}

/** itemId -> current quantity. Reads the snapshot when it is fresh. */
function currentStockMap() {
  var map = {};
  var snap = dbRead('Stock_Snapshot');

  if (snap.length) {
    snap.forEach(function (r) { map[str(r['Item ID'])] = num(r['Current Stock']); });
    return map;
  }

  var computed = computeStockFromLedger();
  Object.keys(computed).forEach(function (id) { map[id] = computed[id].current; });
  return map;
}

/**
 * Rewrites Stock_Snapshot from the ledger.
 *
 * Every item in Item_Master appears, including those with no movement yet, so
 * the stock screen shows the full catalogue rather than only items that have
 * been transacted.
 */
function rebuildStockSnapshot() {
  return withLock(function () {
    var computed = computeStockFromLedger();
    var items = dbRead('Item_Master');
    var stamp = nowStamp_();

    /* Written BY HEADER NAME, not by position.
       setupDatabase() appends a column that the schema added in the middle, so
       the tab's real order and SCHEMA's order are not the same sheet to sheet.
       Writing positionally would quietly file every figure one column across
       on exactly the sheets that have been upgraded. */
    var headers = dbHeaders('Stock_Snapshot');
    if (!headers.length) headers = SCHEMA.Stock_Snapshot.columns.slice();

    var rows = items.map(function (item) {
      var id = str(item['Item ID']);
      var b = computed[id] || {
        opening: 0, totalIn: 0, totalOut: 0, current: 0,
        damaged: 0, avgRate: 0, value: 0, lastIn: '', lastOut: ''
      };

      var min = num(item['Min Stock']);
      var reorder = num(item['Reorder Level']);
      var status = 'OK';
      if (b.current <= 0) status = 'OUT_OF_STOCK';
      else if (min > 0 && b.current <= min) status = 'BELOW_MIN';
      else if (reorder > 0 && b.current <= reorder) status = 'REORDER';

      var cell = {
        'Item ID':        id,
        'Item Code':      str(item['Item Code']),
        'Item Name':      str(item['Item Name']),
        // Copied so the stock screens can be filtered by department without
        // reading the item master again on every request.
        'Item Type':      str(item['Item Type']),
        'Category':       str(item['Category']),
        'UOM':            str(item['UOM']),
        'Opening Stock':  qty(b.opening),
        'Total In':       qty(b.totalIn),
        'Total Out':      qty(b.totalOut),
        'Current Stock':  qty(b.current),
        'Reserved Stock': 0,              // filled when orders reserve stock
        'Available Stock': qty(b.current), // Available = Current - Reserved
        'Damaged Stock':  qty(b.damaged),
        'Avg Rate':       money(b.avgRate),
        'Stock Value':    money(b.value),
        'Min Stock':      num(item['Min Stock']),
        'Max Stock':      num(item['Max Stock']),
        'Reorder Level':  num(item['Reorder Level']),
        'Last In Date':   b.lastIn,
        'Last Out Date':  b.lastOut,
        'Stock Status':   status,
        'Updated At':     stamp
      };

      return headers.map(function (h) {
        return Object.prototype.hasOwnProperty.call(cell, h) ? cell[h] : '';
      });
    });

    var sheet = sheet_('Stock_Snapshot');
    var cols = headers.length;
    if (sheet.getLastRow() > 1) {
      sheet.getRange(2, 1, sheet.getLastRow() - 1, cols).clearContent();
    }
    if (rows.length) {
      sheet.getRange(2, 1, rows.length, cols).setValues(rows);
    }

    dbInvalidate('Stock_Snapshot');
    Logger.log('Snapshot rebuilt for ' + rows.length + ' items at ' + stamp);
    return { items: rows.length, updatedAt: stamp };
  });
}

/**
 * Full movement history for one item, newest first.
 * Running Balance is calculated forward from the oldest row, so the number on
 * each line is the stock as it stood right after that movement.
 */
function itemLedger(itemId, fromDate, toDate) {
  var rows = dbFilter('Stock_Ledger', function (r) {
    return str(r['Item ID']) === str(itemId) && normKey(r['Status']) === 'active';
  }).sort(function (a, b) {
    var d = String(toIsoDate(a['Txn Date'])).localeCompare(String(toIsoDate(b['Txn Date'])));
    return d !== 0 ? d : String(a['Entry Time']).localeCompare(String(b['Entry Time']));
  });

  var balance = 0;
  var out = rows.map(function (r) {
    var q = qty(r['Quantity']);
    var isIn = str(r['Direction']) === 'IN';
    balance = qty(balance + (isIn ? q : -q));
    return {
      ledgerId:    str(r['Ledger ID']),
      date:        toIsoDate(r['Txn Date']),
      type:        str(r['Movement Type']),
      party:       str(r['Party Name']) || str(r['Issued To']),
      qtyIn:       isIn ? q : 0,
      qtyOut:      isIn ? 0 : q,
      balance:     balance,
      rate:        money(r['Rate']),
      value:       money(r['Value']),
      sourceType:  str(r['Source Doc Type']),
      sourceId:    str(r['Source Doc ID']),
      remarks:     str(r['Remarks'])
    };
  });

  var from = toIsoDate(fromDate);
  var to = toIsoDate(toDate);
  if (from) out = out.filter(function (r) { return r.date >= from; });
  if (to)   out = out.filter(function (r) { return r.date <= to; });

  return out.reverse();
}
