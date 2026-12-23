/**
 * StockApi.gs — M5: the stock screens and stock adjustments.
 *
 * Stock.gs is the engine: it posts movements and derives quantities from the
 * ledger. This file is what the browser talks to.
 *
 * Two things worth stating plainly, because they decide how the rest reads:
 *
 *   1. Stock_Ledger is the truth. Stock_Snapshot is a cache derived from it
 *      and can be thrown away and rebuilt at any time. Nothing here ever
 *      edits the snapshot directly to "fix" a number — it rebuilds it from
 *      the ledger, so the number on screen always has movements behind it.
 *
 *   2. An adjustment is a movement, not an edit. Correcting a count writes a
 *      new row saying what changed and why; it never rewrites history. That
 *      is what makes a stock figure defensible months later.
 */

/** What an adjustment can be, and which ledger movement each one becomes. */
var ADJUSTMENT_TYPES = {
  'Opening':        { movement: 'OPENING',        direction: 'IN',
                      help: 'Stock already on the floor when the system started.' },
  'Adjustment In':  { movement: 'ADJUSTMENT_IN',  direction: 'IN',
                      help: 'Count found more than the system shows.' },
  'Adjustment Out': { movement: 'ADJUSTMENT_OUT', direction: 'OUT',
                      help: 'Count found less than the system shows.' },
  'Damage':         { movement: 'DAMAGE',         direction: 'OUT',
                      help: 'Written off as damaged or unsellable.' }
};

/** Stock states the snapshot assigns, in the order a user cares about them. */
var STOCK_STATUSES = ['OUT_OF_STOCK', 'BELOW_MIN', 'REORDER', 'OK'];

/* ---------------- live stock ---------------- */

/**
 * The live stock list, from the snapshot.
 *
 * The snapshot is built on first use, because a derived cache that has never
 * been built is not an error — it just has not been built yet. If it exists
 * but covers fewer items than the catalogue, the reply says so rather than
 * quietly showing a short list.
 */
