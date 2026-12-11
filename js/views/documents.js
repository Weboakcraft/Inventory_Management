/**
 * documents.js — M8: the documents screen.
 *
 * Pick a kind, find the document, open it, print it.
 *
 * Four rules this screen keeps.
 *
 *   Every figure comes from the server, which read it off the stored
 *   transaction. Nothing here adds anything up, so a printed invoice cannot
 *   disagree with the books or with the GST report.
 *
 *   A document says what it is. A purchase prints as a Purchase Record with
 *   the vendor as the issuer, never as a tax invoice from us. The signature
 *   block appears only on documents Oakcraft actually issues.
 *
 *   A cancelled document still opens, and says so across its face. Hiding it
 *   would lose the record; printing it clean would be a lie.
 *
 *   The server's notes are always shown, on screen and on paper. They are
 *   where the document admits what it could not know — that the party's
 *   address comes from the master as it stands today, that a return's line
 *   split was rebuilt, that the lines and the stored total disagree.
 */

import { api } from '../api.js';
import {
  el, esc, toast, withBusy, emptyState, skeletonRows,
  fmtMoney, fmtNum, fmtDate
} from '../ui.js';

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

/* ---------------- state ---------------- */

let opts = null;          // documents.options
let kind = 'SALES';
let copyLabel = '';
let openDoc = null;       // the document currently rendered

/* ---------------- small building blocks ---------------- */

const row = (label, value, mono = false) => `
  <div class="row" style="justify-content:space-between;gap:16px">
    <span class="muted small">${esc(label)}</span>
    <span class="${mono ? 'mono' : ''}">${value === '' || value === null || value === undefined ? '—' : esc(String(value))}</span>
  </div>`;

function card(title, bodyHtml, cls = '') {
  return el(`
    <section class="card ${cls}">
      ${title ? `<div class="card-head"><h3 class="page-title">${esc(title)}</h3></div>` : ''}
      <div class="card-body">${bodyHtml}</div>
    </section>`);
}

/** The server's caveats. Never hidden, and printed with the document. */
function notesCard(notes) {
  if (!notes || !notes.length) return el('<div></div>');
  return card('About this document', `
    <ul style="margin:0;padding-left:18px;display:grid;gap:6px">
      ${notes.map((n) => `<li class="small muted">${esc(n)}</li>`).join('')}
    </ul>`, 'doc-notes');
}

