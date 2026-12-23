/**
 * Documents.gs — M8. The paperwork: one printable document per transaction.
 *
 * Six traps this module exists to avoid.
 *
 * 1. A purchase is not our invoice. The vendor issued it; we only recorded it.
 *    Printing "Tax Invoice" over our copy would be claiming to have issued a
 *    document we did not, so a purchase prints as a Purchase Record and says
 *    on its face what it is.
 *
 * 2. A reprint must agree with the books, not with the masters as they stand
 *    today. Whether a sale was CGST+SGST or IGST is decided here from the tax
 *    that was actually stored on the document, never by comparing the party's
 *    state code now. Those codes change — all 68 vendors were given one in a
 *    single afternoon — and a printed invoice that disagrees with the GST
 *    return is worse than no printout.
 *
 * 3. A return line has no stored tax split. The return tabs keep the split on
 *    the header only, so a credit or debit note has to rebuild it per line.
 *    It is rebuilt with the same arithmetic the reports use, odd paisa to
 *    CGST, and a test asserts the two still agree.
 *
 * 4. A cancelled document still prints. Refusing to print it hides it; printing
 *    it clean would be a lie. It prints with its cancellation across it.
 *
 * 5. Not everything in a grand total is taxable. Additional charges are added
 *    after tax, so they are shown outside the taxable value and excluded from
 *    every GST subtotal.
 *
 * 6. Nothing here writes to a transaction. Printing is reading. The only row
 *    this module can add is an audit line recording that a document was
 *    produced.
 *
 * What this module does NOT claim: the party's address, GSTIN and state are
 * read from the master as it is now, because the headers never stored them.
 * Every document says so in its own notes, and `partyFromMaster` is true on
 * the response so a caller cannot miss it.
 */

/* ---------------- what each document is ---------------- */

/**
 * The six printable kinds.
 *
 * issuedByUs says whether Oakcraft is the one issuing the document. It decides
 * the title and which party block is "from" and which is "to". Getting this
 * wrong is trap 1.
 */
