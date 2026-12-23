/**
 * Returns.gs — M4: purchase returns and sales returns.
 *
 * A return is always against ONE original document. There is no such thing
 * here as a standalone return: without an original line there is nothing to
 * say what was paid, what tax was charged, or how much is still returnable.
 *
 * Both kinds share this file because they differ in exactly three ways:
 *
 *                      purchase return          sales return
 *   goods go           back to the vendor       back from the customer
 *   stock              OUT  (can fail)          IN   (cannot fail)
 *   paperwork          debit note               credit note
 *
 * Three decisions worth stating, because each is a place a returns module
 * usually goes quietly wrong:
 *
 *   1. RATE AND GST COME FROM THE ORIGINAL LINE, never from the master and
 *      never re-typed. A return priced differently from the sale is not a
 *      return, it is a second transaction. The tax must match what was
 *      actually charged, or the debit/credit note will not reconcile.
 *
 *   2. THE TAX SPLIT IS READ OFF THE ORIGINAL DOCUMENT, not worked out again
 *      from the party's state. A customer's state may have been corrected in
 *      the master since the invoice; recomputing would produce CGST+SGST
 *      against an invoice that charged IGST.
 *
 *   3. THE DISCOUNT IS CARRIED PROPORTIONALLY. The original line's taxable
 *      value divided by its quantity gives the taxable value per unit that
 *      was actually agreed; the return uses that. So returning 2 of 10 units
 *      credits exactly a fifth of the line, discount included.
 *
 * Quantity is capped at the original quantity minus what has already been
 * returned on active returns, per original LINE, so part-returns can be made
 * one after another without ever exceeding the invoice.
 */

var RETURN_KINDS = {
  PURCHASE: {
    kind: 'PURCHASE',
    label: 'Purchase return',
    headerTab: 'Purchase_Return_Header',
    detailTab: 'Purchase_Return_Details',
    originTab: 'Purchase_Header',
    originDetailTab: 'Purchase_Details',
    originIdField: 'Original Purchase ID',
    originKeyField: 'Purchase ID',
    originDateField: 'Purchase Date',
    noteField: 'Debit Note Number',
    noteLabel: 'Debit note',
    partyIdField: 'Vendor ID',
    partyNameField: 'Vendor Name',
    partyType: 'VENDOR',
    movementType: 'PURCHASE_RETURN',
    direction: 'OUT'
  },
  SALES: {
    kind: 'SALES',
    label: 'Sales return',
    headerTab: 'Sales_Return_Header',
    detailTab: 'Sales_Return_Details',
    originTab: 'Sales_Header',
    originDetailTab: 'Sales_Details',
    originIdField: 'Original Sales ID',
    originKeyField: 'Sales ID',
    originDateField: 'Sales Date',
    noteField: 'Credit Note Number',
    noteLabel: 'Credit note',
    partyIdField: 'Customer ID',
    partyNameField: 'Customer Name',
    partyType: 'CUSTOMER',
    movementType: 'SALES_RETURN',
    direction: 'IN'
  }
};

/** Goods coming back from a customer are either resaleable or they are not. */
var RETURN_CONDITIONS = ['Good', 'Damaged'];

function returnKind_(value) {
  var spec = RETURN_KINDS[normKey(value).toUpperCase()];
  if (!spec) {
    throw new Error('Return kind must be PURCHASE or SALES, not "' + str(value) + '".');
  }
  return spec;
}

/* ---------------- how much is left to return ---------------- */

/**
 * Quantity already returned per original LINE, counting active returns only.
 * A cancelled return releases its quantity again, which is what makes
 * cancel-and-re-enter a safe way to fix a mistake.
 */
function returnedByLine_(spec) {
  var active = {};
  dbRead(spec.headerTab).forEach(function (h) {
    if (normKey(h['Status']) !== 'cancelled') active[str(h['Return ID'])] = true;
  });

  var byLine = {};
  dbRead(spec.detailTab).forEach(function (d) {
    if (!active[str(d['Return ID'])]) return;
    var lineId = str(d['Original Line ID']);
    byLine[lineId] = qty((byLine[lineId] || 0) + qty(d['Quantity']));
  });
  return byLine;
}

