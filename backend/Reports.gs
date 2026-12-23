/**
 * Reports.gs — M7: the reports.
 *
 * Nothing in this file writes. Every figure is derived, on request, from the
 * rows that are in the sheet at that moment, so a report cannot go stale and
 * cannot disagree with the screen the number came from.
 *
 * Six reports:
 *
 *   summary          one period, what was bought, sold, returned and settled
 *   gst              slab-wise outward and inward tax, and the net position
 *   ageing           invoice-wise receivables or payables, in age buckets
 *   stockValuation   what the stock on hand is worth
 *   itemMovement     opening, in, out and closing for a period
 *   profitability    revenue against cost of goods, per item
 *
 * A report is only worth having if it is right, so the traps that make
 * reports like these quietly wrong are handled here rather than ignored:
 *
 *   1. RETURNS REDUCE, THEY DO NOT ADD.
 *      A sales return is negative outward supply; a debit note is negative
 *      input credit. Summed the wrong way round, a month with heavy returns
 *      reads as a record month. Documents and returns are therefore kept
 *      apart in every report, with the net shown as its own line, so the
 *      direction is visible rather than assumed.
 *
 *   2. NOT EVERYTHING IN A GRAND TOTAL IS TAXABLE.
 *      Additional charges are added after tax, and the invoice is rounded to
 *      the rupee. So taxable + tax never equals the grand total, and a GST
 *      report that quietly makes them match is hiding one or the other. Both
 *      are reported, and the difference is reconciled explicitly.
 *
 *   3. WHAT IS OWED NEEDS THREE TERMS, NOT TWO.
 *      payable = invoice − settled − credit from active returns.
 *      This is the same formula Payments.gs uses, for the same reason: an
 *      invoice that has had goods returned against it owes less. Ageing that
 *      skips the third term chases money that is not due.
 *
 *   4. "AS ON" MUST MEAN AS ON.
 *      The invoice's own 'Paid Amount' is a running total as of now, not as
 *      of a past date, so ageing for an earlier date cannot use it directly.
 *      Money settled by a payment row is dated, and money settled at the
 *      moment of entry is dated with the invoice. Both are counted only when
 *      their date falls on or before the as-on date.
 *
 *   5. STOCK CAN HAVE NO COST.
 *      The weighted average rate is built from purchases and opening stock
 *      only. An item that arrived by adjustment or production has a rate of
 *      zero, so it values at nothing. Valuing it at nothing and saying
 *      nothing would understate the stock; the quantity that carries no rate
 *      is reported separately instead.
 *
 *   6. THE LEDGER RECORDS THE SELLING RATE ON A SALE, NOT THE COST.
 *      So the profitability report cannot read cost off the ledger. It uses
 *      the weighted average rate, which is a lifetime average and not the
 *      cost at the moment of each sale. That is stated in the payload and on
 *      screen rather than left for the reader to assume.
 */

/* ---------------- the period ---------------- */

/** '2026-27' -> '2026-04-01'. The Indian financial year starts in April. */
function fyStart_(fy) {
  var m = /^(\d{4})/.exec(str(fy));
  return (m ? m[1] : String(new Date().getFullYear())) + '-04-01';
}

/** '2026-27' -> '2027-03-31'. */
function fyEnd_(fy) {
  var m = /^(\d{4})/.exec(str(fy));
  var start = m ? Number(m[1]) : new Date().getFullYear();
  return (start + 1) + '-03-31';
}

/**
 * Reads the period out of a payload.
 *
 * Defaults to the financial year so far, which is what a report is almost
 * always wanted for. A date that cannot be read is refused rather than
 * silently replaced by the default — a report over the wrong period looks
 * exactly like a report over the right one.
 */
function reportPeriod_(payload) {
  var p = payload || {};
  var fy = str(setting('FINANCIAL_YEAR', '')) || currentFinancialYear();

  var from = toIsoDate(p.from);
  if (str(p.from) && !from) throw new Error('From date is not a date we can read: "' + str(p.from) + '".');
  var to = toIsoDate(p.to);
  if (str(p.to) && !to) throw new Error('To date is not a date we can read: "' + str(p.to) + '".');

  if (!from) from = fyStart_(fy);
  if (!to) to = today_();

  if (from > to) {
    throw new Error('The period ends before it starts: ' + from + ' to ' + to + '.');
  }

  return {
    from: from,
    to: to,
    financialYear: fy,
    fyFrom: fyStart_(fy),
    fyTo: fyEnd_(fy),
    today: today_()
  };
}