var DOC_KINDS = {
  SALES: {
    code: 'SALES',
    title: 'Tax Invoice',
    issuedByUs: true,
    headerTab: 'Sales_Header',
    detailTab: 'Sales_Details',
    idField: 'Sales ID',
    linkField: 'Sales ID',
    dateField: 'Sales Date',
    numberField: 'Invoice Number',
    numberLabel: 'Invoice No',
    partyType: 'CUSTOMER',
    partyIdField: 'Customer ID',
    partyNameField: 'Customer Name',
    partyTab: 'Customer_Master',
    partyNameCol: 'Customer Name',
    settledField: 'Received Amount',
    settledLabel: 'Received',
    lineTaxStored: true,
    hasAdditional: true,
    hasMoney: true
  },

  PURCHASE: {
    code: 'PURCHASE',
    title: 'Purchase Record',
    issuedByUs: false,
    headerTab: 'Purchase_Header',
    detailTab: 'Purchase_Details',
    idField: 'Purchase ID',
    linkField: 'Purchase ID',
    dateField: 'Purchase Date',
    numberField: 'Invoice Number',
    numberLabel: "Vendor's Invoice No",
    partyType: 'VENDOR',
    partyIdField: 'Vendor ID',
    partyNameField: 'Vendor Name',
    partyTab: 'Vendor_Master',
    partyNameCol: 'Vendor Name',
    settledField: 'Paid Amount',
    settledLabel: 'Paid',
    lineTaxStored: true,
    hasAdditional: true,
    hasMoney: true
  },

  SALES_RETURN: {
    code: 'SALES_RETURN',
    title: 'Credit Note',
    issuedByUs: true,
    headerTab: 'Sales_Return_Header',
    detailTab: 'Sales_Return_Details',
    idField: 'Return ID',
    linkField: 'Return ID',
    dateField: 'Return Date',
    numberField: 'Credit Note Number',
    numberLabel: 'Credit Note No',
    againstField: 'Original Sales ID',
    againstLabel: 'Against Invoice',
    partyType: 'CUSTOMER',
    partyIdField: 'Customer ID',
    partyNameField: 'Customer Name',
    partyTab: 'Customer_Master',
    partyNameCol: 'Customer Name',
    lineTaxStored: false,
    hasAdditional: false,
    hasMoney: false
  },

  PURCHASE_RETURN: {
    code: 'PURCHASE_RETURN',
    title: 'Debit Note',
    issuedByUs: true,
    headerTab: 'Purchase_Return_Header',
    detailTab: 'Purchase_Return_Details',
    idField: 'Return ID',
    linkField: 'Return ID',
    dateField: 'Return Date',
    numberField: 'Debit Note Number',
    numberLabel: 'Debit Note No',
    againstField: 'Original Purchase ID',
    againstLabel: 'Against Purchase',
    partyType: 'VENDOR',
    partyIdField: 'Vendor ID',
    partyNameField: 'Vendor Name',
    partyTab: 'Vendor_Master',
    partyNameCol: 'Vendor Name',
    lineTaxStored: false,
    hasAdditional: false,
    hasMoney: false
  },

  PAYMENT: {
    code: 'PAYMENT',
    title: 'Payment Voucher',
    issuedByUs: true,
    headerTab: 'Payments',
    detailTab: null,
    idField: 'Payment ID',
    dateField: 'Payment Date',
    numberField: 'Reference Number',
    numberLabel: 'Reference',
    againstField: 'Against Purchase ID',
    againstLabel: 'Against Purchase',
    partyType: 'VENDOR',
    partyIdField: 'Vendor ID',
    partyNameField: 'Vendor Name',
    partyTab: 'Vendor_Master',
    partyNameCol: 'Vendor Name',
    amountField: 'Amount',
    isVoucher: true
  },

  RECEIPT: {
    code: 'RECEIPT',
    title: 'Receipt',
    issuedByUs: true,
    headerTab: 'Receipts',
    detailTab: null,
    idField: 'Receipt ID',
    dateField: 'Receipt Date',
    numberField: 'Reference Number',
    numberLabel: 'Reference',
    againstField: 'Against Sales ID',
    againstLabel: 'Against Invoice',
    partyType: 'CUSTOMER',
    partyIdField: 'Customer ID',
    partyNameField: 'Customer Name',
    partyTab: 'Customer_Master',
    partyNameCol: 'Customer Name',
    amountField: 'Amount',
    isVoucher: true
  }
};

/** The order the picker shows them in. */
var DOC_KIND_ORDER = ['SALES', 'PURCHASE', 'SALES_RETURN', 'PURCHASE_RETURN', 'RECEIPT', 'PAYMENT'];

/** The three copies a GST invoice is issued in. */
var DOC_COPY_LABELS = ['Original for Recipient', 'Duplicate for Transporter', 'Triplicate for Supplier'];

/**
 * Refuses a document this user's departments do not own.
 *
 * A goods document - invoice, debit note, credit note - is checked line by
 * line, the same way the transaction screens check it. A voucher has no lines:
 * it is money against an invoice as a whole, which belongs to no single
 * department, so it is open only to a user holding every module.
 */
function docRequireModule_(session, kind, id) {
  if (kind.isVoucher) {
    requireAllModules_(session, kind.title + 's');
    return true;
  }
  if (kind.detailTab && kind.linkField) {
    requireDocModule_(session, kind.detailTab, kind.linkField, id, kind.title);
  }
  return true;
}

function docKind_(code) {
  var kind = DOC_KINDS[str(code).toUpperCase()];
  if (!kind) {
    throw new Error('Unknown document kind: ' + str(code) + '. Expected one of ' + DOC_KIND_ORDER.join(', ') + '.');
  }
  return kind;
}

/* ---------------- amount in words ---------------- */

var DOC_ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
                'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen',
                'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];

var DOC_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