/**
 * The original document with, for every line, what is still returnable.
 * This is what the entry screen asks for before showing anything, and what
 * the save re-reads rather than trusting what came back from the browser.
 */
function returnOriginal_(spec, originalId) {
  var header = dbFindById(spec.originTab, originalId);
  if (!header) throw new Error(spec.originKeyField + ' ' + originalId + ' was not found.');
  if (normKey(header['Status']) === 'cancelled') {
    throw new Error(originalId + ' is cancelled, so there is nothing to return against it.');
  }

  var returned = returnedByLine_(spec);

  var lines = dbFilter(spec.originDetailTab, function (r) {
    return str(r[spec.originKeyField]) === originalId;
  }).sort(function (a, b) { return num(a['Line No']) - num(b['Line No']); });

  // The split charged on the original invoice, read off the document itself.
  var interState = money(header['IGST Amount']) > 0;

  return {
    header: header,
    interState: interState,
    lines: lines.map(function (d) {
      var original = qty(d['Quantity']);
      var already = qty(returned[str(d['Line ID'])] || 0);
      return {
        line: d,
        originalQuantity: original,
        returnedQuantity: already,
        returnable: qty(Math.max(0, original - already)),
        // What one unit of this line was actually worth after its discount.
        taxablePerUnit: original > 0 ? money(d['Taxable Value']) / original : 0
      };
    })
  };
}

/* ---------------- pricing one return line ---------------- */

function returnLine_(input, lineNo, resolved, interState) {
  var wanted = qty(input.quantity);
  if (wanted <= 0) {
    throw new Error(
      'Quantity must be more than zero on line ' + lineNo +
      ' (' + str(resolved.line['Item Name']) + ').'
    );
  }

  if (wanted > resolved.returnable) {
    throw new Error(
      str(resolved.line['Item Name']) + ': only ' + resolved.returnable + ' of ' +
      resolved.originalQuantity + ' can still be returned' +
      (resolved.returnedQuantity > 0
        ? ' (' + resolved.returnedQuantity + ' already returned)'
        : '') +
      ', not ' + wanted + '.'
    );
  }

  // Proportional to the original line, so a part return credits a fair share
  // of the discount rather than the undiscounted rate.
  var taxable = money(wanted * resolved.taxablePerUnit);
  var gstRate = num(resolved.line['GST Rate']);
  var tax = money(taxable * gstRate / 100);

  var cgst = 0, sgst = 0, igst = 0;
  if (interState) {
    igst = tax;
  } else {
    cgst = money(tax / 2);
    sgst = money(tax - cgst);     // the odd paisa goes to CGST, as on the sale
  }

  var condition = str(input.condition) || 'Good';
  if (RETURN_CONDITIONS.indexOf(condition) === -1) {
    throw new Error('Condition must be Good or Damaged on line ' + lineNo + '.');
  }

  return {
    'Line No':          lineNo,
    'Item ID':          str(resolved.line['Item ID']),
    'Item Code':        str(resolved.line['Item Code']),
    'Item Name':        str(resolved.line['Item Name']),
    'Original Line ID': str(resolved.line['Line ID']),
    'Quantity':         wanted,
    'UOM':              str(resolved.line['UOM']),
    'Rate':             money(resolved.line['Rate']),
    'Taxable Value':    taxable,
    'GST Rate':         gstRate,
    'Line Total':       money(taxable + tax),
    'Condition':        condition,
    'Reason':           str(input.reason),
    _cgst: cgst,
    _sgst: sgst,
    _igst: igst,
    _gross: money(wanted * money(resolved.line['Rate']))
  };
}

/* ---------------- save ---------------- */

