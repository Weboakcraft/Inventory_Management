/**
 * Purchase.gs — M2: purchase entry.
 *
 * One submission may carry several vendors. Each vendor is a separate
 * purchase with its own invoice number, its own tax and its own total; they
 * share a Batch ID so the day's entry can be looked at as one piece of work.
 *
 * What this file is careful about:
 *
 *   1. Tax. The state code decides the tax, not a checkbox. Vendor state is
 *      the company state -> CGST + SGST. Anything else -> IGST. A vendor with
 *      a taxable line and no state code is refused rather than guessed at,
 *      because a wrong split is a wrong invoice.
 *
 *   2. Stock. Every line becomes a PURCHASE movement in Stock_Ledger. The
 *      ledger is written last, after the purchase rows are safely in, so a
 *      failure can never leave stock that no document accounts for.
 *
 *   3. Honesty about transactions. Google Sheets has no multi-table
 *      transaction, so a save is NOT atomic. If a write fails part way the
 *      caller is told which purchases were already saved, with their ids, so
 *      nothing has to be guessed at afterwards.
 *
 *   4. Editing. A posted purchase is not edited. It is cancelled, which
 *      reverses its stock, and entered again. Editing quantities under a
 *      ledger that has already moved is how stock and paper stop agreeing.
 */

/** Cash is settled at once; Credit is carried on the vendor's account. */
var PURCHASE_TYPES = ['Cash', 'Credit'];

var PURCHASE_STATUSES = ['Active', 'Cancelled'];

/* ---------------- tax ---------------- */

/**
 * Works out how one vendor's tax must be split.
 *
 * Returns { interState: bool, vendorStateCode, companyStateCode }.
 * Throws when the vendor's state is unknown and tax is actually due, because
 * at that point there is no safe assumption left to make.
 */
function purchaseTaxMode_(vendor, hasTaxableLine) {
  var companyCode = stateCode2_(setting('COMPANY_STATE_CODE', ''));
  var vendorCode = stateCode2_(vendor['State Code']);

  if (!companyCode) {
    throw new Error('COMPANY_STATE_CODE is not set in Settings, so GST cannot be worked out.');
  }

  if (!vendorCode) {
    if (hasTaxableLine) {
      throw new Error(
        'Vendor ' + str(vendor['Vendor Name']) + ' has no state code, so CGST/SGST versus IGST ' +
        'cannot be decided. Set the vendor\'s state first.'
      );
    }
    vendorCode = companyCode;          // nothing taxable: the split is academic
  }

  return {
    interState: vendorCode !== companyCode,
    vendorStateCode: vendorCode,
    companyStateCode: companyCode
  };
}

/**
 * Prices one line. Returns the line as it will be stored.
 *
 * Every money figure is rounded to paise here, once, so the stored lines add
 * up to the stored total exactly. Rounding at display time instead is how a
 * total ends up a paisa away from its own lines.
 */
function purchaseLine_(input, lineNo, item, interState) {
  var quantity = qty(input.quantity);
  if (quantity <= 0) {
    throw new Error('Quantity must be more than zero on line ' + lineNo + ' (' + str(item['Item Name']) + ').');
  }

  var rate = money(input.rate);
  if (rate < 0) throw new Error('Rate cannot be negative on line ' + lineNo + '.');

  var gross = money(quantity * rate);

  var discountPercent = num(input.discountPercent);
  if (discountPercent < 0 || discountPercent > 100) {
    throw new Error('Discount percent must be between 0 and 100 on line ' + lineNo + '.');
  }

  // A percent and a flat amount are both accepted; the percent wins when both
  // are sent, so the figure the user actually typed is never doubled up.
  var discountAmount = discountPercent > 0
    ? money(gross * discountPercent / 100)
    : money(input.discountAmount);

  if (discountAmount > gross) {
    throw new Error('Discount is more than the line value on line ' + lineNo + '.');
  }

  var taxable = money(gross - discountAmount);

  // The item's own GST rate is the default; a line may override it, because
  // the same item is occasionally bought under a different slab.
  var gstRate = input.gstRate === '' || input.gstRate === undefined || input.gstRate === null
    ? num(item['GST Rate'])
    : num(input.gstRate);
  if (gstRate < 0 || gstRate > 28) {
    throw new Error('GST rate must be between 0 and 28 on line ' + lineNo + '.');
  }

  var tax = money(taxable * gstRate / 100);
  var cgst = 0, sgst = 0, igst = 0;
  if (interState) {
    igst = tax;
  } else {
    // Half each, with the odd paisa given to CGST so the two always add to tax.
    cgst = money(tax / 2);
    sgst = money(tax - cgst);
  }

  return {
    'Line No':          lineNo,
    'Item ID':          str(item['Item ID']),
    'Item Code':        str(item['Item Code']),
    'Item Name':        str(item['Item Name']),
    'Description':      str(input.description),
    'Quantity':         quantity,
    'UOM':              str(item['UOM']),
    'Rate':             rate,
    'Discount Percent': num(discountPercent),
    'Discount Amount':  discountAmount,
    'Taxable Value':    taxable,
    'GST Rate':         gstRate,
    'CGST Amount':      cgst,
    'SGST Amount':      sgst,
    'IGST Amount':      igst,
    'Line Total':       money(taxable + tax),
    'Remarks':          str(input.remarks)
  };
}

