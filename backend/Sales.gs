/**
 * Sales.gs — M3: sales entry.
 *
 * The shape mirrors Purchase.gs on purpose: one submission may carry several
 * customers, each becoming its own invoice with its own tax and total, all
 * sharing a Batch ID. Someone who has read the purchase module can read this
 * one.
 *
 * What a sale does that a purchase does not:
 *
 *   1. It takes stock OUT, so it can fail for a reason a purchase never has:
 *      there is not enough. Availability is checked across the WHOLE
 *      submission before anything is written, because two customers in the
 *      same batch can each be within stock on their own and over it together.
 *
 *   2. It can breach a credit limit. A customer with a limit set is refused
 *      when this invoice would take their outstanding past it. A limit of
 *      zero means no limit, which is how the master reads when it was never
 *      filled in.
 *
 *   3. Its ledger rows carry the SELLING rate. That is deliberate and safe:
 *      computeStockFromLedger feeds the weighted average from PURCHASE and
 *      OPENING rows only, so a sale cannot distort what stock is valued at.
 *
 * Editing: a posted sale is cancelled and entered again, never edited. The
 * cancellation puts the stock back and leaves both rows in the ledger.
 */

var SALES_STATUSES = ['Active', 'Cancelled'];

/* ---------------- tax ---------------- */

/**
 * Works out how one customer's tax must be split.
 * Throws when the state is unknown and tax is actually due, because at that
 * point there is no safe assumption left to make.
 */
function salesTaxMode_(customer, hasTaxableLine) {
  var companyCode = stateCode2_(setting('COMPANY_STATE_CODE', ''));
  var customerCode = stateCode2_(customer['State Code']);

  if (!companyCode) {
    throw new Error('COMPANY_STATE_CODE is not set in Settings, so GST cannot be worked out.');
  }

  if (!customerCode) {
    if (hasTaxableLine) {
      throw new Error(
        'Customer ' + str(customer['Customer Name']) + ' has no state code, so CGST/SGST versus ' +
        'IGST cannot be decided. Set the customer\'s state first.'
      );
    }
    customerCode = companyCode;        // nothing taxable: the split is academic
  }

  return {
    interState: customerCode !== companyCode,
    customerStateCode: customerCode,
    companyStateCode: companyCode
  };
}

/**
 * Prices one line. Every money figure is rounded to paise here, once, so the
 * stored lines add up to the stored total exactly.
 */