/**
 * Records one return against one original document.
 *
 * payload: {
 *   idempotencyKey, kind: 'PURCHASE' | 'SALES',
 *   originalId, returnDate, noteNumber, reason, remarks,
 *   lines: [{ originalLineId, quantity, condition, reason }]
 * }
 */
function returnSave(payload, session) {
  requirePermission_(session, 'RETURN');

  /* A return moves stock, so it is checked the same way a purchase or a sale
     is: against the ORIGINAL document, because a return may only name lines
     that document already carries. If any of those lines is outside this
     user's modules, the original is not theirs to return against. */
  var kindForModule = returnKind_(payload && payload.kind);
  requireDocModule_(
    session, kindForModule.originDetailTab, kindForModule.originKeyField,
    str((payload || {}).originalId), kindForModule.originKeyField
  );

  var spec = returnKind_(payload && payload.kind);
  var originalId = str(payload.originalId);
  require_(originalId, 'Original ' + spec.originKeyField);

  var inputs = (payload.lines || []).filter(function (l) { return qty(l.quantity) > 0; });
  if (!inputs.length) {
    throw new Error('Nothing to return: no line has a quantity.');
  }
  if (inputs.length > LIMITS.maxLinesPerVendor) {
    throw new Error(
      'Too many lines in one return (' + inputs.length + '). ' +
      'Record at most ' + LIMITS.maxLinesPerVendor + ' at a time.'
    );
  }

  var reason = str(payload.reason);
  if (!reason) {
    throw new Error('Give a reason for the return, so the note explains itself later.');
  }

  var returnDate = toIsoDate(payload.returnDate) || today_();
  if (returnDate > today_()) throw new Error('Return date cannot be in the future.');

  var key = str(payload.idempotencyKey);
  var guard = idempotencyBegin(key, spec.headerTab);
  if (guard.status === 'DONE') return guard.result;
  if (guard.status === 'RETRY') {
    throw new Error(
      'An earlier attempt at this return did not finish' +
      (guard.batchId ? ' (batch ' + guard.batchId + ')' : '') +
      '. Open the returns list and check what was saved before entering it again.'
    );
  }

  try {
    // Read the original fresh. What the browser sent as returnable is a
    // courtesy for the person typing, never the figure that is trusted.
    var original = returnOriginal_(spec, originalId);

    if (returnDate < toIsoDate(original.header[spec.originDateField])) {
      throw new Error('The return date is before the original document\'s own date.');
    }

    var byLineId = {};
    original.lines.forEach(function (r) { byLineId[str(r.line['Line ID'])] = r; });

    var seen = {};
    var detailRows = inputs.map(function (input, i) {
      var lineId = str(input.originalLineId);
      require_(lineId, 'Original line on row ' + (i + 1));

      var resolved = byLineId[lineId];
      if (!resolved) {
        throw new Error('Line ' + lineId + ' does not belong to ' + originalId + '.');
      }
      if (seen[lineId]) {
        throw new Error(
          str(resolved.line['Item Name']) + ' appears twice in this return. ' +
          'Combine it into one line.'
        );
      }
      seen[lineId] = true;

      return returnLine_(input, i + 1, resolved, original.interState);
    });

    /* ---- the note's totals ---- */

    var gross = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
    detailRows.forEach(function (d) {
      gross   = money(gross + d._gross);
      taxable = money(taxable + d['Taxable Value']);
      cgst    = money(cgst + d._cgst);
      sgst    = money(sgst + d._sgst);
      igst    = money(igst + d._igst);
    });

    var grand = money(taxable + cgst + sgst + igst);

    /* ---- stock ---- */

    // A purchase return sends goods back out, so it can fail the same way a
    // sale can: the stock may already have gone. A sales return brings goods
    // in and cannot fail this way.
    if (spec.direction === 'OUT') {
      var shortages = checkStockAvailable(detailRows.map(function (d) {
        return { itemId: str(d['Item ID']), quantity: qty(d['Quantity']) };
      }));
      if (shortages.length) {
        throw new Error(
          'Not enough stock to send back: ' +
          shortages.map(function (s) {
            return s.itemName + ' has ' + s.available + ', this return needs ' + s.requested;
          }).join('; ') +
          '. The goods appear to have been sold or issued already.'
        );
      }
    }

    var batchId = newBatchId();

    return withLock(function () {
      var headerRecord = {
        'Batch ID':        batchId,
        'Return Date':     returnDate,
        'Sub Total':       gross,
        'Discount Amount': money(gross - taxable),
        'Taxable Amount':  taxable,
        'CGST Amount':     cgst,
        'SGST Amount':     sgst,
        'IGST Amount':     igst,
        'Grand Total':     grand,
        'Reason':          reason,
        'Remarks':         str(payload.remarks),
        'Status':          'Active',
        'Idempotency Key': key,
        'Created By':      session.email
      };
      headerRecord[spec.originIdField]  = originalId;
      headerRecord[spec.noteField]      = str(payload.noteNumber);
      headerRecord[spec.partyIdField]   = str(original.header[spec.partyIdField]);
      headerRecord[spec.partyNameField] = str(original.header[spec.partyNameField]);

      var header = dbInsert(spec.headerTab, headerRecord);
      var returnId = str(header['Return ID']);

      var inserted = dbInsertMany(spec.detailTab, detailRows.map(function (d) {
        var row = {};
        Object.keys(d).forEach(function (f) {
          if (f.charAt(0) !== '_') row[f] = d[f];
        });
        row['Return ID'] = returnId;
        row['Batch ID'] = batchId;
        return row;
      }));

      var party = {
        partyType: spec.partyType,
        partyId:   str(original.header[spec.partyIdField]),
        partyName: str(original.header[spec.partyNameField])
      };

      // Stock moves only once the note is on the sheet.
      postMovements(inserted.map(function (d) {
        return {
          itemId:        str(d['Item ID']),
          itemCode:      str(d['Item Code']),
          itemName:      str(d['Item Name']),
          movementType:  spec.movementType,
          quantity:      qty(d['Quantity']),
          rate:          money(d['Rate']),
          txnDate:       returnDate,
          partyType:     party.partyType,
          partyId:       party.partyId,
          partyName:     party.partyName,
          sourceDocType: spec.headerTab,
          sourceDocId:   returnId,
          sourceLineId:  str(d['Line ID']),
          batchId:       batchId,
          remarks:       reason
        };
      }), session);

      // Damaged goods come back in, then are written off. Both steps stay in
      // the ledger: the customer is credited for what they sent back, and
      // live stock never claims a damaged piece is sellable.
      var damaged = inserted.filter(function (d) { return str(d['Condition']) === 'Damaged'; });
      if (damaged.length) {
        postMovements(damaged.map(function (d) {
          return {
            itemId:        str(d['Item ID']),
            itemCode:      str(d['Item Code']),
            itemName:      str(d['Item Name']),
            movementType:  'DAMAGE',
            quantity:      qty(d['Quantity']),
            rate:          money(d['Rate']),
            txnDate:       returnDate,
            partyType:     party.partyType,
            partyId:       party.partyId,
            partyName:     party.partyName,
            sourceDocType: spec.headerTab,
            sourceDocId:   returnId,
            sourceLineId:  str(d['Line ID']),
            batchId:       batchId,
            remarks:       'Written off, returned damaged: ' + reason
          };
        }), session);
      }

      rebuildStockSnapshot();

      audit(session.email, 'RETURN_CREATE', spec.headerTab, returnId, null, {
        kind: spec.kind,
        original: originalId,
        party: party.partyName,
        lines: detailRows.length,
        grandTotal: grand,
        damagedWrittenOff: damaged.length
      }, 'api');

      var result = {
        returnId: returnId,
        batchId: batchId,
        kind: spec.kind,
        originalId: originalId,
        partyName: party.partyName,
        lines: detailRows.length,
        taxable: taxable,
        grandTotal: grand,
        interState: original.interState,
        damagedWrittenOff: damaged.length,
        noteLabel: spec.noteLabel
      };
      idempotencyComplete(key, batchId, result);
      return result;
    });

  } catch (err) {
    idempotencyFail(key, err && err.message);
    throw err;
  }
}