/* ---------------- one vendor's purchase ---------------- */

/**
 * Validates one vendor block and returns everything needed to write it.
 * Nothing is written here, so a problem in the third vendor is found before
 * the first one has touched the sheet.
 */
function purchasePrepare_(block, itemsById, session) {
  var vendorId = str(block.vendorId);
  require_(vendorId, 'Vendor');

  var vendor = dbFindById('Vendor_Master', vendorId);
  if (!vendor) throw new Error('Vendor ' + vendorId + ' was not found.');
  if (normKey(vendor['Status']) !== 'active') {
    throw new Error('Vendor ' + str(vendor['Vendor Name']) + ' is inactive, so nothing can be bought from them.');
  }

  var lines = block.lines || [];
  if (!lines.length) {
    throw new Error('Vendor ' + str(vendor['Vendor Name']) + ' has no lines. Add at least one item.');
  }

  var purchaseDate = toIsoDate(block.purchaseDate) || today_();
  if (purchaseDate > today_()) {
    throw new Error('Purchase date cannot be in the future.');
  }

  var invoiceDate = toIsoDate(block.invoiceDate);
  if (str(block.invoiceDate) && !invoiceDate) {
    throw new Error('Invoice date for ' + str(vendor['Vendor Name']) + ' is not a date we can read.');
  }

  var purchaseType = str(block.purchaseType) || 'Credit';
  requireOneOf_(purchaseType, PURCHASE_TYPES, 'Purchase Type');

  // Resolve the items first, so the tax mode knows whether anything is taxable.
  var resolved = lines.map(function (line, i) {
    var itemId = str(line.itemId);
    require_(itemId, 'Item on line ' + (i + 1));

    var item = itemsById[itemId];
    if (!item) throw new Error('Item ' + itemId + ' on line ' + (i + 1) + ' was not found.');

    /* A purchase puts stock IN. Checked line by line, so a department cannot
       bring the other department's goods into the building, and so a mixed
       invoice can only be entered by somebody who holds both modules. */
    requireItemModule_(session, item);

    if (normKey(item['Status']) !== 'active') {
      throw new Error('Item ' + str(item['Item Name']) + ' is inactive and cannot be purchased.');
    }
    return { input: line, item: item };
  });

  var hasTaxable = resolved.some(function (r) {
    var rate = r.input.gstRate === '' || r.input.gstRate === undefined || r.input.gstRate === null
      ? num(r.item['GST Rate'])
      : num(r.input.gstRate);
    return rate > 0;
  });

  var mode = purchaseTaxMode_(vendor, hasTaxable);

  var detailRows = resolved.map(function (r, i) {
    return purchaseLine_(r.input, i + 1, r.item, mode.interState);
  });

  /* ---- the invoice totals ---- */

  var subTotal = 0, discountTotal = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
  detailRows.forEach(function (d) {
    subTotal      = money(subTotal + d['Quantity'] * d['Rate']);
    discountTotal = money(discountTotal + d['Discount Amount']);
    taxable       = money(taxable + d['Taxable Value']);
    cgst          = money(cgst + d['CGST Amount']);
    sgst          = money(sgst + d['SGST Amount']);
    igst          = money(igst + d['IGST Amount']);
  });

  var additional = money(block.additionalCharges);
  if (additional < 0) throw new Error('Additional charges cannot be negative.');

  var exact = money(taxable + cgst + sgst + igst + additional);
  var grand = Math.round(exact);                 // invoices are settled in rupees
  var roundOff = money(grand - exact);

  var paid = money(block.paidAmount);
  if (paid < 0) throw new Error('Paid amount cannot be negative.');
  if (paid > grand) {
    throw new Error('Paid amount is more than the invoice total for ' + str(vendor['Vendor Name']) + '.');
  }

  var balance = money(grand - paid);
  var paymentStatus = paid <= 0 ? 'Unpaid' : (balance <= 0 ? 'Paid' : 'Partial');

  return {
    vendor: vendor,
    header: {
      'Purchase Type':      purchaseType,
      'Vendor ID':          str(vendor['Vendor ID']),
      'Vendor Name':        str(vendor['Vendor Name']),
      'Purchase Date':      purchaseDate,
      'Invoice Number':     str(block.invoiceNumber),
      'Invoice Date':       invoiceDate,
      'Sub Total':          subTotal,
      'Discount Amount':    discountTotal,
      'Taxable Amount':     taxable,
      'CGST Amount':        cgst,
      'SGST Amount':        sgst,
      'IGST Amount':        igst,
      'Additional Charges': additional,
      'Round Off':          roundOff,
      'Grand Total':        grand,
      'Payment Status':     paymentStatus,
      'Paid Amount':        paid,
      'Balance Amount':     balance,
      'Remarks':            str(block.remarks),
      'Status':             'Active'
    },
    details: detailRows,
    interState: mode.interState
  };
}