/** 0–99 in words. */
function docWords99_(n) {
  n = Math.floor(n);
  if (n < 20) return DOC_ONES[n];
  var t = Math.floor(n / 10), o = n % 10;
  return DOC_TENS[t] + (o ? ' ' + DOC_ONES[o] : '');
}

/** 0–999 in words. */
function docWords999_(n) {
  n = Math.floor(n);
  var h = Math.floor(n / 100), r = n % 100;
  var out = h ? DOC_ONES[h] + ' Hundred' : '';
  if (r) out += (out ? ' ' : '') + docWords99_(r);
  return out;
}

/**
 * An integer in words, grouped the Indian way: crore, lakh, thousand.
 *
 * Western grouping would read 1,23,456 as "one hundred twenty three thousand",
 * which is not how the figure is written on the invoice beside it.
 */
function docWordsIndian_(n) {
  n = Math.floor(n);
  if (n === 0) return 'Zero';

  var parts = [];
  var crore = Math.floor(n / 10000000); n = n % 10000000;
  var lakh = Math.floor(n / 100000);    n = n % 100000;
  var thousand = Math.floor(n / 1000);  n = n % 1000;

  // Past ninety-nine crore the count of crores is itself read the same way.
  if (crore) parts.push(docWordsIndian_(crore) + ' Crore');
  if (lakh) parts.push(docWords99_(lakh) + ' Lakh');
  if (thousand) parts.push(docWords99_(thousand) + ' Thousand');
  if (n) parts.push(docWords999_(n));

  return parts.join(' ');
}

/**
 * The amount as it is written out on an invoice.
 *
 * Paise are rounded to two places first, because 0.999 rupees must not print
 * as "Zero Rupees and Hundred Paise".
 */
function amountInWords_(amount) {
  var negative = num(amount) < 0;
  var a = money(Math.abs(num(amount)));

  var rupees = Math.floor(a);
  var paise = Math.round((a - rupees) * 100);
  if (paise >= 100) { rupees += 1; paise = 0; }

  var out = 'Rupees ' + docWordsIndian_(rupees);
  if (paise) out += ' and ' + docWords99_(paise) + ' Paise';
  out += ' Only';

  return negative ? 'Minus ' + out : out;
}

/* ---------------- how the tax was split ---------------- */

/**
 * Whether the document was taxed as inter-state, decided from the document
 * itself.
 *
 * This is trap 2. The party's state code is deliberately not consulted: it can
 * be edited after the fact, and then a reprint would contradict the figures in
 * the books and in the GST return. The stored tax is the evidence.
 *
 * A document with no tax at all carries no evidence either way. There the split
 * is academic — there is nothing to split — and the answer is reported as
 * undecided rather than guessed.
 */
function docInterState_(header) {
  var igst = money(header['IGST Amount']);
  var cgst = money(header['CGST Amount']);
  var sgst = money(header['SGST Amount']);

  if (igst > 0) return { interState: true, decided: true };
  if (cgst > 0 || sgst > 0) return { interState: false, decided: true };
  return { interState: false, decided: false };
}

/**
 * Rebuilds one return line's tax split.
 *
 * The return detail tabs store 'GST Rate' and 'Taxable Value' but no split, so
 * a credit or debit note has to work it out. This must stay identical to
 * gstFromReturnLines_ in Reports.gs — odd paisa to CGST — or a printed note
 * will not add up to the GST report. docSelfTest_ asserts that it does.
 */
function docReturnLineTax_(taxable, gstRate, interState) {
  var tax = money(money(taxable) * num(gstRate) / 100);
  if (interState) return { cgst: 0, sgst: 0, igst: tax, tax: tax };
  var cgst = money(tax / 2);
  return { cgst: cgst, sgst: money(tax - cgst), igst: 0, tax: tax };
}

/* ---------------- the parties ---------------- */

/** Oakcraft, as the documents show it. */
function docCompany_() {
  return {
    name:      setting('COMPANY_NAME', 'Oakcraft Furniture'),
    address:   setting('COMPANY_ADDRESS', ''),
    gstin:     setting('COMPANY_GSTIN', ''),
    state:     setting('COMPANY_STATE', ''),
    stateCode: stateCode2_(setting('COMPANY_STATE_CODE', ''))
  };
}

