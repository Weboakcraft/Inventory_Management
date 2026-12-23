/**
 * Payments.gs — M6: payments to vendors and receipts from customers.
 *
 * Money out and money in are the same shape with the signs swapped, so they
 * share this file the way the two kinds of return share Returns.gs.
 *
 *                      payment                  receipt
 *   money              out, to a vendor         in, from a customer
 *   settles            purchases                sales
 *   header field       Paid Amount              Received Amount
 *
 * The one thing this module has to get right is HOW MUCH IS ACTUALLY OWED,
 * because three separate facts feed it and leaving any one out lets money be
 * paid twice:
 *
 *     payable = invoice total
 *             − what has already been settled
 *             − credit from active returns against that invoice
 *
 * That third term is the one usually missed. A debit note against a purchase
 * means fewer goods were kept, so less is owed; paying the full invoice after
 * returning a third of it overpays the vendor, and nothing in the sheet would
 * have said so. Payable is worked out LIVE from current rows every time, never
 * stored, so a return recorded tomorrow is reflected at once.
 *
 * Payable may go negative, when goods were returned after the invoice was
 * already settled. That is not an error: it means a refund is due the other
 * way. It is reported as such rather than hidden.
 *
 * About the two stored columns, so they are never misread:
 *
 *   'Paid Amount' / 'Received Amount'  running total settled against the
 *                                      invoice. This module moves it by the
 *                                      payment amount, up on save and down on
 *                                      cancel, so it never disagrees with the
 *                                      payment rows.
 *   'Balance Amount'                   invoice total minus that. It means one
 *                                      simple thing and is never stale.
 *                                      It is NOT the payable: returns are a
 *                                      separate fact, computed live.
 *
 * Money paid at the moment a purchase was entered has no payment row behind
 * it. That difference is derivable — settled minus the sum of payment rows —
 * and is reported as 'settledAtEntry' so the figures always reconcile instead
 * of appearing to disagree.
 */

var PAYMENT_MODES = ['Cash', 'Bank Transfer', 'Cheque', 'UPI', 'Card', 'Adjustment'];

var MONEY_KINDS = {
  PAYMENT: {
    kind: 'PAYMENT',
    label: 'Payment',
    plural: 'Payments',
    tab: 'Payments',
    keyField: 'Payment ID',
    dateField: 'Payment Date',
    partyIdField: 'Vendor ID',
    partyNameField: 'Vendor Name',
    partyTab: 'Vendor_Master',
    partyKeyField: 'Vendor ID',
    partyLabel: 'Vendor',
    againstField: 'Against Purchase ID',
    docTab: 'Purchase_Header',
    docKeyField: 'Purchase ID',
    docDateField: 'Purchase Date',
    docSettledField: 'Paid Amount',
    docLabel: 'Purchase',
    returnKind: 'PURCHASE',
    returnNote: 'debit note',
    direction: 'OUT',
    verb: 'paid'
  },
  RECEIPT: {
    kind: 'RECEIPT',
    label: 'Receipt',
    plural: 'Receipts',
    tab: 'Receipts',
    keyField: 'Receipt ID',
    dateField: 'Receipt Date',
    partyIdField: 'Customer ID',
    partyNameField: 'Customer Name',
    partyTab: 'Customer_Master',
    partyKeyField: 'Customer ID',
    partyLabel: 'Customer',
    againstField: 'Against Sales ID',
    docTab: 'Sales_Header',
    docKeyField: 'Sales ID',
    docDateField: 'Sales Date',
    docSettledField: 'Received Amount',
    docLabel: 'Sale',
    returnKind: 'SALES',
    returnNote: 'credit note',
    direction: 'IN',
    verb: 'received'
  }
};

function moneyKind_(value) {
  var spec = MONEY_KINDS[normKey(value).toUpperCase()];
  if (!spec) {
    throw new Error('Kind must be PAYMENT or RECEIPT, not "' + str(value) + '".');
  }
  return spec;
}

/* ---------------- what is owed ---------------- */

/**
 * Amount settled per document through payment rows, active rows only.
 * A cancelled payment stops counting, which is what makes cancel-and-re-enter
 * a safe way to fix a wrong amount.
 */