/* ---------------- save ---------------- */

/**
 * Saves one submission: one or more vendors, each with its own invoice.
 *
 * payload: {
 *   idempotencyKey,
 *   vendors: [{
 *     vendorId, purchaseType, purchaseDate, invoiceNumber, invoiceDate,
 *     additionalCharges, paidAmount, remarks,
 *     lines: [{ itemId, quantity, rate, discountPercent, discountAmount,
 *               gstRate, description, remarks }]
 *   }]
 * }
 */
function purchaseSave(payload, session) {
  requirePermission_(session, 'PURCHASE');

  var blocks = (payload && payload.vendors) || [];
  if (!blocks.length) throw new Error('Nothing to save: no vendor was given.');

  // Apps Script gives one request six minutes. A submission larger than these
  // caps would be cut off part way through writing, which is the one failure
  // worth preventing rather than reporting.
  if (blocks.length > LIMITS.maxSectionsPerBatch) {
    throw new Error(
      'Too many vendors in one submission (' + blocks.length + '). ' +
      'Save at most ' + LIMITS.maxSectionsPerBatch + ' at a time.'
    );
  }
  blocks.forEach(function (b, i) {
    var count = ((b && b.lines) || []).length;
    if (count > LIMITS.maxLinesPerVendor) {
      throw new Error(
        'Vendor ' + (i + 1) + ' has ' + count + ' lines. Split the invoice: at most ' +
        LIMITS.maxLinesPerVendor + ' lines per vendor in one submission.'
      );
    }
  });

  var key = str(payload.idempotencyKey);
  var guard = idempotencyBegin(key, 'Purchase_Header');
  if (guard.status === 'DONE') {
    // This exact submission already went through. Return what it produced
    // rather than buying the same stock a second time.
    return guard.result;
  }
  if (guard.status === 'RETRY') {
    // An earlier attempt with this key started and never reported finishing,
    // so some of it may already be on the sheet. Saving again could buy the
    // same stock twice, which is worse than making someone look first.
    throw new Error(
      'An earlier attempt at this entry did not finish' +
      (guard.batchId ? ' (batch ' + guard.batchId + ')' : '') +
      '. Open the purchase list and check what was saved before entering it again.'
    );
  }

  // Read the catalogue once, not once per line.
  var itemsById = {};
  dbRead('Item_Master').forEach(function (r) { itemsById[str(r['Item ID'])] = r; });

  var prepared = blocks.map(function (b) { return purchasePrepare_(b, itemsById, session); });

  // One invoice number per vendor, checked before anything is written.
  purchaseCheckInvoiceNumbers_(prepared);

  var batchId = newBatchId();
  var saved = [];

  try {
    return withLock(function () {
      prepared.forEach(function (p) {
        var header = dbInsert('Purchase_Header', (function () {
          var h = {};
          Object.keys(p.header).forEach(function (f) { h[f] = p.header[f]; });
          h['Batch ID'] = batchId;
          h['Idempotency Key'] = key;
          h['Created By'] = session.email;
          return h;
        })());

        var purchaseId = str(header['Purchase ID']);

        var detailRows = p.details.map(function (d) {
          var row = {};
          Object.keys(d).forEach(function (f) { row[f] = d[f]; });
          row['Purchase ID'] = purchaseId;
          row['Batch ID'] = batchId;
          return row;
        });
        var inserted = dbInsertMany('Purchase_Details', detailRows);

        // Stock moves only once the paperwork is on the sheet.
        postMovements(inserted.map(function (d) {
          return {
            itemId:        str(d['Item ID']),
            itemCode:      str(d['Item Code']),
            itemName:      str(d['Item Name']),
            movementType:  'PURCHASE',
            quantity:      qty(d['Quantity']),
            rate:          money(d['Rate']),
            txnDate:       p.header['Purchase Date'],
            partyType:     'VENDOR',
            partyId:       str(p.header['Vendor ID']),
            partyName:     str(p.header['Vendor Name']),
            sourceDocType: 'Purchase_Header',
            sourceDocId:   purchaseId,
            sourceLineId:  str(d['Line ID']),
            batchId:       batchId,
            remarks:       str(p.header['Invoice Number'])
          };
        }), session);

        audit(session.email, 'PURCHASE_CREATE', 'Purchase_Header', purchaseId, null, {
          vendor: p.header['Vendor Name'],
          invoice: p.header['Invoice Number'],
          lines: detailRows.length,
          grandTotal: p.header['Grand Total']
        }, 'api');

        saved.push({
          purchaseId: purchaseId,
          vendorName: str(p.header['Vendor Name']),
          invoiceNumber: str(p.header['Invoice Number']),
          lines: detailRows.length,
          grandTotal: money(p.header['Grand Total']),
          interState: p.interState
        });
      });

      rebuildStockSnapshot();

      var result = { batchId: batchId, saved: saved, count: saved.length };
      idempotencyComplete(key, batchId, result);
      return result;
    });

  } catch (err) {
    idempotencyFail(key, err && err.message);

    // Sheets cannot roll the earlier vendors back, so say plainly what did get
    // saved instead of implying the whole submission failed.
    if (saved.length) {
      throw new Error(
        err.message + ' — but ' + saved.length + ' purchase(s) were already saved under batch ' +
        batchId + ': ' + saved.map(function (s) { return s.purchaseId; }).join(', ') +
        '. Check those before entering them again.'
      );
    }
    throw err;
  }
}