function salesLine_(input, lineNo, item, interState) {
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

/* ---------------- one customer's invoice ---------------- */

/**
 * Validates one customer block and returns everything needed to write it.
 * Nothing is written here, so a problem in the third customer is found before
 * the first one has touched the sheet.
 */
function salesPrepare_(block, itemsById, session) {
  var customerId = str(block.customerId);
  require_(customerId, 'Customer');

  var customer = dbFindById('Customer_Master', customerId);
  if (!customer) throw new Error('Customer ' + customerId + ' was not found.');
  if (normKey(customer['Status']) !== 'active') {
    throw new Error('Customer ' + str(customer['Customer Name']) + ' is inactive, so nothing can be sold to them.');
  }

  var lines = block.lines || [];
  if (!lines.length) {
    throw new Error('Customer ' + str(customer['Customer Name']) + ' has no lines. Add at least one item.');
  }

  var salesDate = toIsoDate(block.salesDate) || today_();
  if (salesDate > today_()) {
    throw new Error('Sales date cannot be in the future.');
  }

  var invoiceDate = toIsoDate(block.invoiceDate);
  if (str(block.invoiceDate) && !invoiceDate) {
    throw new Error('Invoice date for ' + str(customer['Customer Name']) + ' is not a date we can read.');
  }

  // Resolve the items first, so the tax mode knows whether anything is taxable.
  var resolved = lines.map(function (line, i) {
    var itemId = str(line.itemId);
    require_(itemId, 'Item on line ' + (i + 1));

    var item = itemsById[itemId];
    if (!item) throw new Error('Item ' + itemId + ' on line ' + (i + 1) + ' was not found.');

    /* A sale takes stock OUT. Checked line by line for the same reason a
       purchase is: a department must not move the other department's goods. */
    requireItemModule_(session, item);

    if (normKey(item['Status']) !== 'active') {
      throw new Error('Item ' + str(item['Item Name']) + ' is inactive and cannot be sold.');
    }
    return { input: line, item: item };
  });

  var hasTaxable = resolved.some(function (r) {
    var rate = r.input.gstRate === '' || r.input.gstRate === undefined || r.input.gstRate === null
      ? num(r.item['GST Rate'])
      : num(r.input.gstRate);
    return rate > 0;
  });

  var mode = salesTaxMode_(customer, hasTaxable);

  var detailRows = resolved.map(function (r, i) {
    return salesLine_(r.input, i + 1, r.item, mode.interState);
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

  var received = money(block.receivedAmount);
  if (received < 0) throw new Error('Received amount cannot be negative.');
  if (received > grand) {
    throw new Error('Received amount is more than the invoice total for ' + str(customer['Customer Name']) + '.');
  }

  var balance = money(grand - received);
  var paymentStatus = received <= 0 ? 'Unpaid' : (balance <= 0 ? 'Paid' : 'Partial');

  return {
    customer: customer,
    header: {
      'Customer ID':        str(customer['Customer ID']),
      'Customer Name':      str(customer['Customer Name']),
      'Sales Date':         salesDate,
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
      'Received Amount':    received,
      'Balance Amount':     balance,
      'Salesperson':        str(block.salesperson),
      'Remarks':            str(block.remarks),
      'Status':             'Active'
    },
    details: detailRows,
    interState: mode.interState
  };
}

/* ---------------- the two checks a sale needs ---------------- */

/**
 * Is there enough stock for everything in this submission?
 *
 * The quantities are summed per item ACROSS customers first. Two invoices in
 * one batch can each sit within stock on their own and still be over it
 * together, and checking them one at a time would let that through.
 */
function salesCheckStock_(prepared) {
  var wanted = [];
  prepared.forEach(function (p) {
    p.details.forEach(function (d) {
      wanted.push({ itemId: str(d['Item ID']), quantity: qty(d['Quantity']) });
    });
  });

  var shortages = checkStockAvailable(wanted);
  if (!shortages.length) return;

  throw new Error(
    'Not enough stock: ' +
    shortages.map(function (s) {
      return s.itemName + ' has ' + s.available + ', this entry needs ' + s.requested;
    }).join('; ') +
    '. Enter the purchase or opening stock first, or reduce the quantity.'
  );
}

/**
 * Would this take a customer past their credit limit?
 *
 * A limit of zero means none was set, so nothing is enforced. The customer's
 * existing outstanding is read from their active invoices, and everything in
 * THIS submission for the same customer is counted together.
 */
function salesCheckCreditLimits_(prepared) {
  var addedByCustomer = {};
  var customerById = {};

  prepared.forEach(function (p) {
    var id = str(p.header['Customer ID']);
    addedByCustomer[id] = money((addedByCustomer[id] || 0) + num(p.header['Balance Amount']));
    customerById[id] = p.customer;
  });

  var ids = Object.keys(addedByCustomer).filter(function (id) {
    return num(customerById[id]['Credit Limit']) > 0 && addedByCustomer[id] > 0;
  });
  if (!ids.length) return;

  var outstanding = {};
  dbRead('Sales_Header').forEach(function (r) {
    if (normKey(r['Status']) === 'cancelled') return;
    var id = str(r['Customer ID']);
    if (addedByCustomer[id] === undefined) return;
    outstanding[id] = money((outstanding[id] || 0) + num(r['Balance Amount']));
  });

  ids.forEach(function (id) {
    var customer = customerById[id];
    var limit = money(customer['Credit Limit']);
    var already = money(outstanding[id] || 0);
    var after = money(already + addedByCustomer[id]);

    if (after > limit) {
      throw new Error(
        str(customer['Customer Name']) + ' would owe ' + after + ', past their credit limit of ' +
        limit + ' (' + already + ' is already outstanding). Take payment, raise the limit, or ' +
        'reduce this invoice.'
      );
    }
  });
}

/**
 * Refuses an invoice number this customer already has, and the same number
 * twice inside one submission. A blank invoice number may repeat: counter
 * sales often have none.
 */
function salesCheckInvoiceNumbers_(prepared) {
  var seen = {};

  prepared.forEach(function (p) {
    var invoice = normKey(p.header['Invoice Number']);
    if (!invoice) return;

    var combo = str(p.header['Customer ID']) + '::' + invoice;
    if (seen[combo]) {
      throw new Error(
        'Invoice ' + str(p.header['Invoice Number']) + ' is entered twice for ' +
        str(p.header['Customer Name']) + ' in this submission.'
      );
    }
    seen[combo] = true;
  });

  var existing = dbRead('Sales_Header');
  prepared.forEach(function (p) {
    var invoice = normKey(p.header['Invoice Number']);
    if (!invoice) return;
    var customerId = str(p.header['Customer ID']);

    for (var i = 0; i < existing.length; i++) {
      if (normKey(existing[i]['Status']) === 'cancelled') continue;
      if (str(existing[i]['Customer ID']) !== customerId) continue;
      if (normKey(existing[i]['Invoice Number']) !== invoice) continue;

      throw new Error(
        'Invoice ' + str(p.header['Invoice Number']) + ' for ' + str(p.header['Customer Name']) +
        ' is already entered as ' + str(existing[i]['Sales ID']) + '.'
      );
    }
  });
}

/* ---------------- save ---------------- */

/**
 * Saves one submission: one or more customers, each with its own invoice.
 *
 * payload: {
 *   idempotencyKey,
 *   customers: [{
 *     customerId, salesDate, invoiceNumber, invoiceDate, salesperson,
 *     additionalCharges, receivedAmount, remarks,
 *     lines: [{ itemId, quantity, rate, discountPercent, discountAmount,
 *               gstRate, description, remarks }]
 *   }]
 * }
 */
function salesSave(payload, session) {
  requirePermission_(session, 'SALES');

  var blocks = (payload && payload.customers) || [];
  if (!blocks.length) throw new Error('Nothing to save: no customer was given.');

  // Apps Script gives one request six minutes. A submission larger than these
  // caps would be cut off part way through writing, which is the one failure
  // worth preventing rather than reporting.
  if (blocks.length > LIMITS.maxSectionsPerBatch) {
    throw new Error(
      'Too many customers in one submission (' + blocks.length + '). ' +
      'Save at most ' + LIMITS.maxSectionsPerBatch + ' at a time.'
    );
  }
  blocks.forEach(function (b, i) {
    var count = ((b && b.lines) || []).length;
    if (count > LIMITS.maxLinesPerVendor) {
      throw new Error(
        'Customer ' + (i + 1) + ' has ' + count + ' lines. Split the invoice: at most ' +
        LIMITS.maxLinesPerVendor + ' lines per invoice in one submission.'
      );
    }
  });

  var key = str(payload.idempotencyKey);
  var guard = idempotencyBegin(key, 'Sales_Header');
  if (guard.status === 'DONE') {
    // This exact submission already went through. Return what it produced
    // rather than selling the same stock a second time.
    return guard.result;
  }
  if (guard.status === 'RETRY') {
    throw new Error(
      'An earlier attempt at this entry did not finish' +
      (guard.batchId ? ' (batch ' + guard.batchId + ')' : '') +
      '. Open the sales list and check what was saved before entering it again.'
    );
  }

  // Read the catalogue once, not once per line.
  var itemsById = {};
  dbRead('Item_Master').forEach(function (r) { itemsById[str(r['Item ID'])] = r; });

  var prepared = blocks.map(function (b) { return salesPrepare_(b, itemsById, session); });

  // Everything that can refuse this entry runs before a single row is written.
  salesCheckInvoiceNumbers_(prepared);
  salesCheckStock_(prepared);
  salesCheckCreditLimits_(prepared);

  var batchId = newBatchId();
  var saved = [];

  try {
    return withLock(function () {
      prepared.forEach(function (p) {
        var header = dbInsert('Sales_Header', (function () {
          var h = {};
          Object.keys(p.header).forEach(function (f) { h[f] = p.header[f]; });
          h['Batch ID'] = batchId;
          h['Idempotency Key'] = key;
          h['Created By'] = session.email;
          return h;
        })());

        var salesId = str(header['Sales ID']);

        var detailRows = p.details.map(function (d) {
          var row = {};
          Object.keys(d).forEach(function (f) { row[f] = d[f]; });
          row['Sales ID'] = salesId;
          row['Batch ID'] = batchId;
          return row;
        });
        var inserted = dbInsertMany('Sales_Details', detailRows);

        // Stock moves only once the paperwork is on the sheet.
        postMovements(inserted.map(function (d) {
          return {
            itemId:        str(d['Item ID']),
            itemCode:      str(d['Item Code']),
            itemName:      str(d['Item Name']),
            movementType:  'SALES',
            quantity:      qty(d['Quantity']),
            rate:          money(d['Rate']),
            txnDate:       p.header['Sales Date'],
            partyType:     'CUSTOMER',
            partyId:       str(p.header['Customer ID']),
            partyName:     str(p.header['Customer Name']),
            sourceDocType: 'Sales_Header',
            sourceDocId:   salesId,
            sourceLineId:  str(d['Line ID']),
            batchId:       batchId,
            remarks:       str(p.header['Invoice Number'])
          };
        }), session);

        audit(session.email, 'SALES_CREATE', 'Sales_Header', salesId, null, {
          customer: p.header['Customer Name'],
          invoice: p.header['Invoice Number'],
          lines: detailRows.length,
          grandTotal: p.header['Grand Total']
        }, 'api');

        saved.push({
          salesId: salesId,
          customerName: str(p.header['Customer Name']),
          invoiceNumber: str(p.header['Invoice Number']),
          lines: detailRows.length,
          grandTotal: money(p.header['Grand Total']),
          balance: money(p.header['Balance Amount']),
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

    // Sheets cannot roll the earlier invoices back, so say plainly what did
    // get saved instead of implying the whole submission failed.
    if (saved.length) {
      throw new Error(
        err.message + ' — but ' + saved.length + ' invoice(s) were already saved under batch ' +
        batchId + ': ' + saved.map(function (s) { return s.salesId; }).join(', ') +
        '. Check those before entering them again.'
      );
    }
    throw err;
  }
}

/* ---------------- read ---------------- */

/** A page of sales, newest first. */
function salesList(payload, session) {
  var search = normKey(payload.search);
  var status = normKey(payload.status);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);
  var customerId = str(payload.customerId);
  var paymentStatus = str(payload.paymentStatus);

  /* A sale is visible only when every one of its lines is stock this user may
     see. See allowedDocIds_ in Auth.gs for why it is all-or-nothing. */
  var visibleDocs = allowedDocIds_(session, 'Sales_Details', 'Sales ID');

  var rows = dbRead('Sales_Header').filter(function (r) {
    if (visibleDocs && !visibleDocs[str(r['Sales ID'])]) return false;
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;
    if (customerId && str(r['Customer ID']) !== customerId) return false;
    if (paymentStatus && paymentStatus !== 'all' && str(r['Payment Status']) !== paymentStatus) return false;

    var date = toIsoDate(r['Sales Date']);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r['Sales ID']).indexOf(search) !== -1 ||
           normKey(r['Customer Name']).indexOf(search) !== -1 ||
           normKey(r['Invoice Number']).indexOf(search) !== -1 ||
           normKey(r['Batch ID']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b['Sales Date'])).localeCompare(String(toIsoDate(a['Sales Date'])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(salesPublicHeader_);

  // Totals for the filtered set, not just this page, so the figure on screen
  // answers the question actually being asked.
  var active = rows.filter(function (r) { return normKey(r['Status']) !== 'cancelled'; });
  page.totals = {
    invoices: active.length,
    grandTotal: money(active.reduce(function (s, r) { return s + num(r['Grand Total']); }, 0)),
    received:   money(active.reduce(function (s, r) { return s + num(r['Received Amount']); }, 0)),
    balance:    money(active.reduce(function (s, r) { return s + num(r['Balance Amount']); }, 0))
  };
  return page;
}

function salesPublicHeader_(r) {
  return {
    id:            str(r['Sales ID']),
    batchId:       str(r['Batch ID']),
    customerId:    str(r['Customer ID']),
    customerName:  str(r['Customer Name']),
    salesDate:     toIsoDate(r['Sales Date']),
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
    received:      money(r['Received Amount']),
    balance:       money(r['Balance Amount']),
    salesperson:   str(r['Salesperson']),
    remarks:       str(r['Remarks']),
    status:        str(r['Status']) || 'Active',
    createdBy:     str(r['Created By']),
    createdAt:     str(r['Created At'])
  };
}

/** One sale with its lines. */
function salesGet(payload, session) {
  var id = str(payload.id);
  var header = dbFindById('Sales_Header', id);
  if (!header) throw new Error('Sale ' + id + ' was not found.');

  requireDocModule_(session, 'Sales_Details', 'Sales ID', id, 'Sale');

  var lines = dbFilter('Sales_Details', function (r) {
    return str(r['Sales ID']) === id;
  }).sort(function (a, b) { return num(a['Line No']) - num(b['Line No']); });

  return {
    header: salesPublicHeader_(header),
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
 * The lists the sales screen needs: active customers with their credit
 * standing, active items with their selling rate and stock on hand, and the
 * company's own state.
 *
 * Stock on hand travels with the item so the entry screen can warn about a
 * shortage while it is being typed, instead of only when the save is refused.
 */
function salesOptions(payload, session) {
  var outstanding = {};
  dbRead('Sales_Header').forEach(function (r) {
    if (normKey(r['Status']) === 'cancelled') return;
    var id = str(r['Customer ID']);
    outstanding[id] = money((outstanding[id] || 0) + num(r['Balance Amount']));
  });

  var customers = dbFilter('Customer_Master', function (r) {
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    var id = str(r['Customer ID']);
    return {
      id:          id,
      name:        str(r['Customer Name']),
      gstin:       str(r['GSTIN']),
      stateCode:   stateCode2_(r['State Code']),
      state:       str(r['State']),
      terms:       str(r['Payment Terms']),
      creditLimit: money(r['Credit Limit']),
      outstanding: money(outstanding[id] || 0)
    };
  }).sort(function (a, b) { return a.name.localeCompare(b.name); });

  var stockById = {};
  dbRead('Stock_Snapshot').forEach(function (r) {
    stockById[str(r['Item ID'])] = qty(r['Current Stock']);
  });

  var allowedItems = allowedItemIds_(session);

  var items = dbFilter('Item_Master', function (r) {
    if (allowedItems && !allowedItems[str(r['Item ID'])]) return false;
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    var id = str(r['Item ID']);
    return {
      id:       id,
      code:     str(r['Item Code']),
      name:     str(r['Item Name']),
      uom:      str(r['UOM']),
      gstRate:  num(r['GST Rate']),
      rate:     money(r['Sales Rate']),
      itemType: str(r['Item Type']),
      module:   itemTypeModule_(r['Item Type']),
      category: str(r['Category']),
      inStock:  num(stockById[id] || 0)
    };
  }).sort(function (a, b) { return a.code.localeCompare(b.code); });

  return {
    customers: customers,
    items: items,
    scope: {
      modules: sessionModules_(session),
      moduleLabels: sessionModuleLabels_(session),
      all: !allowedItems
    },
    gstRates: GST_RATES,
    allowNegativeStock: settingBool('ALLOW_NEGATIVE_STOCK', 'FALSE'),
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
 * Cancels a sale and puts its stock back.
 *
 * The ledger rows are marked Cancelled rather than deleted, so the history of
 * what was once recorded, and when it was undone, stays readable. Putting
 * stock back cannot take anything below zero, so there is nothing to refuse
 * here the way a cancelled purchase can be refused.
 */
function salesCancel(payload, session) {
  requirePermission_(session, 'SALES');
  requireDocModule_(session, 'Sales_Details', 'Sales ID', str((payload || {}).id), 'Sale');

  var id = str(payload.id);
  var reason = str(payload.reason);
  if (!reason) throw new Error('Give a reason for cancelling, so the record explains itself later.');

  var header = dbFindById('Sales_Header', id);
  if (!header) throw new Error('Sale ' + id + ' was not found.');
  if (normKey(header['Status']) === 'cancelled') {
    return { cancelled: false, alreadyCancelled: true, id: id };
  }

  // Same reason as a purchase: the return has already taken these goods out
  // once, and cancelling the sale would put them back a second time.
  assertNoActiveReturns_('SALES', id);

  assertNoActivePayments_('RECEIPT', id);

  if (money(header['Received Amount']) > 0) {
    throw new Error(
      'This invoice has ' + money(header['Received Amount']) + ' received against it. ' +
      'Record the refund first, so the money and the paperwork stay in step.'
    );
  }

  return withLock(function () {
    var movements = dbFilter('Stock_Ledger', function (r) {
      return str(r['Source Doc Type']) === 'Sales_Header' &&
             str(r['Source Doc ID']) === id &&
             normKey(r['Status']) === 'active';
    });

    movements.forEach(function (m) {
      dbUpdate('Stock_Ledger', str(m['Ledger ID']), {
        'Status': 'Cancelled',
        'Remarks': (str(m['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
      }, session.email);
    });

    dbUpdate('Sales_Header', id, {
      'Status': 'Cancelled',
      'Remarks': (str(header['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
    }, session.email);

    rebuildStockSnapshot();

    audit(session.email, 'SALES_CANCEL', 'Sales_Header', id,
          { status: str(header['Status']) || 'Active' },
          { status: 'Cancelled', reason: reason, movementsReversed: movements.length }, 'api');

    return { cancelled: true, id: id, movementsReversed: movements.length };
  });
}