function settledByDocument_(spec) {
  var byDoc = {};
  dbRead(spec.tab).forEach(function (r) {
    if (normKey(r['Status']) === 'cancelled') return;
    var docId = str(r[spec.againstField]);
    if (!docId) return;            // on-account money, not tied to an invoice
    byDoc[docId] = money((byDoc[docId] || 0) + money(r['Amount']));
  });
  return byDoc;
}

/**
 * Credit per document from active returns: the debit or credit note total.
 * This is the term that decides whether a full-invoice payment is an overpay.
 */
function returnCreditByDocument_(returnKind) {
  var spec = RETURN_KINDS[returnKind];
  var byDoc = {};
  dbRead(spec.headerTab).forEach(function (r) {
    if (normKey(r['Status']) === 'cancelled') return;
    var docId = str(r[spec.originIdField]);
    if (!docId) return;
    byDoc[docId] = money((byDoc[docId] || 0) + money(r['Grand Total']));
  });
  return byDoc;
}

/**
 * The money position of one document. Everything here is computed from
 * current rows; nothing is read from a stored balance.
 */
function documentMoney_(spec, header, paidRows, returnCredit) {
  var docId = str(header[spec.docKeyField]);
  var grandTotal = money(header['Grand Total']);
  var settled = money(header[spec.docSettledField]);
  var credit = money(returnCredit[docId] || 0);
  var throughRows = money(paidRows[docId] || 0);

  return {
    id: docId,
    grandTotal: grandTotal,
    settled: settled,
    // Settled before this module existed, or at the moment of entry: the part
    // of the settled figure that no payment row accounts for.
    settledAtEntry: money(settled - throughRows),
    settledThroughRows: throughRows,
    returnCredit: credit,
    netDue: money(grandTotal - credit),
    payable: money(grandTotal - credit - settled),
    balance: money(grandTotal - settled)
  };
}

/** Unpaid / Partial / Paid, against the invoice total. See the file header. */
function paymentStatusFor_(grandTotal, settled) {
  if (settled <= 0) return 'Unpaid';
  return settled >= grandTotal ? 'Paid' : 'Partial';
}

/* ---------------- save ---------------- */

/**
 * Records money for one party, allocated across one or more of their
 * documents. Each allocation becomes its own row, because the Payments and
 * Receipts tabs hold one document per row; each row can then be cancelled on
 * its own without disturbing the rest.
 *
 * payload: {
 *   idempotencyKey, kind: 'PAYMENT' | 'RECEIPT',
 *   partyId, date, mode, referenceNumber, remarks,
 *   allocations: [{ documentId, amount, remarks }]
 * }
 */
  /* Money is the company's, not a department's. A payment to a vendor or a
     receipt from a customer settles an invoice as a whole and is not divisible
     into raw material and finished goods, so there is no honest department
     view of it. A user limited to one module is refused rather than shown a
     figure that belongs to neither department. */