/**
 * Refuses an invoice number this vendor has already been entered under, and
 * refuses the same number twice inside one submission.
 *
 * A blank invoice number is allowed to repeat: cash purchases often have none.
 */
function purchaseCheckInvoiceNumbers_(prepared) {
  var seen = {};

  prepared.forEach(function (p) {
    var invoice = normKey(p.header['Invoice Number']);
    if (!invoice) return;

    var vendorId = str(p.header['Vendor ID']);
    var combo = vendorId + '::' + invoice;

    if (seen[combo]) {
      throw new Error(
        'Invoice ' + str(p.header['Invoice Number']) + ' is entered twice for ' +
        str(p.header['Vendor Name']) + ' in this submission.'
      );
    }
    seen[combo] = true;
  });

  var existing = dbRead('Purchase_Header');
  prepared.forEach(function (p) {
    var invoice = normKey(p.header['Invoice Number']);
    if (!invoice) return;
    var vendorId = str(p.header['Vendor ID']);

    for (var i = 0; i < existing.length; i++) {
      if (normKey(existing[i]['Status']) === 'cancelled') continue;
      if (str(existing[i]['Vendor ID']) !== vendorId) continue;
      if (normKey(existing[i]['Invoice Number']) !== invoice) continue;

      throw new Error(
        'Invoice ' + str(p.header['Invoice Number']) + ' from ' + str(p.header['Vendor Name']) +
        ' is already entered as ' + str(existing[i]['Purchase ID']) + '.'
      );
    }
  });
}

/* ---------------- read ---------------- */