/**
 * The other party.
 *
 * The name is taken from the document, because that is what was recorded at the
 * time. Everything else has to come from the master, which the headers never
 * stored — so `fromMaster` is set and the document's notes say it.
 */
function docParty_(kind, header) {
  var id = str(header[kind.partyIdField]);
  var nameOnDoc = str(header[kind.partyNameField]);

  var row = id ? dbFindById(kind.partyTab, id) : null;

  if (!row) {
    return {
      id: id,
      name: nameOnDoc,
      address: '', city: '', state: '', stateCode: '', pincode: '',
      gstin: '', mobile: '', email: '',
      found: false,
      renamedSince: false,
      fromMaster: false
    };
  }

  var addressCol = kind.partyType === 'CUSTOMER' ? 'Billing Address' : 'Address';
  var nameNow = str(row[kind.partyNameCol]);

  return {
    id: id,
    name: nameOnDoc || nameNow,
    nameNow: nameNow,
    // Worth showing: the master has since been renamed, so the two differ.
    renamedSince: !!(nameOnDoc && nameNow && normKey(nameOnDoc) !== normKey(nameNow)),
    address:   str(row[addressCol]),
    city:      str(row['City']),
    state:     str(row['State']),
    stateCode: stateCode2_(row['State Code']),
    pincode:   str(row['Pincode']),
    gstin:     str(row['GSTIN']),
    mobile:    str(row['Mobile']),
    email:     str(row['Email']),
    found: true,
    fromMaster: true
  };
}

/* ---------------- lines ---------------- */

/** HSN by item id, read once. The detail tabs do not store it. */
function docHsnMap_() {
  var map = {};
  dbRead('Item_Master').forEach(function (r) {
    map[str(r['Item ID'])] = str(r['HSN Code']);
  });
  return map;
}

/**
 * The lines of an invoice or a note, with the tax on each.
 *
 * On a purchase or a sale the split is stored and is read as it is. On a return
 * it is rebuilt (trap 3).
 */
function docLines_(kind, docId, interState) {
  var hsn = docHsnMap_();

  var rows = dbFilter(kind.detailTab, function (r) {
    return str(r[kind.linkField]) === docId;
  }).sort(function (a, b) { return num(a['Line No']) - num(b['Line No']); });

  return rows.map(function (d) {
    var taxable = money(d['Taxable Value']);
    var gstRate = num(d['GST Rate']);
    var cgst, sgst, igst;

    if (kind.lineTaxStored) {
      cgst = money(d['CGST Amount']);
      sgst = money(d['SGST Amount']);
      igst = money(d['IGST Amount']);
    } else {
      var split = docReturnLineTax_(taxable, gstRate, interState);
      cgst = split.cgst; sgst = split.sgst; igst = split.igst;
    }

    return {
      lineNo:      num(d['Line No']),
      itemId:      str(d['Item ID']),
      itemCode:    str(d['Item Code']),
      itemName:    str(d['Item Name']),
      description: str(d['Description']),
      hsn:         hsn[str(d['Item ID'])] || '',
      quantity:    qty(d['Quantity']),
      uom:         str(d['UOM']),
      rate:        money(d['Rate']),
      discountPercent: num(d['Discount Percent']),
      discountAmount:  money(d['Discount Amount']),
      taxable:     taxable,
      gstRate:     gstRate,
      cgst:        cgst,
      sgst:        sgst,
      igst:        igst,
      tax:         money(cgst + sgst + igst),
      lineTotal:   money(d['Line Total']),
      condition:   str(d['Condition']),
      reason:      str(d['Reason']),
      remarks:     str(d['Remarks'])
    };
  });
}

/**
 * Tax grouped by slab, and by HSN.
 *
 * A GST invoice carries a rate-wise summary, and an HSN-wise one once turnover
 * passes the threshold. Both are built from the lines, so neither can drift
 * from the figures printed above it.
 */