function paymentSave(payload, session) {
  requireAllModules_(session, 'Recording payments and receipts');
  requirePermission_(session, 'PAYMENT');

  var spec = moneyKind_(payload && payload.kind);

  var partyId = str(payload.partyId);
  require_(partyId, spec.partyLabel);

  var party = dbFindById(spec.partyTab, partyId);
  if (!party) throw new Error(spec.partyLabel + ' ' + partyId + ' was not found.');
  if (normKey(party['Status']) !== 'active') {
    throw new Error(
      spec.partyLabel + ' ' + str(party[spec.partyNameField]) + ' is inactive, so no money can be ' +
      spec.verb + ' against them.'
    );
  }

  var mode = str(payload.mode);
  requireOneOf_(mode, PAYMENT_MODES, 'Payment Mode');

  var date = toIsoDate(payload.date) || today_();
  if (date > today_()) throw new Error(spec.label + ' date cannot be in the future.');

  var inputs = (payload.allocations || []).filter(function (a) { return money(a.amount) !== 0; });
  if (!inputs.length) {
    throw new Error('Nothing to record: no amount was put against any ' + spec.docLabel.toLowerCase() + '.');
  }
  if (inputs.length > LIMITS.maxSectionsPerBatch) {
    throw new Error(
      'Too many allocations in one entry (' + inputs.length + '). ' +
      'Record at most ' + LIMITS.maxSectionsPerBatch + ' at a time.'
    );
  }

  var key = str(payload.idempotencyKey);
  var guard = idempotencyBegin(key, spec.tab);
  if (guard.status === 'DONE') return guard.result;
  if (guard.status === 'RETRY') {
    throw new Error(
      'An earlier attempt at this ' + spec.label.toLowerCase() + ' did not finish' +
      (guard.batchId ? ' (batch ' + guard.batchId + ')' : '') +
      '. Open the ' + spec.plural.toLowerCase() + ' list and check what was saved before entering it again.'
    );
  }

  try {
    // Read the position fresh. Whatever the browser believed was payable is a
    // courtesy for the person typing, never the figure that is trusted.
    var paidRows = settledByDocument_(spec);
    var returnCredit = returnCreditByDocument_(spec.returnKind);

    var seen = {};
    var prepared = inputs.map(function (input, i) {
      var docId = str(input.documentId);
      require_(docId, spec.docLabel + ' on row ' + (i + 1));

      if (seen[docId]) {
        throw new Error(
          docId + ' appears twice in this ' + spec.label.toLowerCase() +
          '. Put the whole amount on one row.'
        );
      }
      seen[docId] = true;

      var header = dbFindById(spec.docTab, docId);
      if (!header) throw new Error(spec.docLabel + ' ' + docId + ' was not found.');
      if (normKey(header['Status']) === 'cancelled') {
        throw new Error(docId + ' is cancelled, so no money can be put against it.');
      }
      if (str(header[spec.partyIdField]) !== partyId) {
        throw new Error(
          docId + ' belongs to ' + str(header[spec.partyNameField]) + ', not ' +
          str(party[spec.partyNameField]) + '.'
        );
      }

      var amount = money(input.amount);
      if (amount <= 0) {
        throw new Error('Amount must be more than zero against ' + docId + '.');
      }

      var position = documentMoney_(spec, header, paidRows, returnCredit);

      if (position.payable <= 0) {
        throw new Error(
          docId + ' has nothing outstanding' +
          (position.returnCredit > 0
            ? ' once the ' + spec.returnNote + ' of ' + position.returnCredit + ' is allowed for'
            : '') +
          (position.payable < 0
            ? '. In fact ' + money(-position.payable) + ' is due back the other way.'
            : '.')
        );
      }

      if (amount > position.payable) {
        throw new Error(
          amount + ' is more than the ' + position.payable + ' outstanding on ' + docId +
          ' (invoice ' + position.grandTotal +
          (position.returnCredit > 0 ? ', less ' + spec.returnNote + ' ' + position.returnCredit : '') +
          (position.settled > 0 ? ', already ' + spec.verb + ' ' + position.settled : '') +
          ').'
        );
      }

      return { header: header, amount: amount, position: position, remarks: str(input.remarks) };
    });

    var total = 0;
    prepared.forEach(function (p) { total = money(total + p.amount); });

    var saved = [];

    return withLock(function () {
      prepared.forEach(function (p) {
        var docId = str(p.header[spec.docKeyField]);

        var record = {
          'Payment Mode':     mode,
          'Amount':           p.amount,
          'Reference Number': str(payload.referenceNumber),
          'Remarks':          p.remarks || str(payload.remarks),
          'Status':           'Active',
          'Created By':       session.email
        };
        record[spec.dateField] = date;
        record[spec.partyIdField] = partyId;
        record[spec.partyNameField] = str(party[spec.partyNameField]);
        record[spec.againstField] = docId;

        var row = dbInsert(spec.tab, record);
        var moneyId = str(row[spec.keyField]);

        // Move the invoice's settled figure by this amount, rather than
        // recomputing it from the payment rows: money settled at the time of
        // entry has no row behind it and must not be wiped.
        var settled = money(p.position.settled + p.amount);
        var changes = { 'Balance Amount': money(p.position.grandTotal - settled) };
        changes[spec.docSettledField] = settled;
        changes['Payment Status'] = paymentStatusFor_(p.position.grandTotal, settled);

        dbUpdate(spec.docTab, docId, changes, session.email);

        audit(session.email, spec.kind + '_CREATE', spec.tab, moneyId, null, {
          party: str(party[spec.partyNameField]),
          against: docId,
          amount: p.amount,
          mode: mode,
          settledNow: settled,
          stillPayable: money(p.position.payable - p.amount)
        }, 'api');

        saved.push({
          id: moneyId,
          documentId: docId,
          amount: p.amount,
          invoiceTotal: p.position.grandTotal,
          returnCredit: p.position.returnCredit,
          settled: settled,
          stillPayable: money(p.position.payable - p.amount),
          status: changes['Payment Status']
        });
      });

      var result = {
        kind: spec.kind,
        label: spec.label,
        partyId: partyId,
        partyName: str(party[spec.partyNameField]),
        date: date,
        mode: mode,
        total: total,
        count: saved.length,
        saved: saved
      };
      idempotencyComplete(key, '', result);
      return result;
    });

  } catch (err) {
    idempotencyFail(key, err && err.message);
    throw err;
  }
}