/* ---------------- read ---------------- */

/**
 * Candidate documents to return against, newest first, with how much of each
 * is still returnable. A document that is fully returned is still listed, and
 * marked, rather than hidden: someone looking for it should be told why it
 * cannot be used.
 */
function returnSearchOriginals(payload, session) {
  var spec = returnKind_(payload && payload.kind);
  var search = normKey(payload.search);

  var returned = returnedByLine_(spec);

  var detailsByDoc = {};
  dbRead(spec.originDetailTab).forEach(function (d) {
    var docId = str(d[spec.originKeyField]);
    (detailsByDoc[docId] = detailsByDoc[docId] || []).push(d);
  });

  var visibleDocs = allowedDocIds_(session, spec.originDetailTab, spec.originKeyField);

  var rows = dbRead(spec.originTab).filter(function (h) {
    if (visibleDocs && !visibleDocs[str(h[spec.originKeyField])]) return false;
    if (normKey(h['Status']) === 'cancelled') return false;
    if (!search) return true;
    return normKey(h[spec.originKeyField]).indexOf(search) !== -1 ||
           normKey(h[spec.partyNameField]).indexOf(search) !== -1 ||
           normKey(h['Invoice Number']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    return String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var documents = rows.slice(0, 50).map(function (h) {
    var docId = str(h[spec.originKeyField]);
    var lines = detailsByDoc[docId] || [];
    var open = 0;
    lines.forEach(function (d) {
      open += Math.max(0, qty(d['Quantity']) - qty(returned[str(d['Line ID'])] || 0));
    });
    return {
      id: docId,
      partyName: str(h[spec.partyNameField]),
      date: toIsoDate(h[spec.originDateField]),
      invoiceNumber: str(h['Invoice Number']),
      grandTotal: money(h['Grand Total']),
      lines: lines.length,
      returnableUnits: qty(open),
      fullyReturned: open <= 0
    };
  });

  return {
    kind: spec.kind,
    noteLabel: spec.noteLabel,
    documents: documents,
    matched: rows.length,
    scope: {
      modules: sessionModules_(session),
      moduleLabels: sessionModuleLabels_(session),
      all: !visibleDocs
    },
    today: today_()
  };
}

/** One original document, line by line, with what is still returnable. */
function returnGetOriginal(payload, session) {
  var spec = returnKind_(payload && payload.kind);

  requireDocModule_(
    session, spec.originDetailTab, spec.originKeyField,
    str(payload.originalId), spec.originKeyField
  );

  var original = returnOriginal_(spec, str(payload.originalId));
  var h = original.header;

  return {
    kind: spec.kind,
    noteLabel: spec.noteLabel,
    conditions: RETURN_CONDITIONS,
    header: {
      id:            str(h[spec.originKeyField]),
      partyId:       str(h[spec.partyIdField]),
      partyName:     str(h[spec.partyNameField]),
      date:          toIsoDate(h[spec.originDateField]),
      invoiceNumber: str(h['Invoice Number']),
      grandTotal:    money(h['Grand Total']),
      interState:    original.interState
    },
    lines: original.lines.map(function (r) {
      return {
        originalLineId:   str(r.line['Line ID']),
        lineNo:           num(r.line['Line No']),
        itemId:           str(r.line['Item ID']),
        itemCode:         str(r.line['Item Code']),
        itemName:         str(r.line['Item Name']),
        uom:              str(r.line['UOM']),
        rate:             money(r.line['Rate']),
        gstRate:          num(r.line['GST Rate']),
        originalQuantity: r.originalQuantity,
        returnedQuantity: r.returnedQuantity,
        returnable:       r.returnable,
        taxablePerUnit:   money(r.taxablePerUnit)
      };
    }),
    today: today_()
  };
}

/** A page of returns. Both kinds read through the same shape. */
function returnsList(payload, session) {
  var spec = returnKind_(payload && payload.kind);
  var search = normKey(payload.search);
  var status = normKey(payload.status);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);

  /* Visible only when every line of the note is stock this user may see. */
  var visibleDocs = allowedDocIds_(session, spec.detailTab, 'Return ID');

  var rows = dbRead(spec.headerTab).filter(function (r) {
    if (visibleDocs && !visibleDocs[str(r['Return ID'])]) return false;
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;

    var date = toIsoDate(r['Return Date']);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r['Return ID']).indexOf(search) !== -1 ||
           normKey(r[spec.partyNameField]).indexOf(search) !== -1 ||
           normKey(r[spec.originIdField]).indexOf(search) !== -1 ||
           normKey(r[spec.noteField]).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b['Return Date'])).localeCompare(String(toIsoDate(a['Return Date'])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(function (r) { return returnPublicHeader_(spec, r); });

  var active = rows.filter(function (r) { return normKey(r['Status']) !== 'cancelled'; });
  page.totals = {
    returns: active.length,
    taxable: money(active.reduce(function (s, r) { return s + num(r['Taxable Amount']); }, 0)),
    grandTotal: money(active.reduce(function (s, r) { return s + num(r['Grand Total']); }, 0))
  };
  page.kind = spec.kind;
  page.noteLabel = spec.noteLabel;
  page.scope = {
    modules: sessionModules_(session),
    moduleLabels: sessionModuleLabels_(session),
    all: !visibleDocs
  };
  return page;
}

function returnPublicHeader_(spec, r) {
  return {
    id:         str(r['Return ID']),
    kind:       spec.kind,
    batchId:    str(r['Batch ID']),
    partyId:    str(r[spec.partyIdField]),
    partyName:  str(r[spec.partyNameField]),
    returnDate: toIsoDate(r['Return Date']),
    originalId: str(r[spec.originIdField]),
    noteNumber: str(r[spec.noteField]),
    noteLabel:  spec.noteLabel,
    subTotal:   money(r['Sub Total']),
    discount:   money(r['Discount Amount']),
    taxable:    money(r['Taxable Amount']),
    cgst:       money(r['CGST Amount']),
    sgst:       money(r['SGST Amount']),
    igst:       money(r['IGST Amount']),
    grandTotal: money(r['Grand Total']),
    reason:     str(r['Reason']),
    remarks:    str(r['Remarks']),
    status:     str(r['Status']) || 'Active',
    createdBy:  str(r['Created By']),
    createdAt:  str(r['Created At'])
  };
}

/** One return with its lines. */
function returnGet(payload, session) {
  var spec = returnKind_(payload && payload.kind);
  var id = str(payload.id);

  var header = dbFindById(spec.headerTab, id);
  if (!header) throw new Error('Return ' + id + ' was not found.');

  requireDocModule_(session, spec.detailTab, 'Return ID', id, spec.label);

  var lines = dbFilter(spec.detailTab, function (r) {
    return str(r['Return ID']) === id;
  }).sort(function (a, b) { return num(a['Line No']) - num(b['Line No']); });

  return {
    header: returnPublicHeader_(spec, header),
    lines: lines.map(function (d) {
      return {
        lineId:         str(d['Line ID']),
        lineNo:         num(d['Line No']),
        itemId:         str(d['Item ID']),
        itemCode:       str(d['Item Code']),
        itemName:       str(d['Item Name']),
        originalLineId: str(d['Original Line ID']),
        quantity:       qty(d['Quantity']),
        uom:            str(d['UOM']),
        rate:           money(d['Rate']),
        taxable:        money(d['Taxable Value']),
        gstRate:        num(d['GST Rate']),
        lineTotal:      money(d['Line Total']),
        condition:      str(d['Condition']),
        reason:         str(d['Reason'])
      };
    })
  };
}

/* ---------------- cancel ---------------- */

/**
 * Cancels a return and undoes its stock movement, the damage write-off
 * included. The quantity becomes returnable again, which is how a mistyped
 * return is corrected: cancel it, then enter it properly.
 */
function returnCancel(payload, session) {
  requirePermission_(session, 'RETURN');

  var spec = returnKind_(payload && payload.kind);
  var id = str(payload.id);

  requireDocModule_(session, spec.detailTab, 'Return ID', id, spec.label);
  var reason = str(payload.reason);
  if (!reason) throw new Error('Give a reason for cancelling, so the record explains itself later.');

  var header = dbFindById(spec.headerTab, id);
  if (!header) throw new Error('Return ' + id + ' was not found.');
  if (normKey(header['Status']) === 'cancelled') {
    return { cancelled: false, alreadyCancelled: true, id: id };
  }

  // Undoing a sales return takes stock back OUT. If it has since been sold
  // again, saying so is better than quietly going negative.
  if (spec.direction === 'IN') {
    var lines = dbFilter(spec.detailTab, function (r) { return str(r['Return ID']) === id; });

    var wanted = {};
    lines.forEach(function (d) {
      // A damaged line was written off on the way in, so there is nothing in
      // stock to take back out for it.
      if (str(d['Condition']) === 'Damaged') return;
      var itemId = str(d['Item ID']);
      wanted[itemId] = qty((wanted[itemId] || 0) + qty(d['Quantity']));
    });

    var shortages = checkStockAvailable(Object.keys(wanted).map(function (itemId) {
      return { itemId: itemId, quantity: wanted[itemId] };
    }));
    if (shortages.length) {
      throw new Error(
        'Cancelling this return would take stock below zero: ' +
        shortages.map(function (s) {
          return s.itemName + ' has ' + s.available + ', undoing needs ' + s.requested;
        }).join('; ') +
        '. The returned goods appear to have been sold again.'
      );
    }
  }

  return withLock(function () {
    var movements = dbFilter('Stock_Ledger', function (r) {
      return str(r['Source Doc Type']) === spec.headerTab &&
             str(r['Source Doc ID']) === id &&
             normKey(r['Status']) === 'active';
    });

    movements.forEach(function (m) {
      dbUpdate('Stock_Ledger', str(m['Ledger ID']), {
        'Status': 'Cancelled',
        'Remarks': (str(m['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
      }, session.email);
    });

    dbUpdate(spec.headerTab, id, {
      'Status': 'Cancelled',
      'Remarks': (str(header['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
    }, session.email);

    rebuildStockSnapshot();

    audit(session.email, 'RETURN_CANCEL', spec.headerTab, id,
          { status: str(header['Status']) || 'Active' },
          { status: 'Cancelled', reason: reason, movementsReversed: movements.length }, 'api');

    return { cancelled: true, id: id, kind: spec.kind, movementsReversed: movements.length };
  });
}

/* ---------------- the guard the other modules need ---------------- */

/**
 * Refuses to let an original document be cancelled while an active return
 * stands against it.
 *
 * Without this, cancelling a purchase that had already been returned would
 * reverse the goods twice — once for the cancelled purchase, once for the
 * return — and live stock would be wrong by the returned quantity, with
 * nothing on the ledger to explain the gap. Purchase.gs and Sales.gs both
 * call this before they cancel anything.
 */
function assertNoActiveReturns_(kind, originalId) {
  var spec = returnKind_(kind);

  var blocking = dbFilter(spec.headerTab, function (r) {
    return str(r[spec.originIdField]) === originalId &&
           normKey(r['Status']) !== 'cancelled';
  });

  if (!blocking.length) return;

  throw new Error(
    originalId + ' has ' + blocking.length + ' active ' + spec.label.toLowerCase() +
    '(s) against it (' +
    blocking.map(function (r) { return str(r['Return ID']); }).join(', ') +
    '). Cancel the return first, otherwise the stock would be reversed twice.'
  );
}