function docTaxSummary_(lines) {
  var bySlab = {};
  var byHsn = {};

  lines.forEach(function (l) {
    var slabKey = String(l.gstRate);
    if (!bySlab[slabKey]) {
      bySlab[slabKey] = { gstRate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };
    }
    var s = bySlab[slabKey];
    s.taxable = money(s.taxable + l.taxable);
    s.cgst = money(s.cgst + l.cgst);
    s.sgst = money(s.sgst + l.sgst);
    s.igst = money(s.igst + l.igst);
    s.tax = money(s.tax + l.tax);

    var hsnKey = l.hsn || '(not set)';
    if (!byHsn[hsnKey]) {
      byHsn[hsnKey] = { hsn: hsnKey, quantity: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };
    }
    var h = byHsn[hsnKey];
    h.quantity = qty(h.quantity + l.quantity);
    h.taxable = money(h.taxable + l.taxable);
    h.cgst = money(h.cgst + l.cgst);
    h.sgst = money(h.sgst + l.sgst);
    h.igst = money(h.igst + l.igst);
    h.tax = money(h.tax + l.tax);
  });

  var slabs = Object.keys(bySlab).map(function (k) { return bySlab[k]; })
    .sort(function (a, b) { return a.gstRate - b.gstRate; });

  var hsnRows = Object.keys(byHsn).map(function (k) { return byHsn[k]; })
    .sort(function (a, b) { return String(a.hsn).localeCompare(String(b.hsn)); });

  return { bySlab: slabs, byHsn: hsnRows, hsnMissing: !!byHsn['(not set)'] };
}

/* ---------------- the totals ---------------- */

/**
 * The money block.
 *
 * Additional charges sit outside the taxable value and outside every GST
 * subtotal, because they are added after tax (trap 5). They are still part of
 * the grand total, which is why they are shown on their own line.
 */
function docPrintTotals_(kind, header, lines) {
  var taxable = 0, cgst = 0, sgst = 0, igst = 0, gross = 0, discount = 0, qtyTotal = 0;

  lines.forEach(function (l) {
    gross = money(gross + l.quantity * l.rate);
    discount = money(discount + l.discountAmount);
    taxable = money(taxable + l.taxable);
    cgst = money(cgst + l.cgst);
    sgst = money(sgst + l.sgst);
    igst = money(igst + l.igst);
    qtyTotal = qty(qtyTotal + l.quantity);
  });

  var tax = money(cgst + sgst + igst);
  var additional = kind.hasAdditional ? money(header['Additional Charges']) : 0;
  var roundOff = kind.hasAdditional ? money(header['Round Off']) : 0;
  var grandStored = money(header['Grand Total']);

  // What the lines say the total should be, against what the header stored.
  // A difference is not corrected here; it is surfaced, because a silent
  // correction would hide a damaged row.
  var grandFromLines = money(taxable + tax + additional + roundOff);

  return {
    lineCount: lines.length,
    quantity: qtyTotal,
    gross: gross,
    discount: discount,
    taxable: taxable,
    cgst: cgst,
    sgst: sgst,
    igst: igst,
    tax: tax,
    additional: additional,
    roundOff: roundOff,
    grandTotal: grandStored,
    grandFromLines: grandFromLines,
    matchesLines: Math.abs(money(grandFromLines - grandStored)) < 0.01,
    inWords: amountInWords_(grandStored)
  };
}

/* ---------------- one printable document ---------------- */

/**
 * Everything needed to print one document. Writes nothing to the transaction.
 *
 * payload: { kind, id, copyLabel }
 */