function table(headers, rows, aligns = []) {
  if (!rows.length) return '<p class="muted small">Nothing to show.</p>';
  const align = (i) => (aligns[i] === 'num' ? ' class="num"' : '');
  return `
    <div class="table-wrap">
      <table class="tbl">
        <thead><tr>${headers.map((h, i) => `<th${align(i)}>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>${r.map((c, i) => `<td${align(i)}>${c}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/* ---------------- the printable document ---------------- */

function partyBlock(heading, p) {
  const lines = [
    p.address, [p.city, p.pincode].filter(Boolean).join(' '),
    [p.state, p.stateCode ? `(${p.stateCode})` : ''].filter(Boolean).join(' '),
    p.gstin ? `GSTIN: ${p.gstin}` : '',
    p.mobile ? `Mobile: ${p.mobile}` : ''
  ].filter(Boolean);

  return `
    <div class="doc-party">
      <div class="muted small doc-party-head">${esc(heading)}</div>
      <div class="doc-party-name">${esc(p.name || '—')}</div>
      ${lines.map((l) => `<div class="small">${esc(l)}</div>`).join('')}
      ${p.found === false && p.id ? `<div class="small" style="color:var(--warning)">Not in the master any more</div>` : ''}
    </div>`;
}

function linesTable(d) {
  const inter = d.interState;
  const headers = ['#', 'Item', 'HSN', 'Qty', 'UOM', 'Rate', 'Disc', 'Taxable', 'GST%'];
  const aligns  = ['', '', '', 'num', '', 'num', 'num', 'num', 'num'];

  if (inter) { headers.push('IGST'); aligns.push('num'); }
  else { headers.push('CGST', 'SGST'); aligns.push('num', 'num'); }
  headers.push('Total'); aligns.push('num');

  const rows = d.lines.map((l) => {
    const cells = [
      String(l.lineNo),
      `<div>${esc(l.itemName || l.itemCode)}</div>${l.description ? `<div class="small muted">${esc(l.description)}</div>` : ''}`,
      esc(l.hsn || '—'),
      fmtNum(l.quantity),
      esc(l.uom || ''),
      fmtMoney(l.rate),
      l.discountAmount ? fmtMoney(l.discountAmount) : '—',
      fmtMoney(l.taxable),
      `${l.gstRate}%`
    ];
    if (inter) cells.push(fmtMoney(l.igst));
    else cells.push(fmtMoney(l.cgst), fmtMoney(l.sgst));
    cells.push(fmtMoney(l.lineTotal));
    return cells;
  });

  return table(headers, rows, aligns);
}

function totalsBlock(d) {
  const t = d.totals;
  const bits = [];

  bits.push(row('Gross', fmtMoney(t.gross)));
  if (t.discount) bits.push(row('Discount', `− ${fmtMoney(t.discount)}`));
  bits.push(row('Taxable value', fmtMoney(t.taxable)));

  if (d.interState) {
    if (t.igst) bits.push(row('IGST', fmtMoney(t.igst)));
  } else {
    if (t.cgst) bits.push(row('CGST', fmtMoney(t.cgst)));
    if (t.sgst) bits.push(row('SGST', fmtMoney(t.sgst)));
  }

  if (t.additional) bits.push(row('Additional charges (after tax, no GST)', fmtMoney(t.additional)));
  if (t.roundOff) bits.push(row('Round off', fmtMoney(t.roundOff)));

  return `
    <div class="doc-totals">
      ${bits.join('')}
      <div class="row doc-grand" style="justify-content:space-between;gap:16px">
        <strong>Grand total</strong><strong>${fmtMoney(t.grandTotal)}</strong>
      </div>
      <div class="small muted doc-words">${esc(t.inWords)}</div>
      ${t.matchesLines ? '' : `
        <div class="small" style="color:var(--danger);margin-top:6px">
          The lines add up to ${fmtMoney(t.grandFromLines)}, which is not the stored total.
        </div>`}
    </div>`;
}

function taxSummary(d) {
  if (!d.taxBySlab?.length) return '';

  const slabHeaders = d.interState
    ? ['GST%', 'Taxable', 'IGST', 'Tax']
    : ['GST%', 'Taxable', 'CGST', 'SGST', 'Tax'];

  const slabRows = d.taxBySlab.map((s) => {
    const cells = [`${s.gstRate}%`, fmtMoney(s.taxable)];
    if (d.interState) cells.push(fmtMoney(s.igst));
    else cells.push(fmtMoney(s.cgst), fmtMoney(s.sgst));
    cells.push(fmtMoney(s.tax));
    return cells;
  });

  const hsnRows = (d.taxByHsn || []).map((h) => [
    esc(h.hsn), fmtNum(h.quantity), fmtMoney(h.taxable), fmtMoney(h.tax)
  ]);

  return `
    <div class="grid grid-2 doc-tax-summary">
      <div>
        <div class="muted small" style="margin-bottom:6px">Rate-wise</div>
        ${table(slabHeaders, slabRows, slabHeaders.map((_, i) => (i ? 'num' : '')))}
      </div>
      <div>
        <div class="muted small" style="margin-bottom:6px">HSN-wise</div>
        ${table(['HSN', 'Qty', 'Taxable', 'Tax'], hsnRows, ['', 'num', 'num', 'num'])}
      </div>
    </div>`;
}

/** The document itself, laid out for paper. */
function renderDocument(d) {
  const wrap = el('<div class="doc-sheet"></div>');

  const fromUs = d.issuedByUs;
  const fromParty = fromUs ? d.company : d.party;
  const toParty = fromUs ? d.party : d.company;

  wrap.appendChild(el(`
    <header class="doc-head">
      <div>
        <div class="doc-title">${esc(d.title)}</div>
        ${d.copyLabel ? `<div class="small muted">${esc(d.copyLabel)}</div>` : ''}
        ${d.cancelled ? '<div class="doc-cancelled-tag">CANCELLED</div>' : ''}
      </div>
      <div class="doc-meta">
        ${row(d.numberLabel || 'Number', d.number, true)}
        ${row('Date', fmtDate(d.date))}
        ${d.invoiceDate && d.invoiceDate !== d.date ? row('Invoice date', fmtDate(d.invoiceDate)) : ''}
        ${row('Document ID', d.id, true)}
        ${d.against ? row(d.againstLabel || 'Against', d.against, true) : ''}
        ${d.placeOfSupply ? row('Place of supply', `${d.placeOfSupply}${d.placeOfSupplyCode ? ` (${d.placeOfSupplyCode})` : ''}`) : ''}
      </div>
    </header>`));

  if (d.cancelled) {
    wrap.appendChild(el(`
      <div class="doc-banner doc-banner-danger">
        This document is cancelled. It is kept for the record and must not be issued.
      </div>`));
  }

  if (!fromUs) {
    wrap.appendChild(el(`
      <div class="doc-banner doc-banner-warn">
        Our record of the vendor's invoice. This is not a tax invoice issued by
        ${esc(d.company.name)} and must not be given to a customer.
      </div>`));
  }

  wrap.appendChild(el(`
    <div class="doc-parties">
      ${partyBlock(fromUs ? 'From' : 'From (issued by)', fromParty)}
      ${partyBlock(fromUs ? 'To' : 'To (us)', toParty)}
    </div>`));

  if (d.lines) {
    wrap.appendChild(el(`<div class="doc-lines">${linesTable(d)}</div>`));
    wrap.appendChild(el(`<div class="doc-foot">${taxSummary(d)}${totalsBlock(d)}</div>`));

    if (d.money) {
      wrap.appendChild(el(`
        <div class="doc-money">
          ${row(d.money.label, fmtMoney(d.money.settled))}
          ${row('Balance', fmtMoney(d.money.balance))}
          ${row('Status', d.money.paymentStatus)}
        </div>`));
    }
  } else {
    // A voucher: one amount, no lines, no tax.
    wrap.appendChild(el(`
      <div class="doc-voucher">
        ${row('Mode', d.paymentMode)}
        <div class="row doc-grand" style="justify-content:space-between;gap:16px">
          <strong>Amount</strong><strong>${fmtMoney(d.amount)}</strong>
        </div>
        <div class="small muted doc-words">${esc(d.amountInWords)}</div>
      </div>`));
  }

  if (d.reason) wrap.appendChild(el(`<div class="small doc-reason"><span class="muted">Reason: </span>${esc(d.reason)}</div>`));
  if (d.remarks) wrap.appendChild(el(`<div class="small doc-reason"><span class="muted">Remarks: </span>${esc(d.remarks)}</div>`));

  if (fromUs) {
    wrap.appendChild(el(`
      <div class="doc-sign">
        <div class="small muted">For ${esc(d.company.name)}</div>
        <div class="doc-sign-line"></div>
        <div class="small">Authorised Signatory</div>
      </div>`));
  }

  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ---------------- the screen ---------------- */

export async function renderDocuments(state) {
  const page = el('<div class="page"></div>');

  if (!can(state, 'DOCUMENT')) {
    page.appendChild(emptyState({
      icon: '🔒',
      title: 'Not available to your role',
      message: 'Documents need the DOCUMENT permission. Ask an administrator.'
    }));
    return page;
  }

  page.appendChild(el('<h2 class="page-title">Documents</h2>'));

  const pickerHost = el('<div class="card"><div class="card-body" id="doc-picker"></div></div>');
  const filterHost = el('<div></div>');
  const listHost = el('<div></div>');
  const viewHost = el('<div id="doc-view"></div>');
  page.append(pickerHost, filterHost, listHost, viewHost);

  try {
    opts = await api.documentOptions();
  } catch (err) {
    page.appendChild(card('', `<p class="small" style="color:var(--danger)">Could not load this — ${esc(err.message)}</p>`));
    return page;
  }

  /* ---- kind picker ---- */
  const picker = pickerHost.querySelector('#doc-picker');
  const drawPicker = () => {
    picker.innerHTML = `
      <div class="row" style="flex-wrap:wrap;gap:8px">
        ${opts.kinds.map((k) => `
          <button class="btn btn-sm ${k.code === kind ? 'btn-primary' : 'btn-ghost'}" data-kind="${k.code}">
            ${esc(k.title)}${k.issuedByUs ? '' : ' <span class="small muted">(our record)</span>'}
          </button>`).join('')}
      </div>`;
    picker.querySelectorAll('[data-kind]').forEach((b) => {
      b.addEventListener('click', () => {
        kind = b.dataset.kind;
        openDoc = null;
        viewHost.innerHTML = '';
        drawPicker();
        drawFilters();
        loadList();
      });
    });
  };

  /* ---- filters ---- */
  let search = '';
  let from = '';
  let to = '';
  let status = 'all';

  const drawFilters = () => {
    filterHost.innerHTML = '';
    const kindDef = opts.kinds.find((k) => k.code === kind) || {};
    filterHost.appendChild(card('', `
      <div class="grid grid-form">
        <label class="field">
          <span>Search</span>
          <input class="input" id="doc-search" placeholder="ID, ${esc((kindDef.numberLabel || 'number').toLowerCase())} or party" value="${esc(search)}">
        </label>
        <label class="field"><span>From</span><input class="input" type="date" id="doc-from" value="${esc(from)}"></label>
        <label class="field"><span>To</span><input class="input" type="date" id="doc-to" value="${esc(to)}"></label>
        <label class="field">
          <span>Status</span>
          <select class="select" id="doc-status">
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
        <div class="field"><span>&nbsp;</span><button class="btn btn-primary" id="doc-find">Find</button></div>
      </div>`));

    filterHost.querySelector('#doc-status').value = status;
    filterHost.querySelector('#doc-find').addEventListener('click', (e) => {
      search = filterHost.querySelector('#doc-search').value.trim();
      from = filterHost.querySelector('#doc-from').value;
      to = filterHost.querySelector('#doc-to').value;
      status = filterHost.querySelector('#doc-status').value;
      withBusy(e.currentTarget, loadList);
    });
    filterHost.querySelector('#doc-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') filterHost.querySelector('#doc-find').click();
    });
  };

  /* ---- the list ---- */
  async function loadList() {
    listHost.innerHTML = '';
    const busy = card('', skeletonRows(4).outerHTML);
    listHost.appendChild(busy);

    let page1;
    try {
      page1 = await api.documentList({ kind, search, from, to, status, page: 1, pageSize: 25 });
    } catch (err) {
      listHost.innerHTML = '';
      listHost.appendChild(card('', `<p class="small" style="color:var(--danger)">Could not load this — ${esc(err.message)}</p>`));
      return;
    }

    listHost.innerHTML = '';

    if (!page1.rows.length) {
      listHost.appendChild(card('', emptyState({
        icon: '📄',
        title: 'Nothing found',
        message: 'No document of this kind matches. Once entries are made they will appear here.'
      }).outerHTML));
      return;
    }

    const rows = page1.rows.map((r) => [
      `<button class="btn btn-sm btn-ghost mono" data-open="${esc(r.id)}">${esc(r.id)}</button>`,
      esc(r.number || '—'),
      fmtDate(r.date),
      esc(r.partyName || '—'),
      fmtMoney(r.amount),
      r.cancelled ? '<span class="pill pill-danger">Cancelled</span>' : '<span class="pill pill-success">Active</span>'
    ]);

    const listCard = card(`${page1.title} — ${page1.total ?? page1.rows.length} found`,
      table(['ID', 'Number', 'Date', 'Party', 'Amount', 'Status'], rows, ['', '', '', '', 'num', '']));
    listHost.appendChild(listCard);

    listCard.querySelectorAll('[data-open]').forEach((b) => {
      b.addEventListener('click', (e) => withBusy(e.currentTarget, () => openById(b.dataset.open)));
    });
  }

  /* ---- open one ---- */
  async function openById(id) {
    viewHost.innerHTML = '';
    let d;
    try {
      d = await api.documentGet(kind, id, copyLabel ? { copyLabel } : {});
    } catch (err) {
      viewHost.appendChild(card('', `<p class="small" style="color:var(--danger)">Could not open this — ${esc(err.message)}</p>`));
      return;
    }

    openDoc = d;

    const bar = el(`
      <div class="card doc-toolbar">
        <div class="card-body row" style="justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div class="row" style="gap:8px;align-items:center">
            <span class="muted small">Copy</span>
            <select class="select" id="doc-copy" style="max-width:260px">
              <option value="">(none)</option>
              ${(d.copyLabels || opts.copyLabels || []).map((c) => `<option value="${esc(c)}" ${c === d.copyLabel ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="row" style="gap:8px">
            <button class="btn btn-ghost" id="doc-close">Close</button>
            <button class="btn btn-primary" id="doc-print">Print</button>
          </div>
        </div>
      </div>`);

    viewHost.appendChild(bar);
    viewHost.appendChild(renderDocument(d));

    bar.querySelector('#doc-copy').addEventListener('change', (e) => {
      copyLabel = e.target.value;
      openById(id);
    });
    bar.querySelector('#doc-close').addEventListener('click', () => {
      openDoc = null;
      viewHost.innerHTML = '';
    });
    bar.querySelector('#doc-print').addEventListener('click', () => {
      if (d.cancelled && !window.confirm('This document is cancelled. Print it anyway, for the record?')) return;
      document.body.classList.add('printing-doc');
      const cleanup = () => {
        document.body.classList.remove('printing-doc');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      window.print();
      // Some browsers never fire afterprint; do not leave the page stuck.
      setTimeout(cleanup, 1500);
    });

    viewHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  drawPicker();
  drawFilters();
  await loadList();

  return page;
}