/* ---------------- read ---------------- */

/**
 * What one party still owes, or is owed, document by document.
 *
 * This is what the entry screen asks for. Every figure is worked out live, so
 * a return recorded a minute ago is already reflected.
 */
function paymentOutstanding(payload, session) {
  requireAllModules_(session, 'Outstanding balances');
  var spec = moneyKind_(payload && payload.kind);
  var partyId = str(payload.partyId);
  require_(partyId, spec.partyLabel);

  var party = dbFindById(spec.partyTab, partyId);
  if (!party) throw new Error(spec.partyLabel + ' ' + partyId + ' was not found.');

  var paidRows = settledByDocument_(spec);
  var returnCredit = returnCreditByDocument_(spec.returnKind);

  var positions = dbRead(spec.docTab).filter(function (h) {
    return str(h[spec.partyIdField]) === partyId && normKey(h['Status']) !== 'cancelled';
  }).map(function (h) {
    var p = documentMoney_(spec, h, paidRows, returnCredit);
    p.date = toIsoDate(h[spec.docDateField]);
    p.invoiceNumber = str(h['Invoice Number']);
    p.paymentStatus = str(h['Payment Status']);
    return p;
  });

  positions.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });

  var open = positions.filter(function (p) { return p.payable > 0; });
  var refunds = positions.filter(function (p) { return p.payable < 0; });

  return {
    kind: spec.kind,
    label: spec.label,
    partyLabel: spec.partyLabel,
    docLabel: spec.docLabel,
    returnNote: spec.returnNote,
    party: {
      id: partyId,
      name: str(party[spec.partyNameField]),
      gstin: str(party['GSTIN']),
      terms: str(party['Payment Terms'])
    },
    documents: positions,
    totals: {
      documents: positions.length,
      invoiced: money(positions.reduce(function (s, p) { return s + p.grandTotal; }, 0)),
      returnCredit: money(positions.reduce(function (s, p) { return s + p.returnCredit; }, 0)),
      settled: money(positions.reduce(function (s, p) { return s + p.settled; }, 0)),
      payable: money(open.reduce(function (s, p) { return s + p.payable; }, 0)),
      refundDue: money(refunds.reduce(function (s, p) { return s - p.payable; }, 0))
    },
    modes: PAYMENT_MODES,
    today: today_()
  };
}

/**
 * The parties with something outstanding, so the screen can open on a list of
 * who to pay rather than an empty search box.
 */