/** A page of purchases, newest first. */
function purchaseList(payload, session) {
  var search = normKey(payload.search);
  var status = normKey(payload.status);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);
  var vendorId = str(payload.vendorId);

  /* A purchase is visible only when every one of its lines is stock this
     user may see. See allowedDocIds_ in Auth.gs for why it is all-or-nothing. */
  var visibleDocs = allowedDocIds_(session, 'Purchase_Details', 'Purchase ID');

  var rows = dbRead('Purchase_Header').filter(function (r) {
    if (visibleDocs && !visibleDocs[str(r['Purchase ID'])]) return false;
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;
    if (vendorId && str(r['Vendor ID']) !== vendorId) return false;

    var date = toIsoDate(r['Purchase Date']);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r['Purchase ID']).indexOf(search) !== -1 ||
           normKey(r['Vendor Name']).indexOf(search) !== -1 ||
           normKey(r['Invoice Number']).indexOf(search) !== -1 ||
           normKey(r['Batch ID']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b['Purchase Date'])).localeCompare(String(toIsoDate(a['Purchase Date'])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(purchasePublicHeader_);

  // Totals for the filtered set, not just this page, so the figure on screen
  // answers the question actually being asked.
  var active = rows.filter(function (r) { return normKey(r['Status']) !== 'cancelled'; });
  page.totals = {
    purchases: active.length,
    grandTotal: money(active.reduce(function (s, r) { return s + num(r['Grand Total']); }, 0)),
    balance:    money(active.reduce(function (s, r) { return s + num(r['Balance Amount']); }, 0))
  };
  page.scope = {
    modules: sessionModules_(session),
    moduleLabels: sessionModuleLabels_(session),
    all: !visibleDocs
  };
  return page;
}

function purchasePublicHeader_(r) {
  return {
    id:            str(r['Purchase ID']),
    batchId:       str(r['Batch ID']),
    purchaseType:  str(r['Purchase Type']),
    vendorId:      str(r['Vendor ID']),
    vendorName:    str(r['Vendor Name']),
    purchaseDate:  toIsoDate(r['Purchase Date']),
    invoiceNumber: str(r['Invoice Number']),
    invoiceDate:   toIsoDate(r['Invoice Date']),
    subTotal:      money(r['Sub Total']),
    discount:      money(r['Discount Amount']),
    taxable:       money(r['Taxable Amount']),
    cgst:          money(r['CGST Amount']),
    sgst:          money(r['SGST Amount']),
    igst:          money(r['IGST Amount']),
    additional:    money(r['Additional Charges']),
    roundOff:      money(r['Round Off']),
    grandTotal:    money(r['Grand Total']),
    paymentStatus: str(r['Payment Status']),
    paid:          money(r['Paid Amount']),
    balance:       money(r['Balance Amount']),
    remarks:       str(r['Remarks']),
    status:        str(r['Status']) || 'Active',
    createdBy:     str(r['Created By']),
    createdAt:     str(r['Created At'])
  };
}

/** One purchase with its lines. */
function purchaseGet(payload, session) {
  var id = str(payload.id);
  var header = dbFindById('Purchase_Header', id);
  if (!header) throw new Error('Purchase ' + id + ' was not found.');

  requireDocModule_(session, 'Purchase_Details', 'Purchase ID', id, 'Purchase');

  var lines = dbFilter('Purchase_Details', function (r) {
    return str(r['Purchase ID']) === id;
  }).sort(function (a, b) { return num(a['Line No']) - num(b['Line No']); });

  return {
    header: purchasePublicHeader_(header),
    lines: lines.map(function (d) {
      return {
        lineId:      str(d['Line ID']),
        lineNo:      num(d['Line No']),
        itemId:      str(d['Item ID']),
        itemCode:    str(d['Item Code']),
        itemName:    str(d['Item Name']),
        description: str(d['Description']),
        quantity:    qty(d['Quantity']),
        uom:         str(d['UOM']),
        rate:        money(d['Rate']),
        discountPercent: num(d['Discount Percent']),
        discountAmount:  money(d['Discount Amount']),
        taxable:     money(d['Taxable Value']),
        gstRate:     num(d['GST Rate']),
        cgst:        money(d['CGST Amount']),
        sgst:        money(d['SGST Amount']),
        igst:        money(d['IGST Amount']),
        lineTotal:   money(d['Line Total']),
        remarks:     str(d['Remarks'])
      };
    })
  };
}

/**
 * The lists the purchase screen needs: active vendors, active items with the
 * figures a line starts from, and the company's own state.
 */
function purchaseOptions(payload, session) {
  var vendors = dbFilter('Vendor_Master', function (r) {
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    return {
      id:        str(r['Vendor ID']),
      name:      str(r['Vendor Name']),
      gstin:     str(r['GSTIN']),
      stateCode: stateCode2_(r['State Code']),
      state:     str(r['State']),
      terms:     str(r['Payment Terms'])
    };
  }).sort(function (a, b) { return a.name.localeCompare(b.name); });

  var allowedItems = allowedItemIds_(session);

  var items = dbFilter('Item_Master', function (r) {
    if (allowedItems && !allowedItems[str(r['Item ID'])]) return false;
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    return {
      id:       str(r['Item ID']),
      code:     str(r['Item Code']),
      name:     str(r['Item Name']),
      uom:      str(r['UOM']),
      gstRate:  num(r['GST Rate']),
      rate:     money(r['Purchase Rate']),
      itemType: str(r['Item Type']),
      module:   itemTypeModule_(r['Item Type']),
      category: str(r['Category'])
    };
  }).sort(function (a, b) { return a.code.localeCompare(b.code); });

  return {
    vendors: vendors,
    items: items,
    scope: {
      modules: sessionModules_(session),
      moduleLabels: sessionModuleLabels_(session),
      all: !allowedItems
    },
    purchaseTypes: PURCHASE_TYPES,
    gstRates: GST_RATES,
    company: {
      stateCode: stateCode2_(setting('COMPANY_STATE_CODE', '')),
      state:     setting('COMPANY_STATE', ''),
      gstin:     setting('COMPANY_GSTIN', '')
    },
    today: today_()
  };
}

/* ---------------- cancel ---------------- */

/**
 * Cancels a purchase and takes its stock back out.
 *
 * The ledger rows are marked Cancelled rather than deleted, so the history of
 * what was once recorded, and when it was undone, stays readable.
 */
function purchaseCancel(payload, session) {
  requirePermission_(session, 'PURCHASE');
  requireDocModule_(session, 'Purchase_Details', 'Purchase ID', str((payload || {}).id), 'Purchase');

  var id = str(payload.id);
  var reason = str(payload.reason);
  if (!reason) throw new Error('Give a reason for cancelling, so the record explains itself later.');

  var header = dbFindById('Purchase_Header', id);
  if (!header) throw new Error('Purchase ' + id + ' was not found.');
  if (normKey(header['Status']) === 'cancelled') {
    return { cancelled: false, alreadyCancelled: true, id: id };
  }

  // Reversing the goods in twice would be silent and unrecoverable, so a
  // purchase that has been returned against cannot be cancelled until the
  // return is.
  assertNoActiveReturns_('PURCHASE', id);

  assertNoActivePayments_('PAYMENT', id);

  // Money settled at the moment of entry has no payment row behind it, so the
  // check above cannot see it. The invoice's own figure can.
  if (money(header['Paid Amount']) > 0) {
    throw new Error(
      'This purchase has ' + money(header['Paid Amount']) + ' paid against it. ' +
      'Record the refund first, so the money and the paperwork stay in step.'
    );
  }

  return withLock(function () {
    var movements = dbFilter('Stock_Ledger', function (r) {
      return str(r['Source Doc Type']) === 'Purchase_Header' &&
             str(r['Source Doc ID']) === id &&
             normKey(r['Status']) === 'active';
    });

    // If this stock has already been sold on, taking it back out would push
    // the item negative. Say so instead of quietly creating a negative.
    // (checkStockAvailable returns nothing when negative stock is allowed.)
    var shortages = checkStockAvailable(movements.map(function (m) {
      return { itemId: str(m['Item ID']), quantity: qty(m['Quantity']) };
    }));
    if (shortages.length) {
      throw new Error(
        'This purchase cannot be cancelled: ' +
        shortages.map(function (s) {
          return s.itemName + ' has only ' + s.available + ' left of the ' + s.requested + ' received';
        }).join('; ') +
        '. Some of it has already gone out.'
      );
    }

    movements.forEach(function (m) {
      dbUpdate('Stock_Ledger', str(m['Ledger ID']), {
        'Status': 'Cancelled',
        'Remarks': (str(m['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
      }, session.email);
    });

    dbUpdate('Purchase_Header', id, {
      'Status': 'Cancelled',
      'Remarks': (str(header['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
    }, session.email);

    rebuildStockSnapshot();

    audit(session.email, 'PURCHASE_CANCEL', 'Purchase_Header', id,
          { status: str(header['Status']) || 'Active' },
          { status: 'Cancelled', reason: reason, movementsReversed: movements.length }, 'api');

    return { cancelled: true, id: id, movementsReversed: movements.length };
  });
}