function stockLive(payload, session) {
  var snap = dbRead('Stock_Snapshot');
  var items = dbRead('Item_Master');
  var itemCount = items.length;

  var rebuilt = null;
  if (!snap.length && itemCount) {
    rebuilt = rebuildStockSnapshot();
    snap = dbRead('Stock_Snapshot');
  }

  /* Department scope. Taken from Item_Master, not from the snapshot's own
     copy of Item Type, because the snapshot is a cache: an item retyped a
     moment ago must not stay visible to the department that no longer owns it
     just because nothing has rebuilt the cache yet. */
  var allowed = allowedItemIds_(session);
  var typeById = {};
  items.forEach(function (r) { typeById[str(r['Item ID'])] = str(r['Item Type']); });

  var search = normKey(payload.search);
  var category = str(payload.category);
  var status = str(payload.status);
  var wantType = normKey(payload.itemType);

  var rows = snap.filter(function (r) {
    if (allowed && !allowed[str(r['Item ID'])]) return false;
    if (wantType && wantType !== 'all' &&
        normKey(typeById[str(r['Item ID'])] || r['Item Type']) !== wantType) return false;
    if (category && str(r['Category']) !== category) return false;

    if (status && status !== 'all') {
      if (status === 'low') {
        // "Needs attention" is the question people actually ask.
        var s = str(r['Stock Status']);
        if (s !== 'OUT_OF_STOCK' && s !== 'BELOW_MIN' && s !== 'REORDER') return false;
      } else if (str(r['Stock Status']) !== status) {
        return false;
      }
    }

    if (payload.inStockOnly && num(r['Current Stock']) <= 0) return false;

    if (!search) return true;
    return normKey(r['Item Code']).indexOf(search) !== -1 ||
           normKey(r['Item Name']).indexOf(search) !== -1 ||
           normKey(r['Category']).indexOf(search) !== -1;
  });

  var sortBy = str(payload.sortBy) || 'code';
  rows.sort(function (a, b) {
    if (sortBy === 'stock')  return num(a['Current Stock']) - num(b['Current Stock']);
    if (sortBy === 'value')  return num(b['Stock Value']) - num(a['Stock Value']);
    if (sortBy === 'name')   return str(a['Item Name']).localeCompare(str(b['Item Name']));
    return str(a['Item Code']).localeCompare(str(b['Item Code']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(function (r) {
    return stockPublic_(r, typeById[str(r['Item ID'])]);
  });

  // Totals describe the filtered set, so the figure on screen answers the
  // question that was actually asked.
  page.totals = {
    items:      rows.length,
    inStock:    rows.filter(function (r) { return num(r['Current Stock']) > 0; }).length,
    outOfStock: rows.filter(function (r) { return str(r['Stock Status']) === 'OUT_OF_STOCK'; }).length,
    needAttention: rows.filter(function (r) {
      var s = str(r['Stock Status']);
      return s === 'BELOW_MIN' || s === 'REORDER';
    }).length,
    quantity: qty(rows.reduce(function (t, r) { return t + num(r['Current Stock']); }, 0)),
    value:    money(rows.reduce(function (t, r) { return t + num(r['Stock Value']); }, 0))
  };

  page.scope = {
    modules: sessionModules_(session),
    moduleLabels: sessionModuleLabels_(session),
    all: !allowed,
    itemTypes: sessionItemTypes_(session)
  };

  /* When the list is scoped, say so against the scoped catalogue. Comparing a
     department's rows against every item there is would call a correct list
     stale and invite a rebuild that changes nothing. */
  var scopedCatalogue = allowed
    ? items.filter(function (r) { return !!allowed[str(r['Item ID'])]; }).length
    : itemCount;
  var scopedSnapshot = allowed
    ? snap.filter(function (r) { return !!allowed[str(r['Item ID'])]; }).length
    : snap.length;

  page.snapshot = {
    coversItems: scopedSnapshot,
    catalogueItems: scopedCatalogue,
    // Said out loud so the screen can offer a rebuild instead of the user
    // wondering why an item they just created is missing.
    stale: scopedSnapshot !== scopedCatalogue,
    updatedAt: snap.length ? str(snap[0]['Updated At']) : '',
    rebuiltNow: !!rebuilt
  };

  return page;
}

function stockPublic_(r, itemTypeNow) {
  var itemType = itemTypeNow === undefined ? str(r['Item Type']) : str(itemTypeNow);
  return {
    itemId:    str(r['Item ID']),
    code:      str(r['Item Code']),
    name:      str(r['Item Name']),
    itemType:  itemType,
    module:    itemTypeModule_(itemType),
    category:  str(r['Category']),
    uom:       str(r['UOM']),
    opening:   qty(r['Opening Stock']),
    totalIn:   qty(r['Total In']),
    totalOut:  qty(r['Total Out']),
    current:   qty(r['Current Stock']),
    available: qty(r['Available Stock']),
    damaged:   qty(r['Damaged Stock']),
    avgRate:   money(r['Avg Rate']),
    value:     money(r['Stock Value']),
    minStock:  num(r['Min Stock']),
    reorder:   num(r['Reorder Level']),
    lastIn:    toIsoDate(r['Last In Date']),
    lastOut:   toIsoDate(r['Last Out Date']),
    status:    str(r['Stock Status']) || 'OK'
  };
}

/** One item: its snapshot row and its full movement history. */
function stockItem(payload, session) {
  var itemId = str(payload.itemId);
  require_(itemId, 'Item');

  var item = dbFindById('Item_Master', itemId);
  if (!item) throw new Error('Item ' + itemId + ' was not found.');

  requireItemModule_(session, item);

  var snapRow = dbFindById('Stock_Snapshot', itemId);
  var movements = itemLedger(itemId, payload.from, payload.to);

  return {
    item: {
      itemId:   itemId,
      code:     str(item['Item Code']),
      name:     str(item['Item Name']),
      itemType: str(item['Item Type']),
      module:   itemTypeModule_(item['Item Type']),
      category: str(item['Category']),
      uom:      str(item['UOM']),
      minStock: num(item['Min Stock']),
      reorder:  num(item['Reorder Level'])
    },
    stock: snapRow ? stockPublic_(snapRow, item['Item Type']) : null,
    movements: movements,
    // A reading taken from the ledger right now, so the screen can show the
    // snapshot and the truth side by side if they ever disagree.
    ledgerBalance: movements.length ? qty(movements[0].balance) : 0
  };
}

/* ---------------- the ledger screen ---------------- */

/** Movements across every item, newest first. */
function stockLedgerList(payload, session) {
  var search = normKey(payload.search);
  var itemId = str(payload.itemId);
  var type = str(payload.movementType);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);
  var includeCancelled = !!payload.includeCancelled;

  var allowed = allowedItemIds_(session);

  var rows = dbRead('Stock_Ledger').filter(function (r) {
    // A movement belongs to the department that owns the item it moved.
    if (allowed && !allowed[str(r['Item ID'])]) return false;
    if (!includeCancelled && normKey(r['Status']) !== 'active') return false;
    if (itemId && str(r['Item ID']) !== itemId) return false;
    if (type && type !== 'all' && str(r['Movement Type']) !== type) return false;

    var date = toIsoDate(r['Txn Date']);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r['Item Code']).indexOf(search) !== -1 ||
           normKey(r['Item Name']).indexOf(search) !== -1 ||
           normKey(r['Party Name']).indexOf(search) !== -1 ||
           normKey(r['Source Doc ID']).indexOf(search) !== -1 ||
           normKey(r['Ledger ID']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b['Txn Date'])).localeCompare(String(toIsoDate(a['Txn Date'])));
    return d !== 0 ? d : String(b['Entry Time']).localeCompare(String(a['Entry Time']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);

  page.rows = page.rows.map(function (r) {
    var isIn = str(r['Direction']) === 'IN';
    return {
      ledgerId:   str(r['Ledger ID']),
      date:       toIsoDate(r['Txn Date']),
      entryTime:  str(r['Entry Time']),
      itemId:     str(r['Item ID']),
      code:       str(r['Item Code']),
      name:       str(r['Item Name']),
      type:       str(r['Movement Type']),
      direction:  str(r['Direction']),
      qtyIn:      isIn ? qty(r['Quantity']) : 0,
      qtyOut:     isIn ? 0 : qty(r['Quantity']),
      rate:       money(r['Rate']),
      value:      money(r['Value']),
      party:      str(r['Party Name']) || str(r['Issued To']),
      sourceType: str(r['Source Doc Type']),
      sourceId:   str(r['Source Doc ID']),
      remarks:    str(r['Remarks']),
      status:     str(r['Status']) || 'Active',
      createdBy:  str(r['Created By'])
    };
  });

  // Totals over everything that matched, not just this page. A running
  // balance is deliberately NOT given here: these rows span many items, so a
  // single running figure would be meaningless. Use stock.item for that.
  var inQty = 0, outQty = 0, inValue = 0;
  rows.forEach(function (r) {
    var q = qty(r['Quantity']);
    if (str(r['Direction']) === 'IN') { inQty += q; inValue += num(r['Value']); }
    else outQty += q;
  });
  page.totals = {
    movements: rows.length,
    quantityIn: qty(inQty),
    quantityOut: qty(outQty),
    netQuantity: qty(inQty - outQty),
    inwardValue: money(inValue)
  };
  page.scope = {
    modules: sessionModules_(session),
    moduleLabels: sessionModuleLabels_(session),
    all: !allowed
  };

  return page;
}

/* ---------------- adjustments ---------------- */

/**
 * Records one or more stock adjustments.
 *
 * payload: {
 *   idempotencyKey,
 *   adjustmentDate,
 *   reason,                       // shared reason; a line may override it
 *   lines: [{ itemId, adjustmentType, quantity, rate, reason }]
 * }
 *
 * Each line becomes a row in Stock_Adjustments and a movement in the ledger.
 * Outward adjustments are refused when they would push an item below zero,
 * unless Settings allows negative stock.
 */
function stockAdjust(payload, session) {
  requirePermission_(session, 'STOCK');

  var lines = (payload && payload.lines) || [];
  if (!lines.length) throw new Error('Nothing to adjust: no line was given.');

  // One request has six minutes. A count sheet longer than this is better
  // split than cut off half-written.
  if (lines.length > LIMITS.maxLinesPerVendor) {
    throw new Error(
      lines.length + ' lines is too many for one submission. Save at most ' +
      LIMITS.maxLinesPerVendor + ' at a time.'
    );
  }

  var key = str(payload.idempotencyKey);
  var guard = idempotencyBegin(key, 'Stock_Adjustments');
  if (guard.status === 'DONE') return guard.result;
  if (guard.status === 'RETRY') {
    throw new Error(
      'An earlier attempt at this adjustment did not finish' +
      (guard.batchId ? ' (batch ' + guard.batchId + ')' : '') +
      '. Check the stock ledger before entering it again.'
    );
  }

  var adjustmentDate = toIsoDate(payload.adjustmentDate) || today_();
  if (adjustmentDate > today_()) throw new Error('An adjustment cannot be dated in the future.');

  var sharedReason = str(payload.reason);

  /* ---- validate everything before writing anything ---- */

  var itemsById = {};
  dbRead('Item_Master').forEach(function (r) { itemsById[str(r['Item ID'])] = r; });

  // Items that already carry an opening entry must not be given a second one,
  // or the opening stock is counted twice and nothing on screen explains why.
  var hasOpening = {};
  dbRead('Stock_Ledger').forEach(function (r) {
    if (normKey(r['Status']) === 'active' &&
        str(r['Movement Type']) === MOVEMENT_TYPES.OPENING.label) {
      hasOpening[str(r['Item ID'])] = true;
    }
  });

  var prepared = lines.map(function (line, i) {
    var n = i + 1;
    var itemId = str(line.itemId);
    require_(itemId, 'Item on line ' + n);

    var item = itemsById[itemId];
    if (!item) throw new Error('Item ' + itemId + ' on line ' + n + ' was not found.');

    // Stock IN and OUT are exactly what a department is given, and exactly
    // what it must not do to the other department's goods.
    requireItemModule_(session, item);

    if (normKey(item['Status']) !== 'active') {
      throw new Error('Item ' + str(item['Item Name']) + ' is inactive, so its stock cannot be adjusted.');
    }

    var typeName = str(line.adjustmentType);
    requireOneOf_(typeName, Object.keys(ADJUSTMENT_TYPES), 'Adjustment Type on line ' + n);
    var def = ADJUSTMENT_TYPES[typeName];

    var quantity = qty(line.quantity);
    if (quantity <= 0) {
      throw new Error('Quantity must be more than zero on line ' + n + ' (' + str(item['Item Name']) + ').');
    }

    if (def.movement === 'OPENING' && hasOpening[itemId]) {
      throw new Error(
        str(item['Item Name']) + ' already has an opening entry. Use Adjustment In or ' +
        'Adjustment Out to correct it, so the change is visible in the ledger.'
      );
    }
    if (def.movement === 'OPENING') hasOpening[itemId] = true;   // guard within this submission too

    var reason = str(line.reason) || sharedReason;
    if (!reason) {
      throw new Error('Give a reason for line ' + n + ' — an unexplained stock change is worse than none.');
    }

    // Rate matters for valuation on the way in; on the way out the item's own
    // average is used, so a rate typed here would only mislead.
    var rate = def.direction === 'IN'
      ? money(line.rate === '' || line.rate === undefined || line.rate === null
              ? item['Purchase Rate'] : line.rate)
      : 0;
    if (rate < 0) throw new Error('Rate cannot be negative on line ' + n + '.');

    return {
      item: item, itemId: itemId, typeName: typeName, def: def,
      quantity: quantity, rate: rate, reason: reason
    };
  });

  /* ---- would any of this take an item below zero? ---- */

  var outgoing = prepared.filter(function (p) { return p.def.direction === 'OUT'; })
                         .map(function (p) { return { itemId: p.itemId, quantity: p.quantity }; });
  var shortages = checkStockAvailable(outgoing);
  if (shortages.length) {
    throw new Error(
      'This would take stock below zero: ' +
      shortages.map(function (s) {
        return s.itemName + ' has ' + s.available + ', the adjustment removes ' + s.requested;
      }).join('; ') + '.'
    );
  }

  /* ---- write ---- */

  var batchId = newBatchId();
  var saved = [];

  try {
    return withLock(function () {
      var adjustmentRows = prepared.map(function (p) {
        return {
          'Adjustment Date': adjustmentDate,
          'Item ID':         p.itemId,
          'Item Code':       str(p.item['Item Code']),
          'Item Name':       str(p.item['Item Name']),
          'Adjustment Type': p.typeName,
          'Quantity':        p.quantity,
          'Rate':            p.rate,
          'Reason':          p.reason,
          'Approved By':     session.email,
          'Status':          'Active',
          'Created By':      session.email
        };
      });

      var inserted = dbInsertMany('Stock_Adjustments', adjustmentRows);

      postMovements(inserted.map(function (row, i) {
        var p = prepared[i];
        return {
          itemId:        p.itemId,
          itemCode:      str(p.item['Item Code']),
          itemName:      str(p.item['Item Name']),
          movementType:  p.def.movement,
          quantity:      p.quantity,
          rate:          p.rate,
          txnDate:       adjustmentDate,
          sourceDocType: 'Stock_Adjustments',
          sourceDocId:   str(row['Adjustment ID']),
          batchId:       batchId,
          remarks:       p.reason
        };
      }), session);

      inserted.forEach(function (row, i) {
        var p = prepared[i];
        audit(session.email, 'STOCK_ADJUST', 'Stock_Adjustments', str(row['Adjustment ID']), null, {
          item: str(p.item['Item Name']),
          type: p.typeName,
          quantity: p.quantity,
          reason: p.reason
        }, 'api');

        saved.push({
          adjustmentId: str(row['Adjustment ID']),
          itemCode: str(p.item['Item Code']),
          itemName: str(p.item['Item Name']),
          type: p.typeName,
          quantity: p.quantity
        });
      });

      rebuildStockSnapshot();

      // Report the stock each item now stands at, read back from the rebuilt
      // snapshot — not what we think it should be.
      saved.forEach(function (s, i) {
        var row = dbFindById('Stock_Snapshot', prepared[i].itemId);
        s.stockNow = row ? qty(row['Current Stock']) : null;
      });

      var result = { batchId: batchId, saved: saved, count: saved.length };
      idempotencyComplete(key, batchId, result);
      return result;
    });

  } catch (err) {
    idempotencyFail(key, err && err.message);
    if (saved.length) {
      throw new Error(
        err.message + ' — but ' + saved.length + ' adjustment(s) were already recorded under batch ' +
        batchId + ': ' + saved.map(function (s) { return s.adjustmentId; }).join(', ') +
        '. Check the ledger before entering them again.'
      );
    }
    throw err;
  }
}

/** Adjustments already recorded, newest first. */
function stockAdjustmentList(payload, session) {
  var search = normKey(payload.search);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);
  var type = str(payload.adjustmentType);

  var allowed = allowedItemIds_(session);

  var rows = dbRead('Stock_Adjustments').filter(function (r) {
    if (allowed && !allowed[str(r['Item ID'])]) return false;
    if (type && type !== 'all' && str(r['Adjustment Type']) !== type) return false;
    var date = toIsoDate(r['Adjustment Date']);
    if (from && date < from) return false;
    if (to && date > to) return false;
    if (!search) return true;
    return normKey(r['Item Code']).indexOf(search) !== -1 ||
           normKey(r['Item Name']).indexOf(search) !== -1 ||
           normKey(r['Reason']).indexOf(search) !== -1 ||
           normKey(r['Adjustment ID']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b['Adjustment Date'])).localeCompare(String(toIsoDate(a['Adjustment Date'])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(function (r) {
    return {
      id:        str(r['Adjustment ID']),
      date:      toIsoDate(r['Adjustment Date']),
      itemId:    str(r['Item ID']),
      code:      str(r['Item Code']),
      name:      str(r['Item Name']),
      type:      str(r['Adjustment Type']),
      direction: (ADJUSTMENT_TYPES[str(r['Adjustment Type'])] || {}).direction || '',
      quantity:  qty(r['Quantity']),
      rate:      money(r['Rate']),
      reason:    str(r['Reason']),
      status:    str(r['Status']) || 'Active',
      createdBy: str(r['Created By']),
      createdAt: str(r['Created At'])
    };
  });
  return page;
}

/* ---------------- supporting lists ---------------- */

/** What the stock screens need to draw their controls. */
function stockOptions(payload, session) {
  var allowed = allowedItemIds_(session);

  var items = dbFilter('Item_Master', function (r) {
    if (allowed && !allowed[str(r['Item ID'])]) return false;
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    return {
      id:       str(r['Item ID']),
      code:     str(r['Item Code']),
      name:     str(r['Item Name']),
      uom:      str(r['UOM']),
      itemType: str(r['Item Type']),
      module:   itemTypeModule_(r['Item Type']),
      category: str(r['Category']),
      rate:     money(r['Purchase Rate'])
    };
  }).sort(function (a, b) { return a.code.localeCompare(b.code); });

  var categories = {};
  items.forEach(function (i) { if (i.category) categories[i.category] = true; });

  var adjustmentTypes = Object.keys(ADJUSTMENT_TYPES).map(function (name) {
    return {
      name: name,
      direction: ADJUSTMENT_TYPES[name].direction,
      help: ADJUSTMENT_TYPES[name].help
    };
  });

  var movementTypes = Object.keys(MOVEMENT_TYPES).map(function (k) {
    return { key: k, label: MOVEMENT_TYPES[k].label, direction: MOVEMENT_TYPES[k].direction };
  });

  return {
    items: items,
    categories: Object.keys(categories).sort(),
    itemTypes: sessionItemTypes_(session),
    modules: sessionModules_(session).map(function (c) {
      return { code: c, label: MODULES[c].label, itemType: MODULES[c].itemType };
    }),
    scopedToModules: !!allowed,
    adjustmentTypes: adjustmentTypes,
    movementTypes: movementTypes,
    stockStatuses: STOCK_STATUSES,
    allowNegativeStock: settingBool('ALLOW_NEGATIVE_STOCK', 'FALSE'),
    today: today_()
  };
}

/**
 * Rebuilds the snapshot from the ledger.
 *
 * Safe to run at any time: it reads the ledger and overwrites a cache. It
 * cannot change what was actually bought, sold or adjusted.
 */
function stockRebuild(payload, session) {
  requirePermission_(session, 'STOCK');
  var result = rebuildStockSnapshot();
  audit(session.email, 'STOCK_REBUILD', 'Stock_Snapshot', '', null, result, 'api');
  return result;
}