function paymentOptions(payload, session) {
  requireAllModules_(session, 'Payments and receipts');
  var spec = moneyKind_(payload && payload.kind);

  var paidRows = settledByDocument_(spec);
  var returnCredit = returnCreditByDocument_(spec.returnKind);

  var byParty = {};
  dbRead(spec.docTab).forEach(function (h) {
    if (normKey(h['Status']) === 'cancelled') return;
    var id = str(h[spec.partyIdField]);
    var p = documentMoney_(spec, h, paidRows, returnCredit);

    var acc = byParty[id] = byParty[id] || { payable: 0, refundDue: 0, openDocuments: 0 };
    if (p.payable > 0) { acc.payable = money(acc.payable + p.payable); acc.openDocuments += 1; }
    if (p.payable < 0) acc.refundDue = money(acc.refundDue - p.payable);
  });

  var parties = dbFilter(spec.partyTab, function (r) {
    return normKey(r['Status']) === 'active';
  }).map(function (r) {
    var id = str(r[spec.partyKeyField]);
    var acc = byParty[id] || { payable: 0, refundDue: 0, openDocuments: 0 };
    return {
      id: id,
      name: str(r[spec.partyNameField]),
      gstin: str(r['GSTIN']),
      terms: str(r['Payment Terms']),
      payable: acc.payable,
      refundDue: acc.refundDue,
      openDocuments: acc.openDocuments
    };
  }).sort(function (a, b) {
    if (b.payable !== a.payable) return b.payable - a.payable;   // who to settle first
    return a.name.localeCompare(b.name);
  });

  return {
    kind: spec.kind,
    label: spec.label,
    plural: spec.plural,
    partyLabel: spec.partyLabel,
    docLabel: spec.docLabel,
    parties: parties,
    modes: PAYMENT_MODES,
    totalPayable: money(parties.reduce(function (s, p) { return s + p.payable; }, 0)),
    totalRefundDue: money(parties.reduce(function (s, p) { return s + p.refundDue; }, 0)),
    today: today_()
  };
}