/** Whole days from one date to another. Negative when the first is later. */
function daysBetween_(fromIso, toIso) {
  var a = new Date(fromIso + 'T00:00:00');
  var b = new Date(toIso + 'T00:00:00');
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function isActive_(row) {
  return normKey(row['Status']) !== 'cancelled';
}

/* ---------------- document totals ---------------- */

/**
 * Adds up the headers of one tab over a period.
 *
 * 'Additional Charges' and 'Round Off' only exist on purchase and sales
 * invoices; the return tabs have no such columns, so they read as zero, which
 * is the truth for a credit or debit note rather than a gap.
 */
function docTotals_(tab, dateField, from, to) {
  var out = {
    count: 0, subTotal: 0, discount: 0, taxable: 0,
    cgst: 0, sgst: 0, igst: 0, tax: 0,
    additional: 0, roundOff: 0, grandTotal: 0,
    firstDate: '', lastDate: ''
  };

  dbRead(tab).forEach(function (r) {
    if (!isActive_(r)) return;
    var d = toIsoDate(r[dateField]);
    if (!d || d < from || d > to) return;

    out.count += 1;
    out.subTotal   = money(out.subTotal + num(r['Sub Total']));
    out.discount   = money(out.discount + num(r['Discount Amount']));
    out.taxable    = money(out.taxable + num(r['Taxable Amount']));
    out.cgst       = money(out.cgst + num(r['CGST Amount']));
    out.sgst       = money(out.sgst + num(r['SGST Amount']));
    out.igst       = money(out.igst + num(r['IGST Amount']));
    out.additional = money(out.additional + num(r['Additional Charges']));
    out.roundOff   = money(out.roundOff + num(r['Round Off']));
    out.grandTotal = money(out.grandTotal + num(r['Grand Total']));

    if (!out.firstDate || d < out.firstDate) out.firstDate = d;
    if (!out.lastDate || d > out.lastDate) out.lastDate = d;
  });

  out.tax = money(out.cgst + out.sgst + out.igst);
  return out;
}

/** Adds up payment or receipt rows over a period, by mode as well as in total. */
function moneyTotals_(spec, from, to) {
  var out = { count: 0, amount: 0, allocated: 0, onAccount: 0, byMode: {} };

  dbRead(spec.tab).forEach(function (r) {
    if (!isActive_(r)) return;
    var d = toIsoDate(r[spec.dateField]);
    if (!d || d < from || d > to) return;

    var amount = money(r['Amount']);
    var mode = str(r['Payment Mode']) || 'Unspecified';

    out.count += 1;
    out.amount = money(out.amount + amount);
    if (str(r[spec.againstField])) out.allocated = money(out.allocated + amount);
    else out.onAccount = money(out.onAccount + amount);
    out.byMode[mode] = money((out.byMode[mode] || 0) + amount);
  });

  out.modes = Object.keys(out.byMode).map(function (m) {
    return { mode: m, amount: out.byMode[m] };
  }).sort(function (a, b) { return b.amount - a.amount; });

  return out;
}

/* ---------------- 1. the period summary ---------------- */

/**
 * One period, at a glance: what was bought, sold, returned and settled.
 *
 * The net figures are the ones to read. Gross purchases and gross sales are
 * shown beside them so the size of the returns is visible, not buried.
 */
function reportSummary(payload, session) {
  requirePermission_(session, 'REPORT');
  /* Turnover and tax for the business as a whole. A department's share of it
     cannot be worked out from these books - an invoice is settled whole - so a
     user limited to one module is refused rather than shown a figure that
     describes neither department. The item reports below ARE scoped, and are
     what a department head should read. */
  requireAllModules_(session, 'The period summary');
  var period = reportPeriod_(payload);

  var purchases       = docTotals_('Purchase_Header', 'Purchase Date', period.from, period.to);
  var sales           = docTotals_('Sales_Header', 'Sales Date', period.from, period.to);
  var purchaseReturns = docTotals_('Purchase_Return_Header', 'Return Date', period.from, period.to);
  var salesReturns    = docTotals_('Sales_Return_Header', 'Return Date', period.from, period.to);

  var payments = moneyTotals_(MONEY_KINDS.PAYMENT, period.from, period.to);
  var receipts = moneyTotals_(MONEY_KINDS.RECEIPT, period.from, period.to);

  // Returns reduce. See note 1 in the file header.
  var inwardTax  = money(purchases.tax - purchaseReturns.tax);
  var outwardTax = money(sales.tax - salesReturns.tax);
  var netTax     = money(outwardTax - inwardTax);

  return {
    period: period,
    purchases: purchases,
    sales: sales,
    purchaseReturns: purchaseReturns,
    salesReturns: salesReturns,
    payments: payments,
    receipts: receipts,
    net: {
      purchaseTaxable: money(purchases.taxable - purchaseReturns.taxable),
      purchaseValue:   money(purchases.grandTotal - purchaseReturns.grandTotal),
      salesTaxable:    money(sales.taxable - salesReturns.taxable),
      salesValue:      money(sales.grandTotal - salesReturns.grandTotal)
    },
    tax: {
      inward: inwardTax,
      outward: outwardTax,
      net: netTax,
      direction: netTax >= 0 ? 'PAYABLE' : 'CREDIT',
      note: 'Outward tax less input credit on inward supplies. An indication ' +
            'from these books only, not a filed return.'
    },
    notes: [
      'Returns are subtracted. The net figures are the ones to read; the gross ' +
      'ones are beside them so the size of the returns is visible.',
      'Additional charges are not taxable and the invoice is rounded to the ' +
      'rupee, so the grand total is taxable plus tax plus charges plus round off.',
      'Cancelled invoices and cancelled notes are left out entirely.',
      'Every figure here is worked out from the sheet when the report is asked ' +
      'for. None of it is stored, so none of it can go stale.'
    ]
  };
}

/* ---------------- 2. the GST summary ---------------- */

function gstBucket_() {
  return { bySlab: {}, totals: { taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, lines: 0 }, documents: 0 };
}

function gstAdd_(bucket, gstRate, taxable, cgst, sgst, igst) {
  var key = String(num(gstRate));
  var slab = bucket.bySlab[key];
  if (!slab) {
    slab = bucket.bySlab[key] = { gstRate: num(gstRate), taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, lines: 0 };
  }

  slab.taxable = money(slab.taxable + taxable);
  slab.cgst = money(slab.cgst + cgst);
  slab.sgst = money(slab.sgst + sgst);
  slab.igst = money(slab.igst + igst);
  slab.tax = money(slab.cgst + slab.sgst + slab.igst);
  slab.lines += 1;

  var t = bucket.totals;
  t.taxable = money(t.taxable + taxable);
  t.cgst = money(t.cgst + cgst);
  t.sgst = money(t.sgst + sgst);
  t.igst = money(t.igst + igst);
  t.tax = money(t.cgst + t.sgst + t.igst);
  t.lines += 1;
}

/** Slabs as a list, lowest rate first, so 0% leads and 28% trails. */
function gstSlabList_(bucket) {
  return Object.keys(bucket.bySlab).map(function (k) { return bucket.bySlab[k]; })
    .sort(function (a, b) { return a.gstRate - b.gstRate; });
}

/** Document slabs minus return slabs, rate by rate. A slab may go negative. */
function gstNetSlabs_(docs, returns) {
  var rates = {};
  Object.keys(docs.bySlab).forEach(function (k) { rates[k] = true; });
  Object.keys(returns.bySlab).forEach(function (k) { rates[k] = true; });

  var empty = { taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };

  return Object.keys(rates).map(function (k) {
    var d = docs.bySlab[k] || empty;
    var r = returns.bySlab[k] || empty;
    var cgst = money(d.cgst - r.cgst);
    var sgst = money(d.sgst - r.sgst);
    var igst = money(d.igst - r.igst);
    return {
      gstRate: num(k),
      taxable: money(d.taxable - r.taxable),
      cgst: cgst, sgst: sgst, igst: igst,
      tax: money(cgst + sgst + igst)
    };
  }).sort(function (a, b) { return a.gstRate - b.gstRate; });
}

/**
 * The headers of one tab that count for this period, by id.
 * interState is read off the header's own IGST, the same test Returns.gs uses.
 */
function eligibleHeaders_(tab, keyField, dateField, from, to) {
  var index = {};
  var count = 0;
  dbRead(tab).forEach(function (r) {
    if (!isActive_(r)) return;
    var d = toIsoDate(r[dateField]);
    if (!d || d < from || d > to) return;
    index[str(r[keyField])] = { row: r, date: d, interState: money(r['IGST Amount']) > 0 };
    count += 1;
  });
  return { index: index, count: count };
}

/**
 * Slabs from purchase or sales detail lines, which carry their own tax split.
 */
function gstFromInvoiceLines_(detailTab, linkField, headers) {
  var bucket = gstBucket_();
  var seen = {};

  dbRead(detailTab).forEach(function (d) {
    var docId = str(d[linkField]);
    if (!headers.index[docId]) return;
    gstAdd_(bucket, d['GST Rate'], money(d['Taxable Value']),
            money(d['CGST Amount']), money(d['SGST Amount']), money(d['IGST Amount']));
    if (!seen[docId]) { seen[docId] = true; bucket.documents += 1; }
  });

  return bucket;
}

/**
 * Slabs from return detail lines, which carry the rate and the taxable value
 * but not the split — the note's header holds that. The tax is rebuilt the
 * same way Returns.gs built it, odd paisa to CGST included, so the report and
 * the note agree to the paisa instead of drifting apart.
 */
function gstFromReturnLines_(detailTab, headers) {
  var bucket = gstBucket_();
  var seen = {};

  dbRead(detailTab).forEach(function (d) {
    var docId = str(d['Return ID']);
    var head = headers.index[docId];
    if (!head) return;

    var taxable = money(d['Taxable Value']);
    var tax = money(taxable * num(d['GST Rate']) / 100);
    var cgst = 0, sgst = 0, igst = 0;
    if (head.interState) {
      igst = tax;
    } else {
      cgst = money(tax / 2);
      sgst = money(tax - cgst);
    }

    gstAdd_(bucket, d['GST Rate'], taxable, cgst, sgst, igst);
    if (!seen[docId]) { seen[docId] = true; bucket.documents += 1; }
  });

  return bucket;
}

/**
 * How the lines add up against the headers they belong to.
 *
 * These are two independent paths to the same money, and they are meant to
 * agree on the taxable value and the tax. Where they do not, the report says
 * so and by how much rather than presenting one of them as the truth. The
 * grand total is expected NOT to match: additional charges sit outside the
 * tax, and the invoice is rounded to the rupee.
 */
function gstReconcile_(headerTotals, lineBucket) {
  var lines = lineBucket.totals;
  return {
    headerTaxable: headerTotals.taxable,
    lineTaxable: lines.taxable,
    taxableDifference: money(headerTotals.taxable - lines.taxable),
    headerTax: headerTotals.tax,
    lineTax: lines.tax,
    taxDifference: money(headerTotals.tax - lines.tax),
    additionalCharges: headerTotals.additional,
    roundOff: headerTotals.roundOff,
    grandTotal: headerTotals.grandTotal,
    // What the grand total is made of, so the gap is arithmetic and not a mystery.
    grandTotalCheck: money(headerTotals.taxable + headerTotals.tax +
                           headerTotals.additional + headerTotals.roundOff),
    agrees: money(headerTotals.taxable - lines.taxable) === 0 &&
            money(headerTotals.tax - lines.tax) === 0
  };
}

/**
 * Slab-wise GST for a period: outward (sales, less sales returns) and inward
 * (purchases, less debit notes), and the net position between them.
 */
function reportGst(payload, session) {
  requirePermission_(session, 'REPORT');
  requireAllModules_(session, 'The GST summary');
  var period = reportPeriod_(payload);

  var salesHeads    = eligibleHeaders_('Sales_Header', 'Sales ID', 'Sales Date', period.from, period.to);
  var purchaseHeads = eligibleHeaders_('Purchase_Header', 'Purchase ID', 'Purchase Date', period.from, period.to);
  var srHeads       = eligibleHeaders_('Sales_Return_Header', 'Return ID', 'Return Date', period.from, period.to);
  var prHeads       = eligibleHeaders_('Purchase_Return_Header', 'Return ID', 'Return Date', period.from, period.to);

  var salesLines    = gstFromInvoiceLines_('Sales_Details', 'Sales ID', salesHeads);
  var purchaseLines = gstFromInvoiceLines_('Purchase_Details', 'Purchase ID', purchaseHeads);
  var srLines       = gstFromReturnLines_('Sales_Return_Details', srHeads);
  var prLines       = gstFromReturnLines_('Purchase_Return_Details', prHeads);

  var salesTotals    = docTotals_('Sales_Header', 'Sales Date', period.from, period.to);
  var purchaseTotals = docTotals_('Purchase_Header', 'Purchase Date', period.from, period.to);
  var srTotals       = docTotals_('Sales_Return_Header', 'Return Date', period.from, period.to);
  var prTotals       = docTotals_('Purchase_Return_Header', 'Return Date', period.from, period.to);

  var outwardNet = gstNetSlabs_(salesLines, srLines);
  var inwardNet  = gstNetSlabs_(purchaseLines, prLines);

  var sumNet = function (slabs) {
    var t = { taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };
    slabs.forEach(function (s) {
      t.taxable = money(t.taxable + s.taxable);
      t.cgst = money(t.cgst + s.cgst);
      t.sgst = money(t.sgst + s.sgst);
      t.igst = money(t.igst + s.igst);
    });
    t.tax = money(t.cgst + t.sgst + t.igst);
    return t;
  };

  var outwardTotals = sumNet(outwardNet);
  var inwardTotals  = sumNet(inwardNet);

  var netCgst = money(outwardTotals.cgst - inwardTotals.cgst);
  var netSgst = money(outwardTotals.sgst - inwardTotals.sgst);
  var netIgst = money(outwardTotals.igst - inwardTotals.igst);
  var netTax  = money(netCgst + netSgst + netIgst);

  return {
    period: period,
    outward: {
      label: 'Outward supplies',
      documents: { slabs: gstSlabList_(salesLines), totals: salesLines.totals, count: salesHeads.count },
      returns:   { slabs: gstSlabList_(srLines), totals: srLines.totals, count: srHeads.count,
                   label: 'Credit notes' },
      net: { slabs: outwardNet, totals: outwardTotals },
      reconciliation: {
        documents: gstReconcile_(salesTotals, salesLines),
        returns: gstReconcile_(srTotals, srLines)
      }
    },
    inward: {
      label: 'Inward supplies',
      documents: { slabs: gstSlabList_(purchaseLines), totals: purchaseLines.totals, count: purchaseHeads.count },
      returns:   { slabs: gstSlabList_(prLines), totals: prLines.totals, count: prHeads.count,
                   label: 'Debit notes' },
      net: { slabs: inwardNet, totals: inwardTotals },
      reconciliation: {
        documents: gstReconcile_(purchaseTotals, purchaseLines),
        returns: gstReconcile_(prTotals, prLines)
      }
    },
    net: {
      cgst: netCgst, sgst: netSgst, igst: netIgst, tax: netTax,
      direction: netTax >= 0 ? 'PAYABLE' : 'CREDIT'
    },
    notes: [
      'Returns are subtracted. A slab can be negative when a period has more ' +
      'returned than sold in that slab.',
      'Additional charges are not taxable and the invoice is rounded to the ' +
      'rupee, so taxable plus tax does not equal the grand total. The ' +
      'reconciliation shows both.',
      'Worked from these books only. It is not a filed return and does not ' +
      'know about anything entered elsewhere.'
    ]
  };
}

/* ---------------- 3. ageing ---------------- */

var AGEING_BUCKETS = [
  { label: '0–30 days',     min: 0,  max: 30 },
  { label: '31–60 days',    min: 31, max: 60 },
  { label: '61–90 days',    min: 61, max: 90 },
  { label: 'Over 90 days',  min: 91, max: null }
];

var AGEING_KINDS = {
  RECEIVABLE: { kind: 'RECEIVABLE', moneyKind: 'RECEIPT', label: 'Receivables',
                blurb: 'Money customers still owe' },
  PAYABLE:    { kind: 'PAYABLE',    moneyKind: 'PAYMENT', label: 'Payables',
                blurb: 'Money still owed to vendors' }
};

function ageingKind_(value) {
  var spec = AGEING_KINDS[normKey(value).toUpperCase()];
  if (!spec) {
    throw new Error('Kind must be RECEIVABLE or PAYABLE, not "' + str(value) + '".');
  }
  return spec;
}

function bucketFor_(days) {
  for (var i = 0; i < AGEING_BUCKETS.length; i += 1) {
    var b = AGEING_BUCKETS[i];
    if (days >= b.min && (b.max === null || days <= b.max)) return b.label;
  }
  // A document dated after the as-on date is excluded before this is reached.
  return AGEING_BUCKETS[0].label;
}

/**
 * Settled per document through payment rows dated on or before asOn.
 * A cancelled row stops counting, which is what makes cancel-and-re-enter a
 * safe way to fix a wrong amount.
 */
function settledByDocumentAsOn_(spec, asOn) {
  var byDoc = {};
  var all = {};
  var onAccountByParty = {};

  dbRead(spec.tab).forEach(function (r) {
    if (!isActive_(r)) return;
    var amount = money(r['Amount']);
    var docId = str(r[spec.againstField]);
    var d = toIsoDate(r[spec.dateField]);

    // The whole-life figure, needed to work out what was settled at entry.
    if (docId) all[docId] = money((all[docId] || 0) + amount);

    if (!d || d > asOn) return;
    if (docId) {
      byDoc[docId] = money((byDoc[docId] || 0) + amount);
    } else {
      var partyId = str(r[spec.partyIdField]);
      onAccountByParty[partyId] = money((onAccountByParty[partyId] || 0) + amount);
    }
  });

  return { asOn: byDoc, allTime: all, onAccountByParty: onAccountByParty };
}

/** Return credit per document from notes dated on or before asOn. */
function returnCreditByDocumentAsOn_(returnKind, asOn) {
  var spec = RETURN_KINDS[returnKind];
  var byDoc = {};
  dbRead(spec.headerTab).forEach(function (r) {
    if (!isActive_(r)) return;
    var docId = str(r[spec.originIdField]);
    if (!docId) return;
    var d = toIsoDate(r['Return Date']);
    if (!d || d > asOn) return;
    byDoc[docId] = money((byDoc[docId] || 0) + money(r['Grand Total']));
  });
  return byDoc;
}

/**
 * Invoice-wise outstanding, in age buckets, as on a date.
 *
 * payload: { kind: 'RECEIVABLE' | 'PAYABLE', asOn }
 */
function reportAgeing(payload, session) {
  requirePermission_(session, 'REPORT');
  requireAllModules_(session, 'The ageing report');

  var p = payload || {};
  var kind = ageingKind_(p.kind || 'RECEIVABLE');
  var spec = MONEY_KINDS[kind.moneyKind];

  var asOn = toIsoDate(p.asOn);
  if (str(p.asOn) && !asOn) throw new Error('As-on date is not a date we can read: "' + str(p.asOn) + '".');
  if (!asOn) asOn = today_();

  var paid = settledByDocumentAsOn_(spec, asOn);
  var credit = returnCreditByDocumentAsOn_(spec.returnKind, asOn);

  var parties = {};
  var handEdited = 0;

  var partyOf = function (id, name) {
    if (!parties[id]) {
      parties[id] = {
        partyId: id, partyName: name,
        invoices: [], outstanding: 0, refundDue: 0, onAccount: 0, net: 0,
        oldestDays: 0, buckets: {}
      };
      AGEING_BUCKETS.forEach(function (b) { parties[id].buckets[b.label] = 0; });
    }
    if (!parties[id].partyName && name) parties[id].partyName = name;
    return parties[id];
  };

  var bucketTotals = {};
  var bucketCounts = {};
  AGEING_BUCKETS.forEach(function (b) { bucketTotals[b.label] = 0; bucketCounts[b.label] = 0; });

  dbRead(spec.docTab).forEach(function (header) {
    if (!isActive_(header)) return;

    var docDate = toIsoDate(header[spec.docDateField]);
    if (!docDate || docDate > asOn) return;          // not raised yet, as on this date

    var docId = str(header[spec.docKeyField]);
    var grandTotal = money(header['Grand Total']);

    // Money settled at the moment of entry has no payment row behind it, so it
    // is dated with the invoice. See note 4 in the file header.
    var settledNow = money(header[spec.docSettledField]);
    var atEntry = money(settledNow - money(paid.allTime[docId] || 0));
    if (atEntry < 0) handEdited += 1;

    var settled = money(atEntry + money(paid.asOn[docId] || 0));
    var returnCredit = money(credit[docId] || 0);
    var payable = money(grandTotal - returnCredit - settled);

    if (payable === 0) return;

    // An invoice date is what a vendor ages against when they have given one.
    var invoiceDate = toIsoDate(header['Invoice Date']);
    var dateUsed = invoiceDate && invoiceDate <= asOn ? invoiceDate : docDate;
    var days = daysBetween_(dateUsed, asOn);

    var party = partyOf(str(header[spec.partyIdField]), str(header[spec.partyNameField]));

    var entry = {
      documentId: docId,
      date: docDate,
      invoiceNumber: str(header['Invoice Number']),
      invoiceDate: invoiceDate,
      dateUsed: dateUsed,
      dateUsedField: dateUsed === invoiceDate ? 'Invoice Date' : spec.docDateField,
      days: days,
      grandTotal: grandTotal,
      returnCredit: returnCredit,
      settled: settled,
      settledAtEntry: atEntry,
      payable: payable,
      bucket: payable > 0 ? bucketFor_(days) : null
    };
    party.invoices.push(entry);

    if (payable > 0) {
      party.outstanding = money(party.outstanding + payable);
      party.buckets[entry.bucket] = money(party.buckets[entry.bucket] + payable);
      bucketTotals[entry.bucket] = money(bucketTotals[entry.bucket] + payable);
      bucketCounts[entry.bucket] += 1;
      if (days > party.oldestDays) party.oldestDays = days;
    } else {
      // Goods returned after the invoice was settled: a refund is due the
      // other way. It is not an age-able debt, so it stays out of the buckets.
      party.refundDue = money(party.refundDue - payable);
    }
  });

  // On-account money belongs to the party, not to any one invoice, so it
  // cannot be bucketed. It still reduces what the party owes overall.
  Object.keys(paid.onAccountByParty).forEach(function (partyId) {
    if (!partyId) return;
    var master = dbFindById(spec.partyTab, partyId);
    var party = partyOf(partyId, master ? str(master[spec.partyNameField]) : partyId);
    party.onAccount = money(party.onAccount + paid.onAccountByParty[partyId]);
  });

  var list = Object.keys(parties).map(function (id) {
    var party = parties[id];
    party.net = money(party.outstanding - party.refundDue - party.onAccount);
    party.invoices.sort(function (a, b) { return b.days - a.days; });
    return party;
  }).sort(function (a, b) { return b.outstanding - a.outstanding; });

  var totals = { outstanding: 0, refundDue: 0, onAccount: 0, net: 0, invoices: 0, parties: list.length };
  list.forEach(function (party) {
    totals.outstanding = money(totals.outstanding + party.outstanding);
    totals.refundDue = money(totals.refundDue + party.refundDue);
    totals.onAccount = money(totals.onAccount + party.onAccount);
    totals.invoices += party.invoices.filter(function (i) { return i.payable > 0; }).length;
  });
  totals.net = money(totals.outstanding - totals.refundDue - totals.onAccount);

  var notes = [
    'What is owed on an invoice is its total, less what has been settled, ' +
    'less credit from active ' + spec.returnNote + 's against it.',
    'Only money dated on or before ' + asOn + ' is counted.'
  ];
  if (totals.onAccount > 0) {
    notes.push(
      'On-account money belongs to the party and not to any one invoice, so it ' +
      'is listed separately and is not in any age bucket.'
    );
  }
  if (totals.refundDue > 0) {
    notes.push(
      'A refund due is an invoice settled for more than it ended up owing, ' +
      'usually after a return. It is not a debt, so it has no age.'
    );
  }
  if (handEdited > 0) {
    notes.push(
      handEdited + ' ' + (handEdited === 1 ? 'invoice shows' : 'invoices show') +
      ' less settled on the invoice than the ' + spec.plural.toLowerCase() +
      ' recorded against it. That can only happen if the sheet was edited by ' +
      'hand. Those figures are reported as they stand, not corrected here.'
    );
  }

  return {
    asOn: asOn,
    kind: kind.kind,
    label: kind.label,
    blurb: kind.blurb,
    partyLabel: spec.partyLabel,
    documentLabel: spec.docLabel,
    buckets: AGEING_BUCKETS.map(function (b) {
      return { label: b.label, min: b.min, max: b.max,
               amount: bucketTotals[b.label], count: bucketCounts[b.label] };
    }),
    parties: list,
    totals: totals,
    handEditedInvoices: handEdited,
    notes: notes
  };
}

/* ---------------- 4. stock valuation ---------------- */

/**
 * What the stock on hand is worth, worked out from the ledger rather than
 * from Stock_Snapshot, so a snapshot that has not been rebuilt cannot make
 * the valuation wrong.
 */
function reportStockValuation(payload, session) {
  requirePermission_(session, 'REPORT');

  var p = payload || {};
  var computed = computeStockFromLedger();

  // Only the stock this user's departments own.
  var allowedItems = allowedItemIds_(session);
  var wantType = normKey(p.itemType);

  var items = dbRead('Item_Master').filter(function (r) {
    if (allowedItems && !allowedItems[str(r['Item ID'])]) return false;
    if (wantType && wantType !== 'all' && normKey(r['Item Type']) !== wantType) return false;
    return true;
  });

  var setting_ = str(setting('VALUATION_METHOD', 'WEIGHTED_AVERAGE')).toUpperCase();
  var used = 'WEIGHTED_AVERAGE';

  var wantCategory = normKey(p.category);
  var rows = [];
  var totals = { items: 0, quantity: 0, value: 0 };
  var warn = {
    itemsWithStockButNoRate: 0, quantityNotValued: 0,
    itemsWithNegativeStock: 0, negativeQuantity: 0,
    itemsWithNoStock: 0
  };

  items.forEach(function (item) {
    var id = str(item['Item ID']);
    var category = str(item['Category']);
    if (wantCategory && normKey(category) !== wantCategory) return;

    var b = computed[id];
    var quantity = b ? qty(b.current) : 0;
    var avgRate = b ? money(b.avgRate) : 0;
    var itemType = str(item['Item Type']);

    if (quantity === 0) { warn.itemsWithNoStock += 1; return; }

    if (quantity < 0) {
      warn.itemsWithNegativeStock += 1;
      warn.negativeQuantity = qty(warn.negativeQuantity + quantity);
    }
    if (quantity > 0 && avgRate <= 0) {
      // Arrived by adjustment or production, never bought. See note 5.
      warn.itemsWithStockButNoRate += 1;
      warn.quantityNotValued = qty(warn.quantityNotValued + quantity);
    }

    var value = money(quantity * avgRate);
    rows.push({
      itemId: id,
      itemCode: str(item['Item Code']),
      itemName: str(item['Item Name']),
      itemType: itemType,
      module: itemTypeModule_(itemType),
      category: category,
      uom: str(item['UOM']),
      quantity: quantity,
      avgRate: avgRate,
      value: value,
      valued: avgRate > 0,
      minStock: num(item['Min Stock']),
      reorderLevel: num(item['Reorder Level'])
    });

    totals.items += 1;
    totals.quantity = qty(totals.quantity + quantity);
    totals.value = money(totals.value + value);
  });

  rows.sort(function (a, b) { return b.value - a.value; });

  var byCategory = {};
  rows.forEach(function (r) {
    var key = r.category || 'Uncategorised';
    var c = byCategory[key] || (byCategory[key] = { category: key, items: 0, quantity: 0, value: 0 });
    c.items += 1;
    c.quantity = qty(c.quantity + r.quantity);
    c.value = money(c.value + r.value);
  });

  var notes = [
    'Worked out from Stock_Ledger, so it does not depend on the snapshot ' +
    'being up to date.',
    'The average rate comes from purchases and opening stock only. Returns, ' +
    'adjustments and transfers move quantity without changing the rate.'
  ];
  if (setting_ !== used) {
    // Saying FIFO while computing an average would be a lie the reader cannot see.
    notes.push(
      'Settings ask for ' + setting_ + ', but only ' + used + ' is implemented, ' +
      'and that is what these figures use.'
    );
  }
  if (warn.itemsWithStockButNoRate > 0) {
    notes.push(
      warn.itemsWithStockButNoRate + ' ' +
      (warn.itemsWithStockButNoRate === 1 ? 'item has' : 'items have') +
      ' stock but no purchase rate, so ' + warn.quantityNotValued +
      ' units value at nothing. The total below is short by whatever they are worth.'
    );
  }
  if (warn.itemsWithNegativeStock > 0) {
    notes.push(
      warn.itemsWithNegativeStock + ' ' +
      (warn.itemsWithNegativeStock === 1 ? 'item shows' : 'items show') +
      ' negative stock, which reduces this total. More has gone out than came in.'
    );
  }

  return {
    asOn: today_(),
    methodRequested: setting_,
    method: used,
    methodMatches: setting_ === used,
    items: rows,
    categories: Object.keys(byCategory).map(function (k) { return byCategory[k]; })
      .sort(function (a, b) { return b.value - a.value; }),
    totals: totals,
    warnings: warn,
    notes: notes
  };
}

/* ---------------- 5. item movement ---------------- */

/**
 * Opening, in, out and closing for a period, per item.
 *
 * The opening figure is every active movement strictly before the start of
 * the period, added up. It is not Item_Master's 'Opening Stock', which only
 * means the stock the business started with.
 */
function reportItemMovement(payload, session) {
  requirePermission_(session, 'REPORT');

  var p = payload || {};
  var period = reportPeriod_(payload);
  var wantItem = str(p.itemId);
  var wantCategory = normKey(p.category);
  var wantType = normKey(p.itemType);

  var allowedItems = allowedItemIds_(session);

  var itemsById = {};
  dbRead('Item_Master').forEach(function (i) { itemsById[str(i['Item ID'])] = i; });

  var byItem = {};
  var touch = function (id, row) {
    if (!byItem[id]) {
      var item = itemsById[id];
      byItem[id] = {
        itemId: id,
        itemCode: item ? str(item['Item Code']) : str(row['Item Code']),
        itemName: item ? str(item['Item Name']) : str(row['Item Name']),
        itemType: item ? str(item['Item Type']) : '',
        module: item ? itemTypeModule_(item['Item Type']) : '',
        category: item ? str(item['Category']) : '',
        uom: item ? str(item['UOM']) : '',
        opening: 0, inQty: 0, outQty: 0, closing: 0,
        inValue: 0, outValue: 0,
        byType: {}, movements: 0
      };
    }
    return byItem[id];
  };

  dbRead('Stock_Ledger').forEach(function (r) {
    if (normKey(r['Status']) !== 'active') return;

    var id = str(r['Item ID']);
    if (!id) return;
    // A movement belongs to whoever owns the item it moved.
    if (allowedItems && !allowedItems[id]) return;
    if (wantItem && id !== wantItem) return;
    if (wantType && wantType !== 'all') {
      var typed = itemsById[id];
      if (!typed || normKey(typed['Item Type']) !== wantType) return;
    }
    if (wantCategory) {
      var item = itemsById[id];
      if (!item || normKey(item['Category']) !== wantCategory) return;
    }

    var date = toIsoDate(r['Txn Date']);
    if (!date) return;

    var q = qty(r['Quantity']);
    var value = money(r['Value']);
    var isIn = str(r['Direction']) === 'IN';
    var type = str(r['Movement Type']);

    var b = touch(id, r);

    if (date < period.from) {
      b.opening = qty(b.opening + (isIn ? q : -q));
      return;
    }
    if (date > period.to) return;

    b.movements += 1;
    if (isIn) {
      b.inQty = qty(b.inQty + q);
      b.inValue = money(b.inValue + value);
    } else {
      b.outQty = qty(b.outQty + q);
      b.outValue = money(b.outValue + value);
    }

    var t = b.byType[type] || (b.byType[type] = { type: type, direction: isIn ? 'IN' : 'OUT', quantity: 0, value: 0 });
    t.quantity = qty(t.quantity + q);
    t.value = money(t.value + value);
  });

  var rows = Object.keys(byItem).map(function (id) {
    var b = byItem[id];
    b.closing = qty(b.opening + b.inQty - b.outQty);
    b.types = Object.keys(b.byType).map(function (k) { return b.byType[k]; })
      .sort(function (x, y) { return y.quantity - x.quantity; });
    delete b.byType;
    return b;
  }).filter(function (b) {
    // An item that neither moved nor had anything to start with tells us nothing.
    return b.movements > 0 || b.opening !== 0 || b.closing !== 0;
  }).sort(function (a, b) {
    return String(a.itemCode).localeCompare(String(b.itemCode));
  });

  var totals = { items: rows.length, opening: 0, inQty: 0, outQty: 0, closing: 0, inValue: 0, outValue: 0, movements: 0 };
  rows.forEach(function (b) {
    totals.opening = qty(totals.opening + b.opening);
    totals.inQty = qty(totals.inQty + b.inQty);
    totals.outQty = qty(totals.outQty + b.outQty);
    totals.closing = qty(totals.closing + b.closing);
    totals.inValue = money(totals.inValue + b.inValue);
    totals.outValue = money(totals.outValue + b.outValue);
    totals.movements += b.movements;
  });

  return {
    period: period,
    items: rows,
    totals: totals,
    notes: [
      'Opening is every movement before ' + period.from + ' added up, not the ' +
      "item's opening stock figure.",
      'Value on an inward line is what was paid; on an outward line it is what ' +
      'the goods were sold or issued at. The two are not comparable as profit.',
      'Closing equals opening plus in less out, for every item. When the period ' +
      'runs to today it is also the current stock.'
    ]
  };
}

/* ---------------- 6. profitability ---------------- */

/**
 * Revenue against cost of goods, per item, for a period.
 *
 * Revenue is the taxable value of what was sold, less what came back, so GST
 * is not counted as income. Cost is quantity times the weighted average rate.
 *
 * That average is a LIFETIME average, not the cost at the moment of each
 * sale, because the ledger records the selling rate on an outward line and
 * the cost is not stored anywhere. An item with no purchase history has no
 * rate at all; its revenue is reported but it is left out of the margin,
 * because calling an unknown cost zero would turn it into pure profit.
 */
function reportProfitability(payload, session) {
  requirePermission_(session, 'REPORT');
  var period = reportPeriod_(payload);

  var computed = computeStockFromLedger();
  var allowedItems = allowedItemIds_(session);

  var itemsById = {};
  dbRead('Item_Master').forEach(function (i) { itemsById[str(i['Item ID'])] = i; });

  var salesHeads = eligibleHeaders_('Sales_Header', 'Sales ID', 'Sales Date', period.from, period.to);
  var srHeads    = eligibleHeaders_('Sales_Return_Header', 'Return ID', 'Return Date', period.from, period.to);

  var byItem = {};
  var touch = function (id, code, name) {
    if (!byItem[id]) {
      var item = itemsById[id];
      byItem[id] = {
        itemId: id,
        itemCode: item ? str(item['Item Code']) : str(code),
        itemName: item ? str(item['Item Name']) : str(name),
        itemType: item ? str(item['Item Type']) : '',
        module: item ? itemTypeModule_(item['Item Type']) : '',
        category: item ? str(item['Category']) : '',
        uom: item ? str(item['UOM']) : '',
        qtySold: 0, qtyReturned: 0, qtyNet: 0,
        revenueGross: 0, revenueReturned: 0, revenue: 0,
        avgRate: 0, cost: 0, margin: 0, marginPercent: 0,
        costKnown: false
      };
    }
    return byItem[id];
  };

  dbRead('Sales_Details').forEach(function (d) {
    if (!salesHeads.index[str(d['Sales ID'])]) return;
    if (allowedItems && !allowedItems[str(d['Item ID'])]) return;
    var b = touch(str(d['Item ID']), d['Item Code'], d['Item Name']);
    b.qtySold = qty(b.qtySold + qty(d['Quantity']));
    b.revenueGross = money(b.revenueGross + money(d['Taxable Value']));
  });

  dbRead('Sales_Return_Details').forEach(function (d) {
    if (!srHeads.index[str(d['Return ID'])]) return;
    if (allowedItems && !allowedItems[str(d['Item ID'])]) return;
    var b = touch(str(d['Item ID']), d['Item Code'], d['Item Name']);
    b.qtyReturned = qty(b.qtyReturned + qty(d['Quantity']));
    b.revenueReturned = money(b.revenueReturned + money(d['Taxable Value']));
  });

  var rows = Object.keys(byItem).map(function (id) {
    var b = byItem[id];
    var c = computed[id];

    b.qtyNet = qty(b.qtySold - b.qtyReturned);
    b.revenue = money(b.revenueGross - b.revenueReturned);
    b.avgRate = c ? money(c.avgRate) : 0;
    b.costKnown = b.avgRate > 0;

    if (b.costKnown) {
      b.cost = money(b.qtyNet * b.avgRate);
      b.margin = money(b.revenue - b.cost);
      b.marginPercent = b.revenue !== 0 ? money(b.margin / b.revenue * 100) : 0;
    } else {
      b.cost = 0;
      b.margin = 0;
      b.marginPercent = 0;
    }
    return b;
  }).filter(function (b) {
    return b.qtySold !== 0 || b.qtyReturned !== 0;
  }).sort(function (a, b) { return b.margin - a.margin; });

  var totals = {
    items: rows.length,
    quantity: 0, revenue: 0,
    // Only items whose cost is known feed the margin. See the doc comment.
    revenueWithCost: 0, cost: 0, margin: 0, marginPercent: 0,
    itemsWithoutCost: 0, revenueWithoutCost: 0, quantityWithoutCost: 0
  };

  rows.forEach(function (b) {
    totals.quantity = qty(totals.quantity + b.qtyNet);
    totals.revenue = money(totals.revenue + b.revenue);
    if (b.costKnown) {
      totals.revenueWithCost = money(totals.revenueWithCost + b.revenue);
      totals.cost = money(totals.cost + b.cost);
      totals.margin = money(totals.margin + b.margin);
    } else {
      totals.itemsWithoutCost += 1;
      totals.revenueWithoutCost = money(totals.revenueWithoutCost + b.revenue);
      totals.quantityWithoutCost = qty(totals.quantityWithoutCost + b.qtyNet);
    }
  });
  totals.marginPercent = totals.revenueWithCost !== 0
    ? money(totals.margin / totals.revenueWithCost * 100)
    : 0;

  var notes = [
    'Revenue is the taxable value, so GST is not counted as income.',
    'Cost is the weighted average purchase rate, which is a lifetime average ' +
    'and not the cost at the moment of each sale. The ledger records the ' +
    'selling rate on a sale, so the real cost of that sale is not stored.',
    'Returns are taken off both the quantity and the revenue.'
  ];
  if (totals.itemsWithoutCost > 0) {
    notes.push(
      totals.itemsWithoutCost + ' ' +
      (totals.itemsWithoutCost === 1 ? 'item was' : 'items were') +
      ' sold with no purchase rate on record, ' + fmtMoneyPlain_(totals.revenueWithoutCost) +
      ' of revenue. They are left out of the margin rather than counted as ' +
      'pure profit, so the margin percentage covers ' +
      fmtMoneyPlain_(totals.revenueWithCost) + ' of the ' +
      fmtMoneyPlain_(totals.revenue) + ' total.'
    );
  }

  return {
    period: period,
    costMethod: 'WEIGHTED_AVERAGE',
    costIsLifetimeAverage: true,
    items: rows,
    totals: totals,
    notes: notes
  };
}

/** Plain rupee text for a sentence. The UI formats figures its own way. */
function fmtMoneyPlain_(v) {
  return 'Rs ' + money(v).toFixed(2);
}

/* ---------------- options ---------------- */

/** What the reports screen needs to draw its controls. */
function reportOptions(payload, session) {
  requirePermission_(session, 'REPORT');

  var fy = str(setting('FINANCIAL_YEAR', '')) || currentFinancialYear();

  var allowedItems = allowedItemIds_(session);
  var categories = {};
  dbRead('Item_Master').forEach(function (i) {
    if (allowedItems && !allowedItems[str(i['Item ID'])]) return;
    var c = str(i['Category']);
    if (c) categories[c] = true;
  });

  var method = str(setting('VALUATION_METHOD', 'WEIGHTED_AVERAGE')).toUpperCase();

  return {
    today: today_(),
    financialYear: fy,
    fyFrom: fyStart_(fy),
    fyTo: fyEnd_(fy),
    categories: Object.keys(categories).sort(),
    valuation: {
      requested: method,
      used: 'WEIGHTED_AVERAGE',
      matches: method === 'WEIGHTED_AVERAGE'
    },
    buckets: AGEING_BUCKETS.map(function (b) { return b.label; }),
    /* Only the reports this user may actually open. The three company-wide
       money reports are left out for a department user, instead of being
       offered and then refused. */
    reports: REPORT_LIST.filter(function (r) {
      return !r.companyWide || sessionHasAllModules_(session);
    }).map(function (r) {
      return { id: r.id, label: r.label, blurb: r.blurb, period: r.period, companyWide: !!r.companyWide };
    }),
    scope: {
      modules: sessionModules_(session),
      moduleLabels: sessionModuleLabels_(session),
      all: sessionHasAllModules_(session),
      itemTypes: sessionItemTypes_(session)
    }
  };
}

/* ---------------- export ---------------- */

/**
 * The reports, and what each one is for. One list, used by the options call,
 * the export, and the screen, so the three can never drift apart.
 *
 * `period` says which date control a report answers to: a range, a single
 * as-on date, or nothing at all.
 */
var REPORT_LIST = [
  { id: 'summary',        label: 'Period summary',   blurb: 'Bought, sold, returned and settled over a period', period: 'RANGE', companyWide: true },
  { id: 'gst',            label: 'GST summary',      blurb: 'Slab-wise outward and inward tax, and the net position', period: 'RANGE', companyWide: true },
  { id: 'ageing',         label: 'Ageing',           blurb: 'Invoice-wise receivables or payables, in age buckets', period: 'AS_ON', companyWide: true },
  { id: 'stockValuation', label: 'Stock valuation',  blurb: 'What the stock on hand is worth', period: 'NONE' },
  { id: 'itemMovement',   label: 'Item movement',    blurb: 'Opening, in, out and closing for a period', period: 'RANGE' },
  { id: 'profitability',  label: 'Profitability',    blurb: 'Revenue against cost of goods, per item', period: 'RANGE' }
];

/** One CSV cell. */
function csvCell_(value) {
  var s = value === null || value === undefined ? '' : String(value);

  // A cell that starts like a formula is treated as one by a spreadsheet when
  // the file is opened. An item name beginning with '=' is not a formula, so
  // it is pushed back to being text.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;

  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsv_(headers, rows) {
  var out = [headers.map(csvCell_).join(',')];
  rows.forEach(function (r) { out.push(r.map(csvCell_).join(',')); });
  return out.join('\r\n');
}

/**
 * The same report the screen shows, as a CSV.
 *
 * It is built by calling the report function, never by a second pass over the
 * sheet, so an export cannot disagree with the figures it was taken from.
 */
function reportExport(payload, session) {
  requirePermission_(session, 'REPORT');

  var p = payload || {};
  var id = str(p.report);
  var known = REPORT_LIST.filter(function (r) { return r.id === id; })[0];
  if (!known) {
    throw new Error('Unknown report: "' + id + '". Pick one of: ' +
      REPORT_LIST.map(function (r) { return r.id; }).join(', ') + '.');
  }

  var headers = [];
  var rows = [];
  var stampFrom = '';
  var stampTo = '';

  if (id === 'summary') {
    var s = reportSummary(p, session);
    stampFrom = s.period.from; stampTo = s.period.to;
    headers = ['Section', 'Count', 'Taxable', 'CGST', 'SGST', 'IGST', 'Tax', 'Additional', 'Round Off', 'Grand Total'];
    [['Purchases', s.purchases], ['Debit notes', s.purchaseReturns],
     ['Sales', s.sales], ['Credit notes', s.salesReturns]].forEach(function (pair) {
      var t = pair[1];
      rows.push([pair[0], t.count, t.taxable, t.cgst, t.sgst, t.igst, t.tax, t.additional, t.roundOff, t.grandTotal]);
    });
    rows.push(['Payments made', s.payments.count, '', '', '', '', '', '', '', s.payments.amount]);
    rows.push(['Receipts taken', s.receipts.count, '', '', '', '', '', '', '', s.receipts.amount]);
    rows.push(['Net tax ' + (s.tax.direction === 'PAYABLE' ? 'payable' : 'credit'),
               '', '', '', '', '', Math.abs(s.tax.net), '', '', '']);

  } else if (id === 'gst') {
    var g = reportGst(p, session);
    stampFrom = g.period.from; stampTo = g.period.to;
    headers = ['Direction', 'Part', 'GST Rate %', 'Taxable', 'CGST', 'SGST', 'IGST', 'Tax'];
    [['Outward', g.outward], ['Inward', g.inward]].forEach(function (pair) {
      var side = pair[1];
      [['Documents', side.documents.slabs], [side.returns.label, side.returns.slabs],
       ['Net', side.net.slabs]].forEach(function (part) {
        part[1].forEach(function (slab) {
          rows.push([pair[0], part[0], slab.gstRate, slab.taxable, slab.cgst, slab.sgst, slab.igst, slab.tax]);
        });
      });
    });
    rows.push(['Net', g.net.direction === 'PAYABLE' ? 'Payable' : 'Credit', '',
               '', g.net.cgst, g.net.sgst, g.net.igst, g.net.tax]);

  } else if (id === 'ageing') {
    var a = reportAgeing(p, session);
    stampFrom = a.asOn; stampTo = a.asOn;
    headers = [a.partyLabel, a.documentLabel, 'Invoice Number', 'Date Used', 'Days',
               'Grand Total', 'Return Credit', 'Settled', 'Outstanding', 'Bucket'];
    a.parties.forEach(function (party) {
      party.invoices.forEach(function (inv) {
        rows.push([party.partyName, inv.documentId, inv.invoiceNumber, inv.dateUsed, inv.days,
                   inv.grandTotal, inv.returnCredit, inv.settled,
                   inv.payable, inv.payable > 0 ? inv.bucket : 'Refund due']);
      });
      if (party.onAccount > 0) {
        rows.push([party.partyName, '', '', '', '', '', '', party.onAccount,
                   money(-party.onAccount), 'On account']);
      }
    });

  } else if (id === 'stockValuation') {
    var v = reportStockValuation(p, session);
    stampFrom = v.asOn; stampTo = v.asOn;
    headers = ['Item Code', 'Item', 'Category', 'UOM', 'Quantity', 'Avg Rate', 'Value', 'Rate On Record'];
    v.items.forEach(function (r) {
      rows.push([r.itemCode, r.itemName, r.category, r.uom, r.quantity, r.avgRate, r.value,
                 r.valued ? 'Yes' : 'No']);
    });

  } else if (id === 'itemMovement') {
    var m = reportItemMovement(p, session);
    stampFrom = m.period.from; stampTo = m.period.to;
    headers = ['Item Code', 'Item', 'Category', 'UOM', 'Opening', 'In', 'Out', 'Closing', 'In Value', 'Out Value'];
    m.items.forEach(function (r) {
      rows.push([r.itemCode, r.itemName, r.category, r.uom,
                 r.opening, r.inQty, r.outQty, r.closing, r.inValue, r.outValue]);
    });

  } else {
    var f = reportProfitability(p, session);
    stampFrom = f.period.from; stampTo = f.period.to;
    headers = ['Item Code', 'Item', 'Category', 'Qty Sold', 'Qty Returned', 'Qty Net',
               'Revenue', 'Avg Cost Rate', 'Cost', 'Margin', 'Margin %', 'Cost On Record'];
    f.items.forEach(function (r) {
      rows.push([r.itemCode, r.itemName, r.category, r.qtySold, r.qtyReturned, r.qtyNet,
                 r.revenue, r.avgRate, r.costKnown ? r.cost : '', r.costKnown ? r.margin : '',
                 r.costKnown ? r.marginPercent : '', r.costKnown ? 'Yes' : 'No']);
    });
  }

  if (rows.length > LIMITS.maxExportRows) {
    throw new Error(
      'This export would be ' + rows.length + ' rows, over the ' + LIMITS.maxExportRows +
      ' a single request can carry. Narrow the period and export it in parts.'
    );
  }

  var name = ['oakcraft', id, stampFrom === stampTo ? stampFrom : stampFrom + '_to_' + stampTo]
    .join('-').replace(/[^A-Za-z0-9._-]/g, '') + '.csv';

  audit(session.email, 'EXPORT', 'Report', id,
        null, { report: id, from: stampFrom, to: stampTo, rows: rows.length }, 'api');

  return {
    report: id,
    label: known.label,
    filename: name,
    rows: rows.length,
    columns: headers.length,
    csv: toCsv_(headers, rows)
  };
}