function documentGet(payload, session) {
  var kind = docKind_(payload && payload.kind);
  var id = str(payload && payload.id);
  require_(id, 'Document id');

  var header = dbFindById(kind.headerTab, id);
  if (!header) {
    throw new Error(kind.title + ' ' + id + ' was not found.');
  }

  docRequireModule_(session, kind, id);

  var cancelled = normKey(header['Status']) === 'cancelled';
  var company = docCompany_();
  var party = docParty_(kind, header);
  var notes = [];

  /* ---- a voucher: money moved, no lines, no tax ---- */
  if (kind.isVoucher) {
    var amount = money(header[kind.amountField]);

    notes.push(
      'A voucher records money moving. It carries no GST, because tax is ' +
      'charged on the invoice, not on the payment against it.'
    );
    if (party.fromMaster) {
      notes.push(
        "The party's address and GSTIN are read from the " +
        (kind.partyType === 'CUSTOMER' ? 'customer' : 'vendor') +
        ' master as it stands today; the voucher itself never stored them.'
      );
    }
    if (!party.found && party.id) {
      notes.push('Party ' + party.id + ' is no longer in the master, so only the name recorded on the voucher is shown.');
    }
    if (party.renamedSince) {
      notes.push('The master now calls this party "' + party.nameNow + '". The voucher keeps the name it was issued under.');
    }
    if (cancelled) notes.push('This voucher is cancelled. It is shown for the record only.');

    var voucher = {
      kind: kind.code,
      title: kind.title,
      issuedByUs: true,
      id: id,
      cancelled: cancelled,
      status: str(header['Status']) || 'Active',
      copyLabel: str(payload && payload.copyLabel),
      number: str(header[kind.numberField]),
      numberLabel: kind.numberLabel,
      date: toIsoDate(header[kind.dateField]),
      against: str(header[kind.againstField]),
      againstLabel: kind.againstLabel,
      paymentMode: str(header['Payment Mode']),
      amount: amount,
      amountInWords: amountInWords_(amount),
      remarks: str(header['Remarks']),
      company: company,
      party: party,
      partyFromMaster: party.fromMaster,
      createdBy: str(header['Created By']),
      createdAt: str(header['Created At']),
      notes: notes
    };

    audit(session.email, 'DOCUMENT_PRINT', kind.headerTab, id, null,
          { kind: kind.code, copy: voucher.copyLabel }, 'api');

    return voucher;
  }

  /* ---- an invoice or a note ---- */
  var mode = docInterState_(header);
  var lines = docLines_(kind, id, mode.interState);
  var totals = docPrintTotals_(kind, header, lines);
  var tax = docTaxSummary_(lines);

  if (!kind.issuedByUs) {
    notes.push(
      'This is our record of the invoice ' + (party.name || 'the vendor') + ' issued to us. ' +
      'It is not a tax invoice issued by Oakcraft and must not be given to a customer.'
    );
  }

  if (!mode.decided) {
    notes.push(
      'Nothing on this document is taxable, so there is no CGST/SGST or IGST to show ' +
      'and no split to report.'
    );
  } else {
    notes.push(
      mode.interState
        ? 'Taxed as inter-state: IGST. This is read from the tax stored on the document, not from the party master.'
        : 'Taxed as intra-state: CGST and SGST. This is read from the tax stored on the document, not from the party master.'
    );
  }

  if (!kind.lineTaxStored && totals.tax > 0) {
    notes.push(
      'The return tabs store the tax split on the header only, so the split shown against each ' +
      'line is worked out here from its taxable value and rate. The totals are the stored ones.'
    );
  }

  if (party.fromMaster) {
    notes.push(
      "The party's address, GSTIN and state are read from the " +
      (kind.partyType === 'CUSTOMER' ? 'customer' : 'vendor') +
      ' master as it stands today. The document never stored them, so if the master has ' +
      'changed since, this block has changed with it.'
    );
  }
  if (!party.found && party.id) {
    notes.push('Party ' + party.id + ' is no longer in the master, so only the name recorded on the document is shown.');
  }
  if (party.renamedSince) {
    notes.push('The master now calls this party "' + party.nameNow + '". The document keeps the name it was issued under.');
  }

  if (tax.hsnMissing) {
    notes.push('Some items have no HSN code in the item master, so the HSN summary shows them as "(not set)".');
  }

  if (!totals.matchesLines) {
    notes.push(
      'The lines add up to ' + fmtMoneyPlain_(totals.grandFromLines) + ' but the document stores ' +
      fmtMoneyPlain_(totals.grandTotal) + '. The stored figure is printed. Check this document in the sheet.'
    );
  }

  if (totals.additional > 0) {
    notes.push('Additional charges are added after tax and carry no GST, so they sit outside the taxable value.');
  }

  if (cancelled) {
    notes.push('This document is cancelled. It is shown for the record only and must not be issued.');
  }

  var out = {
    kind: kind.code,
    title: kind.title,
    issuedByUs: !!kind.issuedByUs,
    id: id,
    cancelled: cancelled,
    status: str(header['Status']) || 'Active',
    copyLabel: str(payload && payload.copyLabel),
    copyLabels: DOC_COPY_LABELS,

    number: str(header[kind.numberField]),
    numberLabel: kind.numberLabel,
    date: toIsoDate(header[kind.dateField]),
    invoiceDate: toIsoDate(header['Invoice Date']),
    against: kind.againstField ? str(header[kind.againstField]) : '',
    againstLabel: kind.againstLabel || '',

    company: company,
    party: party,
    partyFromMaster: party.fromMaster,
    placeOfSupply: party.state || '',
    placeOfSupplyCode: party.stateCode || '',

    interState: mode.interState,
    interStateDecided: mode.decided,

    lines: lines,
    totals: totals,
    taxBySlab: tax.bySlab,
    taxByHsn: tax.byHsn,

    money: kind.hasMoney ? {
      label: kind.settledLabel,
      settled: money(header[kind.settledField]),
      balance: money(header['Balance Amount']),
      paymentStatus: str(header['Payment Status'])
    } : null,

    reason: str(header['Reason']),
    remarks: str(header['Remarks']),
    salesperson: str(header['Salesperson']),
    batchId: str(header['Batch ID']),
    createdBy: str(header['Created By']),
    createdAt: str(header['Created At']),
    notes: notes
  };

  audit(session.email, 'DOCUMENT_PRINT', kind.headerTab, id, null,
        { kind: kind.code, copy: out.copyLabel }, 'api');

  return out;
}