/** A page of payments or receipts, newest first. */
function paymentsList(payload, session) {
  requireAllModules_(session, 'Payments and receipts');
  var spec = moneyKind_(payload && payload.kind);
  var search = normKey(payload.search);
  var status = normKey(payload.status);
  var mode = str(payload.mode);
  var from = toIsoDate(payload.from);
  var to = toIsoDate(payload.to);
  var partyId = str(payload.partyId);

  var rows = dbRead(spec.tab).filter(function (r) {
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;
    if (mode && mode !== 'all' && str(r['Payment Mode']) !== mode) return false;
    if (partyId && str(r[spec.partyIdField]) !== partyId) return false;

    var date = toIsoDate(r[spec.dateField]);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r[spec.keyField]).indexOf(search) !== -1 ||
           normKey(r[spec.partyNameField]).indexOf(search) !== -1 ||
           normKey(r[spec.againstField]).indexOf(search) !== -1 ||
           normKey(r['Reference Number']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b[spec.dateField])).localeCompare(String(toIsoDate(a[spec.dateField])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload.page, payload.pageSize);
  page.rows = page.rows.map(function (r) { return paymentPublic_(spec, r); });

  var active = rows.filter(function (r) { return normKey(r['Status']) !== 'cancelled'; });
  var byMode = {};
  active.forEach(function (r) {
    var m = str(r['Payment Mode']) || 'Unknown';
    byMode[m] = money((byMode[m] || 0) + money(r['Amount']));
  });

  page.totals = {
    entries: active.length,
    amount: money(active.reduce(function (s, r) { return s + money(r['Amount']); }, 0)),
    byMode: Object.keys(byMode).sort().map(function (m) { return { mode: m, amount: byMode[m] }; })
  };
  page.kind = spec.kind;
  page.label = spec.label;
  return page;
}

function paymentPublic_(spec, r) {
  return {
    id:         str(r[spec.keyField]),
    kind:       spec.kind,
    label:      spec.label,
    partyId:    str(r[spec.partyIdField]),
    partyName:  str(r[spec.partyNameField]),
    date:       toIsoDate(r[spec.dateField]),
    mode:       str(r['Payment Mode']),
    amount:     money(r['Amount']),
    documentId: str(r[spec.againstField]),
    reference:  str(r['Reference Number']),
    documentUrl: str(r['Document File URL']),
    remarks:    str(r['Remarks']),
    status:     str(r['Status']) || 'Active',
    createdBy:  str(r['Created By']),
    createdAt:  str(r['Created At'])
  };
}

/**
 * One payment, with the current position of the invoice it settled, so the
 * detail view can show what it did rather than only what it was.
 */
function paymentGet(payload, session) {
  requireAllModules_(session, 'Payments and receipts');
  var spec = moneyKind_(payload && payload.kind);
  var id = str(payload.id);

  var row = dbFindById(spec.tab, id);
  if (!row) throw new Error(spec.label + ' ' + id + ' was not found.');

  var out = { entry: paymentPublic_(spec, row), document: null };

  var docId = str(row[spec.againstField]);
  if (docId) {
    var header = dbFindById(spec.docTab, docId);
    if (header) {
      var position = documentMoney_(spec, header,
        settledByDocument_(spec), returnCreditByDocument_(spec.returnKind));
      position.date = toIsoDate(header[spec.docDateField]);
      position.invoiceNumber = str(header['Invoice Number']);
      position.status = str(header['Status']) || 'Active';
      position.paymentStatus = str(header['Payment Status']);
      out.document = position;
    }
  }
  return out;
}

/* ---------------- cancel ---------------- */

/**
 * Cancels one payment row and takes its amount back off the invoice.
 *
 * The row stays, marked cancelled, so the history of what was once recorded
 * and when it was undone stays readable. The amount becomes payable again.
 */
function paymentCancel(payload, session) {
  requireAllModules_(session, 'Payments and receipts');
  requirePermission_(session, 'PAYMENT');

  var spec = moneyKind_(payload && payload.kind);
  var id = str(payload.id);
  var reason = str(payload.reason);
  if (!reason) throw new Error('Give a reason for cancelling, so the record explains itself later.');

  var row = dbFindById(spec.tab, id);
  if (!row) throw new Error(spec.label + ' ' + id + ' was not found.');
  if (normKey(row['Status']) === 'cancelled') {
    return { cancelled: false, alreadyCancelled: true, id: id };
  }

  var amount = money(row['Amount']);
  var docId = str(row[spec.againstField]);

  return withLock(function () {
    var updatedDocument = null;

    if (docId) {
      var header = dbFindById(spec.docTab, docId);
      if (header) {
        var settled = money(money(header[spec.docSettledField]) - amount);

        // Taking back more than the invoice says was settled would leave a
        // negative paid figure, which no later reading could make sense of.
        if (settled < 0) {
          throw new Error(
            'Cancelling this ' + spec.label.toLowerCase() + ' would leave ' + docId +
            ' showing ' + settled + ' ' + spec.verb + '. The invoice says only ' +
            money(header[spec.docSettledField]) + ' was ' + spec.verb +
            ', so something else has already been undone. Check that invoice first.'
          );
        }

        var grandTotal = money(header['Grand Total']);
        var changes = { 'Balance Amount': money(grandTotal - settled) };
        changes[spec.docSettledField] = settled;
        changes['Payment Status'] = paymentStatusFor_(grandTotal, settled);

        dbUpdate(spec.docTab, docId, changes, session.email);
        updatedDocument = { id: docId, settled: settled, status: changes['Payment Status'] };
      }
    }

    dbUpdate(spec.tab, id, {
      'Status': 'Cancelled',
      'Remarks': (str(row['Remarks']) + ' | cancelled: ' + reason).substring(0, 500)
    }, session.email);

    audit(session.email, spec.kind + '_CANCEL', spec.tab, id,
          { status: str(row['Status']) || 'Active', amount: amount },
          { status: 'Cancelled', reason: reason, document: updatedDocument }, 'api');

    return {
      cancelled: true,
      id: id,
      kind: spec.kind,
      amount: amount,
      document: updatedDocument
    };
  });
}

/* ---------------- the guard the other modules need ---------------- */

/**
 * Refuses to let a document be cancelled while money stands against it.
 *
 * Cancelling a purchase that has been paid leaves a payment row pointing at a
 * cancelled invoice: the money left the business and nothing accounts for it.
 * Purchase.gs and Sales.gs call this before they cancel anything. The fix is
 * the ordinary one — cancel the payment, then cancel the invoice.
 */
function assertNoActivePayments_(kind, documentId) {
  var spec = moneyKind_(kind);

  var blocking = dbFilter(spec.tab, function (r) {
    return str(r[spec.againstField]) === documentId &&
           normKey(r['Status']) !== 'cancelled';
  });

  if (!blocking.length) return;

  var total = 0;
  blocking.forEach(function (r) { total = money(total + money(r['Amount'])); });

  throw new Error(
    documentId + ' has ' + total + ' ' + spec.verb + ' against it across ' +
    blocking.length + ' ' + spec.label.toLowerCase() + '(s) (' +
    blocking.map(function (r) { return str(r[spec.keyField]); }).join(', ') +
    '). Cancel those first, so the money and the paperwork stay in step.'
  );
}