/* ---------------- finding a document ---------------- */

/**
 * A page of documents of one kind, newest first.
 *
 * payload: { kind, search, from, to, status, page, pageSize }
 */
function documentList(payload, session) {
  var kind = docKind_(payload && payload.kind);
  var search = normKey(payload && payload.search);
  var status = normKey(payload && payload.status);
  var from = toIsoDate(payload && payload.from);
  var to = toIsoDate(payload && payload.to);

  /* A voucher list is money, so it follows the same rule as the voucher
     itself. A goods list is filtered to the documents this user owns whole. */
  if (kind.isVoucher) requireAllModules_(session, kind.title + 's');

  var visibleDocs = (!kind.isVoucher && kind.detailTab && kind.linkField)
    ? allowedDocIds_(session, kind.detailTab, kind.linkField)
    : null;

  var rows = dbRead(kind.headerTab).filter(function (r) {
    if (visibleDocs && !visibleDocs[str(r[kind.idField])]) return false;
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;

    var date = toIsoDate(r[kind.dateField]);
    if (from && date < from) return false;
    if (to && date > to) return false;

    if (!search) return true;
    return normKey(r[kind.idField]).indexOf(search) !== -1 ||
           normKey(r[kind.partyNameField]).indexOf(search) !== -1 ||
           normKey(r[kind.numberField]).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    var d = String(toIsoDate(b[kind.dateField])).localeCompare(String(toIsoDate(a[kind.dateField])));
    return d !== 0 ? d : String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, payload && payload.page, payload && payload.pageSize);

  page.rows = page.rows.map(function (r) {
    return {
      kind: kind.code,
      id: str(r[kind.idField]),
      number: str(r[kind.numberField]),
      date: toIsoDate(r[kind.dateField]),
      partyId: str(r[kind.partyIdField]),
      partyName: str(r[kind.partyNameField]),
      amount: kind.isVoucher ? money(r[kind.amountField]) : money(r['Grand Total']),
      status: str(r['Status']) || 'Active',
      cancelled: normKey(r['Status']) === 'cancelled'
    };
  });

  page.kind = kind.code;
  page.title = kind.title;
  page.scope = {
    modules: sessionModules_(session),
    moduleLabels: sessionModuleLabels_(session),
    all: !visibleDocs
  };
  return page;
}

/** What the documents screen offers. */
function documentOptions(payload, session) {
  var allModules = sessionHasAllModules_(session);

  return {
    /* Vouchers are left out for a department user rather than offered and
       then refused when they click. */
    kinds: DOC_KIND_ORDER.filter(function (code) {
      return allModules || !DOC_KINDS[code].isVoucher;
    }).map(function (code) {
      var k = DOC_KINDS[code];
      return {
        code: code,
        title: k.title,
        issuedByUs: !!k.issuedByUs,
        isVoucher: !!k.isVoucher,
        numberLabel: k.numberLabel
      };
    }),
    copyLabels: DOC_COPY_LABELS,
    company: docCompany_(),
    scope: {
      modules: sessionModules_(session),
      moduleLabels: sessionModuleLabels_(session),
      all: allModules
    },
    today: today_()
  };
}

/* ---------------- self test ---------------- */

/**
 * Checks the two things in this file that could silently drift.
 *
 * Run from the editor, not over the API. Returns a list of failures; an empty
 * list means both held.
 */
function docSelfTest_() {
  var failures = [];

  function eq(label, got, want) {
    if (String(got) !== String(want)) failures.push(label + ': got ' + got + ', wanted ' + want);
  }

  // Words, including the cases that break naive implementations.
  eq('zero', amountInWords_(0), 'Rupees Zero Only');
  eq('paise', amountInWords_(0.5), 'Rupees Zero and Fifty Paise Only');
  eq('rounds to a rupee', amountInWords_(0.999), 'Rupees One Only');
  eq('teen', amountInWords_(15), 'Rupees Fifteen Only');
  eq('hundred', amountInWords_(100), 'Rupees One Hundred Only');
  eq('indian grouping', amountInWords_(123456), 'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only');
  eq('crore', amountInWords_(10000000), 'Rupees One Crore Only');
  eq('full', amountInWords_(1234567.89),
     'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only');
  eq('negative', amountInWords_(-5), 'Minus Rupees Five Only');

  // The return split must match the arithmetic the reports use.
  [[100, 18], [0.05, 18], [33.33, 5], [1, 3], [999.99, 28], [7, 12]].forEach(function (c) {
    var taxable = c[0], rate = c[1];
    var mine = docReturnLineTax_(taxable, rate, false);

    // Exactly what gstFromReturnLines_ in Reports.gs does.
    var tax = money(money(taxable) * num(rate) / 100);
    var cgst = money(tax / 2);
    var sgst = money(tax - cgst);

    eq('split cgst ' + taxable + '@' + rate, mine.cgst, cgst);
    eq('split sgst ' + taxable + '@' + rate, mine.sgst, sgst);
    eq('split adds up ' + taxable + '@' + rate, money(mine.cgst + mine.sgst), tax);
  });

  // Inter-state must be read from the stored tax, never guessed.
  eq('igst means inter-state', docInterState_({ 'IGST Amount': 18, 'CGST Amount': 0, 'SGST Amount': 0 }).interState, true);
  eq('cgst means intra-state', docInterState_({ 'IGST Amount': 0, 'CGST Amount': 9, 'SGST Amount': 9 }).interState, false);
  eq('no tax is undecided', docInterState_({ 'IGST Amount': 0, 'CGST Amount': 0, 'SGST Amount': 0 }).decided, false);

  Logger.log(failures.length ? 'docSelfTest_ FAILED:\n' + failures.join('\n') : 'docSelfTest_: all clear');
  return failures;
}
