/**
 * reports.js — M7: the reports screen.
 *
 * Six reports behind one picker, with one period control that changes shape
 * depending on what the chosen report answers to: a date range, a single
 * as-on date, or nothing.
 *
 * Two rules this screen keeps:
 *
 *   Every figure comes from the server. Nothing here adds anything up on its
 *   own, so a total on screen cannot disagree with the same total in the CSV.
 *
 *   The server's notes are always shown. They are where a report says what it
 *   could not value, what it had to assume, and what it is not. A report that
 *   hides its own caveats is worse than no report, so they are not tucked
 *   behind a tooltip.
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

/* ---------------- dates ---------------- */

const parseIso = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
};
const isoOf = (dt) => dt.toISOString().slice(0, 10);

const addDays = (s, n) => {
  const d = parseIso(s);
  d.setUTCDate(d.getUTCDate() + n);
  return isoOf(d);
};

const monthStart = (s) => `${String(s).slice(0, 8)}01`;

const lastMonth = (s) => {
  const d = parseIso(monthStart(s));
  d.setUTCMonth(d.getUTCMonth() - 1);
  const from = isoOf(d);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);                 // the day before the 1st: last day of that month
  return { from, to: isoOf(d) };
};

/* ---------------- small building blocks ---------------- */

/** A figure that may be negative, coloured only when it is. */
const signed = (v, fmt = fmtMoney) => {
  const n = Number(v) || 0;
  const colour = n < 0 ? 'color:var(--danger)' : '';
  return `<span style="${colour}">${esc(fmt(n))}</span>`;
};

function kpi(tiles) {
  return el(`
    <div class="grid grid-kpi">
      ${tiles.map((t) => `
        <div class="card"><div class="card-body">
          <div class="small muted">${esc(t.label)}</div>
          <div style="font-size:24px;font-weight:700">${t.html || esc(t.value)}</div>
          <div class="small muted">${esc(t.sub || '')}</div>
        </div></div>
      `).join('')}
    </div>
  `);
}

/**
 * A table. `cols` are { label, align, cell } where cell returns HTML for one
 * row, so a column decides its own formatting in one place.
 */
function table(cols, rows, { foot } = {}) {
  if (!rows.length) return emptyState({ icon: '📄', title: 'Nothing in this period' });

  return el(`
    <div class="table-wrap">
      <table class="tbl">
        <thead><tr>${cols.map((c) =>
          `<th class="${c.align === 'num' ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>${cols.map((c) =>
            `<td class="${c.align === 'num' ? 'num' : ''}">${c.cell(r)}</td>`).join('')}</tr>`).join('')}
        </tbody>
        ${foot ? `<tfoot><tr>${cols.map((c) =>
          `<td class="${c.align === 'num' ? 'num' : ''}"><b>${foot(c) ?? ''}</b></td>`).join('')}</tr></tfoot>` : ''}
      </table>
    </div>
  `);
}

function card(title, bodyNode, { sub = '', flush = false } = {}) {
  const node = el(`
    <div class="card">
      <div class="card-head"><h3>${esc(title)}</h3><span class="small muted">${esc(sub)}</span></div>
      ${flush ? '<div data-slot></div>' : '<div class="card-body" data-slot></div>'}
    </div>
  `);
  node.querySelector('[data-slot]').appendChild(bodyNode);
  return node;
}

/** What the report says about itself. Never hidden. */
function notesCard(notes) {
  if (!notes || !notes.length) return el('<div></div>');
  return el(`
    <div class="card"><div class="card-body">
      <div class="small muted" style="font-weight:600;margin-bottom:6px">About these figures</div>
      <ul class="small muted" style="margin:0;padding-left:18px;line-height:1.8">
        ${notes.map((n) => `<li>${esc(n)}</li>`).join('')}
      </ul>
    </div></div>
  `);
}

/* ---------------- the screen ---------------- */

export async function renderReports(state) {
  if (!can(state, 'REPORT')) {
    return el(`
      <div class="card"><div class="card-body">
        <div class="empty">
          <div class="empty-icon">🔒</div>
          <div class="empty-title">Reports are not open to your role</div>
          <div class="small">Your role is ${esc(state.user?.role || '')}. Ask an administrator for report access.</div>
        </div>
      </div></div>
    `);
  }

  const options = await api.reportOptions();

  const page = el('<div class="col" style="gap:16px"></div>');

  /* ---- the picker ---- */

  const picker = el(`
    <div class="card"><div class="card-body col" style="gap:12px">
      <div class="row wrap" style="gap:6px" data-reports>
        ${options.reports.map((r) =>
          `<button class="btn btn-sm" data-report="${esc(r.id)}">${esc(r.label)}</button>`).join('')}
      </div>
      <div class="row wrap" style="gap:12px;align-items:flex-end">
        <span class="small muted" style="flex:1;min-width:220px" data-blurb></span>

        <div class="row wrap" style="gap:12px;align-items:flex-end" data-range>
          <div class="field" style="min-width:150px">
            <label for="r-from">From</label>
            <input class="input" id="r-from" type="date" data-from />
          </div>
          <div class="field" style="min-width:150px">
            <label for="r-to">To</label>
            <input class="input" id="r-to" type="date" data-to />
          </div>
          <div class="field" style="min-width:160px">
            <label for="r-preset">Quick period</label>
            <select class="select" id="r-preset" data-preset>
              <option value="">Choose…</option>
              <option value="fy">This financial year</option>
              <option value="month">This month</option>
              <option value="lastmonth">Last month</option>
              <option value="30">Last 30 days</option>
            </select>
          </div>
        </div>

        <div class="field" style="min-width:150px" data-ason>
          <label for="r-ason">As on</label>
          <input class="input" id="r-ason" type="date" data-asondate />
        </div>

        <div class="field" style="min-width:160px" data-kindbox>
          <label for="r-kind">Show</label>
          <select class="select" id="r-kind" data-kind>
            <option value="RECEIVABLE">Receivables — customers owe us</option>
            <option value="PAYABLE">Payables — we owe vendors</option>
          </select>
        </div>

        <div class="row" style="gap:8px">
          <button class="btn btn-primary btn-sm" data-run>Run</button>
          <button class="btn btn-sm" data-export>Export CSV</button>
        </div>
      </div>
    </div></div>
  `);

  const host = el('<div class="col" style="gap:16px"></div>');
  page.append(picker, host);

  /* ---- state of the controls ---- */

  const params = {
    report: 'summary',
    from: options.fyFrom,
    to: options.today,
    asOn: options.today,
    kind: 'RECEIVABLE'
  };

  const $ = (sel) => picker.querySelector(sel);
  const fromEl = $('[data-from]');
  const toEl = $('[data-to]');
  const asOnEl = $('[data-asondate]');
  const kindEl = $('[data-kind]');

  fromEl.value = params.from;
  toEl.value = params.to;
  asOnEl.value = params.asOn;

  const spec = () => options.reports.find((r) => r.id === params.report);

  const paintControls = () => {
    const r = spec();
    picker.querySelectorAll('[data-report]').forEach((b) => {
      const on = b.dataset.report === params.report;
      b.className = 'btn btn-sm' + (on ? ' btn-primary' : '');
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    $('[data-blurb]').textContent = r?.blurb || '';
    $('[data-range]').style.display = r?.period === 'RANGE' ? '' : 'none';
    $('[data-ason]').style.display = r?.period === 'AS_ON' ? '' : 'none';
    $('[data-kindbox]').style.display = params.report === 'ageing' ? '' : 'none';
  };

  /** Reads the inputs into params, refusing a range that runs backwards. */
  const readControls = () => {
    params.from = fromEl.value || options.fyFrom;
    params.to = toEl.value || options.today;
    params.asOn = asOnEl.value || options.today;
    params.kind = kindEl.value;

    if (spec()?.period === 'RANGE' && params.from > params.to) {
      toast('The period ends before it starts. Check the dates.', 'warn');
      return false;
    }
    return true;
  };

  /** Only the arguments this report actually uses, so a stale date is never sent. */
  const payloadFor = () => {
    const r = spec();
    if (r?.period === 'RANGE') return { from: params.from, to: params.to };
    if (r?.period === 'AS_ON') {
      return params.report === 'ageing'
        ? { asOn: params.asOn, kind: params.kind }
        : { asOn: params.asOn };
    }
    return {};
  };

  const RENDERERS = {
    summary: renderSummary,
    gst: renderGst,
    ageing: renderAgeing,
    stockValuation: renderValuation,
    itemMovement: renderMovement,
    profitability: renderProfit
  };

  const run = async () => {
    if (!readControls()) return;
    paintControls();
    host.replaceChildren(skeletonRows(5));
    try {
      const node = await RENDERERS[params.report](payloadFor());
      host.replaceChildren(node);
    } catch (err) {
      host.replaceChildren(el(`
        <div class="card"><div class="card-body">
          <div class="empty">
            <div class="empty-icon">⚠</div>
            <div class="empty-title">Could not build this report</div>
            <div class="small">${esc(err.message)}</div>
          </div>
        </div></div>
      `));
    }
  };

  picker.querySelectorAll('[data-report]').forEach((b) => {
    b.onclick = () => { params.report = b.dataset.report; run(); };
  });

  $('[data-preset]').onchange = (e) => {
    const v = e.target.value;
    if (!v) return;
    if (v === 'fy') { fromEl.value = options.fyFrom; toEl.value = options.today; }
    if (v === 'month') { fromEl.value = monthStart(options.today); toEl.value = options.today; }
    if (v === 'lastmonth') {
      const lm = lastMonth(options.today);
      fromEl.value = lm.from; toEl.value = lm.to;
    }
    if (v === '30') { fromEl.value = addDays(options.today, -29); toEl.value = options.today; }
    e.target.value = '';
    run();
  };

  $('[data-run]').onclick = () => run();
  kindEl.onchange = () => run();
  [fromEl, toEl, asOnEl].forEach((input) => { input.onchange = () => run(); });

  $('[data-export]').onclick = (e) => withBusy(e.currentTarget, async () => {
    if (!readControls()) return;
    try {
      const file = await api.reportExport({ report: params.report, ...payloadFor() });
      if (!file.rows) {
        toast('There is nothing in this period to export.', 'warn');
        return;
      }
      download(file.filename, file.csv);
      toast(`${file.rows} rows exported to ${file.filename}.`, 'good');
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  paintControls();
  await run();
  return page;
}

/** Hands the CSV to the browser. The BOM is what makes Excel read it as UTF-8. */
function download(filename, csv) {
  const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ================= 1. period summary ================= */

async function renderSummary(payload) {
  const d = await api.reportSummary(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');

  wrap.appendChild(el(`
    <div class="card"><div class="card-body small muted">
      ${esc(fmtDate(d.period.from))} to ${esc(fmtDate(d.period.to))}
      · financial year ${esc(d.period.financialYear)}
    </div></div>
  `));

  wrap.appendChild(kpi([
    { label: 'Sales, net of returns', html: signed(d.net.salesValue),
      sub: `${d.sales.count} invoices · ${d.salesReturns.count} credit notes` },
    { label: 'Purchases, net of returns', html: signed(d.net.purchaseValue),
      sub: `${d.purchases.count} invoices · ${d.purchaseReturns.count} debit notes` },
    { label: 'Received', value: fmtMoney(d.receipts.amount),
      sub: `${d.receipts.count} receipts` },
    { label: 'Paid', value: fmtMoney(d.payments.amount),
      sub: `${d.payments.count} payments` }
  ]));

  const sections = [
    ['Purchases', d.purchases], ['Debit notes', d.purchaseReturns],
    ['Sales', d.sales], ['Credit notes', d.salesReturns]
  ];

  wrap.appendChild(card('Documents in this period', table([
    { label: 'Section', cell: (r) => esc(r[0]) },
    { label: 'Count', align: 'num', cell: (r) => fmtNum(r[1].count) },
    { label: 'Taxable', align: 'num', cell: (r) => fmtMoney(r[1].taxable) },
    { label: 'CGST', align: 'num', cell: (r) => fmtMoney(r[1].cgst) },
    { label: 'SGST', align: 'num', cell: (r) => fmtMoney(r[1].sgst) },
    { label: 'IGST', align: 'num', cell: (r) => fmtMoney(r[1].igst) },
    { label: 'Charges', align: 'num', cell: (r) => fmtMoney(r[1].additional) },
    { label: 'Round off', align: 'num', cell: (r) => signed(r[1].roundOff) },
    { label: 'Grand total', align: 'num', cell: (r) => fmtMoney(r[1].grandTotal) }
  ], sections), { flush: true }));

  const payable = d.tax.direction === 'PAYABLE';
  wrap.appendChild(el(`
    <div class="card"><div class="card-body">
      <div class="row wrap" style="gap:24px;align-items:flex-end">
        <div>
          <div class="small muted">Tax on outward supplies</div>
          <div style="font-size:20px;font-weight:700">${signed(d.tax.outward)}</div>
        </div>
        <div>
          <div class="small muted">Input credit on inward supplies</div>
          <div style="font-size:20px;font-weight:700">${signed(d.tax.inward)}</div>
        </div>
        <div>
          <div class="small muted">Net tax ${payable ? 'payable' : 'credit'}</div>
          <div style="font-size:24px;font-weight:700">${esc(fmtMoney(Math.abs(d.tax.net)))}</div>
        </div>
        <span class="pill ${payable ? 'pill-warning' : 'pill-success'}">
          ${payable ? 'Payable' : 'Credit'}
        </span>
      </div>
      <div class="small muted" style="margin-top:10px">${esc(d.tax.note)}</div>
    </div></div>
  `));

  if (d.payments.modes.length || d.receipts.modes.length) {
    wrap.appendChild(card('How money moved', el(`
      <div class="grid grid-2">
        ${[['Paid to vendors', d.payments], ['Received from customers', d.receipts]].map(([label, m]) => `
          <div>
            <div class="small muted" style="font-weight:600;margin-bottom:6px">${esc(label)}</div>
            ${m.modes.length ? m.modes.map((x) => `
              <div class="row" style="justify-content:space-between;padding:4px 0">
                <span class="small">${esc(x.mode)}</span>
                <span class="small num">${esc(fmtMoney(x.amount))}</span>
              </div>`).join('') : '<div class="small muted">Nothing in this period</div>'}
            ${m.onAccount ? `<div class="small muted" style="margin-top:6px">
              ${esc(fmtMoney(m.onAccount))} of this is on account, against no invoice.
            </div>` : ''}
          </div>
        `).join('')}
      </div>
    `)));
  }

  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ================= 2. GST summary ================= */

const slabCols = [
  { label: 'GST rate', cell: (s) => `${esc(fmtNum(s.gstRate))}%` },
  { label: 'Taxable', align: 'num', cell: (s) => signed(s.taxable) },
  { label: 'CGST', align: 'num', cell: (s) => signed(s.cgst) },
  { label: 'SGST', align: 'num', cell: (s) => signed(s.sgst) },
  { label: 'IGST', align: 'num', cell: (s) => signed(s.igst) },
  { label: 'Total tax', align: 'num', cell: (s) => signed(s.tax) }
];

function slabTable(slabs, totals) {
  return table(slabCols, slabs, {
    foot: (c) => {
      if (c.label === 'GST rate') return 'Total';
      const key = { Taxable: 'taxable', CGST: 'cgst', SGST: 'sgst', IGST: 'igst', 'Total tax': 'tax' }[c.label];
      return key ? signed(totals[key]) : '';
    }
  });
}

function reconciliationNote(rec, what) {
  if (rec.agrees) {
    return `<div class="small muted">${esc(what)}: the lines and the invoice totals agree.
      Grand total ${esc(fmtMoney(rec.grandTotal))} = taxable ${esc(fmtMoney(rec.headerTaxable))}
      + tax ${esc(fmtMoney(rec.headerTax))}
      + charges ${esc(fmtMoney(rec.additionalCharges))}
      + round off ${esc(fmtMoney(rec.roundOff))}.</div>`;
  }
  return `<div class="small" style="color:var(--warning)">
    ${esc(what)}: the lines and the invoice totals do not agree —
    taxable differs by ${esc(fmtMoney(rec.taxableDifference))},
    tax by ${esc(fmtMoney(rec.taxDifference))}.
    Both figures are shown as they stand; neither has been adjusted to match the other.
  </div>`;
}

function gstSide(side) {
  const box = el('<div class="col" style="gap:12px"></div>');

  box.appendChild(el(`
    <div class="row wrap" style="gap:20px">
      <div><div class="small muted">Documents</div>
        <div style="font-weight:700">${esc(fmtNum(side.documents.count))}</div></div>
      <div><div class="small muted">${esc(side.returns.label)}</div>
        <div style="font-weight:700">${esc(fmtNum(side.returns.count))}</div></div>
      <div><div class="small muted">Net taxable</div>
        <div style="font-weight:700">${signed(side.net.totals.taxable)}</div></div>
      <div><div class="small muted">Net tax</div>
        <div style="font-weight:700">${signed(side.net.totals.tax)}</div></div>
    </div>
  `));

  const tabs = el('<div class="col" style="gap:14px"></div>');
  [['Net of returns', side.net.slabs, side.net.totals],
   ['Documents', side.documents.slabs, side.documents.totals],
   [side.returns.label, side.returns.slabs, side.returns.totals]].forEach(([label, slabs, totals]) => {
    tabs.appendChild(el(`<div class="small muted" style="font-weight:600">${esc(label)}</div>`));
    tabs.appendChild(slabs.length ? slabTable(slabs, totals)
      : el('<div class="small muted">Nothing in this period</div>'));
  });
  box.appendChild(tabs);

  box.appendChild(el(`
    <div class="col" style="gap:6px">
      ${reconciliationNote(side.reconciliation.documents, 'Documents')}
      ${reconciliationNote(side.reconciliation.returns, side.returns.label)}
    </div>
  `));

  return box;
}

async function renderGst(payload) {
  const d = await api.reportGst(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');
  const payable = d.net.direction === 'PAYABLE';

  wrap.appendChild(kpi([
    { label: 'Outward tax', html: signed(d.outward.net.totals.tax),
      sub: 'sales less credit notes' },
    { label: 'Input credit', html: signed(d.inward.net.totals.tax),
      sub: 'purchases less debit notes' },
    { label: `Net ${payable ? 'payable' : 'credit'}`, value: fmtMoney(Math.abs(d.net.tax)),
      sub: `CGST ${fmtMoney(d.net.cgst)} · SGST ${fmtMoney(d.net.sgst)} · IGST ${fmtMoney(d.net.igst)}` },
    { label: 'Period', value: `${fmtDate(d.period.from)}`, sub: `to ${fmtDate(d.period.to)}` }
  ]));

  wrap.appendChild(card('Outward supplies', gstSide(d.outward)));
  wrap.appendChild(card('Inward supplies', gstSide(d.inward)));
  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ================= 3. ageing ================= */

async function renderAgeing(payload) {
  const d = await api.reportAgeing(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');

  wrap.appendChild(kpi([
    { label: d.label, value: fmtMoney(d.totals.outstanding),
      sub: `${d.totals.invoices} invoices · ${d.totals.parties} ${d.partyLabel.toLowerCase()}s` },
    { label: 'Refund due the other way', value: fmtMoney(d.totals.refundDue),
      sub: 'settled for more than owed' },
    { label: 'On account', value: fmtMoney(d.totals.onAccount),
      sub: 'against no invoice' },
    { label: 'Net position', html: signed(d.totals.net),
      sub: `as on ${fmtDate(d.asOn)}` }
  ]));

  wrap.appendChild(card('By age', table([
    { label: 'Age', cell: (b) => esc(b.label) },
    { label: 'Invoices', align: 'num', cell: (b) => fmtNum(b.count) },
    { label: 'Amount', align: 'num', cell: (b) => fmtMoney(b.amount) },
    { label: 'Share', align: 'num',
      cell: (b) => (d.totals.outstanding > 0
        ? `${esc(fmtNum(Math.round((b.amount / d.totals.outstanding) * 100)))}%`
        : '—') }
  ], d.buckets), { flush: true }));

  if (!d.parties.length) {
    wrap.appendChild(card('Nothing outstanding', emptyState({
      icon: '✅',
      title: `No ${d.label.toLowerCase()} as on ${fmtDate(d.asOn)}`,
      message: 'Every invoice in this direction is settled.'
    })));
    wrap.appendChild(notesCard(d.notes));
    return wrap;
  }

  const partyList = el('<div class="col" style="gap:0"></div>');
  d.parties.forEach((party) => {
    const row = el(`
      <details style="border-bottom:1px solid var(--border)">
        <summary style="padding:12px;cursor:pointer">
          <span style="font-weight:600">${esc(party.partyName || party.partyId)}</span>
          <span class="small muted"> · ${esc(fmtNum(party.invoices.filter((i) => i.payable > 0).length))} open</span>
          <span class="small num" style="float:right">${esc(fmtMoney(party.outstanding))}</span>
        </summary>
        <div class="card-body" data-slot style="padding-top:0"></div>
      </details>
    `);

    const slot = row.querySelector('[data-slot]');
    slot.appendChild(table([
      { label: d.documentLabel, cell: (i) => `<span class="mono">${esc(i.documentId)}</span>` },
      { label: 'Invoice no.', cell: (i) => esc(i.invoiceNumber || '—') },
      { label: 'Dated', cell: (i) => `${esc(fmtDate(i.dateUsed))}<div class="small muted">${esc(i.dateUsedField)}</div>` },
      { label: 'Days', align: 'num', cell: (i) => fmtNum(i.days) },
      { label: 'Invoice', align: 'num', cell: (i) => fmtMoney(i.grandTotal) },
      { label: 'Returned', align: 'num', cell: (i) => (i.returnCredit ? fmtMoney(i.returnCredit) : '—') },
      { label: 'Settled', align: 'num', cell: (i) => fmtMoney(i.settled) },
      { label: 'Outstanding', align: 'num', cell: (i) => signed(i.payable) },
      { label: 'Age', cell: (i) => (i.payable > 0
        ? `<span class="pill">${esc(i.bucket)}</span>`
        : '<span class="pill pill-accent">refund due</span>') }
    ], party.invoices));

    if (party.onAccount > 0) {
      slot.appendChild(el(`
        <div class="small muted" style="margin-top:8px">
          ${esc(fmtMoney(party.onAccount))} is held on account against no invoice, so it has no age.
          Net position ${esc(fmtMoney(party.net))}.
        </div>
      `));
    }

    partyList.appendChild(row);
  });

  wrap.appendChild(card(`${d.label} by ${d.partyLabel.toLowerCase()}`, partyList,
    { sub: d.blurb, flush: true }));
  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ================= 4. stock valuation ================= */

async function renderValuation(payload) {
  const d = await api.reportStockValuation(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');

  wrap.appendChild(kpi([
    { label: 'Stock value', value: fmtMoney(d.totals.value),
      sub: `${d.totals.items} items with stock` },
    { label: 'Quantity on hand', value: fmtNum(d.totals.quantity),
      sub: `${d.categories.length} categories` },
    { label: 'Not valued', value: fmtNum(d.warnings.quantityNotValued),
      sub: `${d.warnings.itemsWithStockButNoRate} items with no purchase rate` },
    { label: 'Method', value: d.method === 'WEIGHTED_AVERAGE' ? 'Weighted average' : d.method,
      sub: d.methodMatches ? 'as set in Settings' : `Settings ask for ${d.methodRequested}` }
  ]));

  if (!d.methodMatches) {
    wrap.appendChild(el(`
      <div class="card"><div class="card-body small" style="color:var(--warning)">
        Settings ask for ${esc(d.methodRequested)} valuation, but only weighted average is
        implemented. These figures are weighted average. They are not ${esc(d.methodRequested)}.
      </div></div>
    `));
  }

  wrap.appendChild(card('By category', table([
    { label: 'Category', cell: (c) => esc(c.category) },
    { label: 'Items', align: 'num', cell: (c) => fmtNum(c.items) },
    { label: 'Quantity', align: 'num', cell: (c) => fmtNum(c.quantity) },
    { label: 'Value', align: 'num', cell: (c) => fmtMoney(c.value) }
  ], d.categories, {
    foot: (c) => ({
      Category: 'Total', Items: fmtNum(d.totals.items),
      Quantity: fmtNum(d.totals.quantity), Value: fmtMoney(d.totals.value)
    }[c.label])
  }), { flush: true }));

  wrap.appendChild(card('Item by item', table([
    { label: 'Code', cell: (r) => `<span class="mono">${esc(r.itemCode)}</span>` },
    { label: 'Item', cell: (r) => esc(r.itemName) },
    { label: 'Category', cell: (r) => esc(r.category || '—') },
    { label: 'Quantity', align: 'num', cell: (r) => `${esc(fmtNum(r.quantity))} ${esc(r.uom || '')}` },
    { label: 'Avg rate', align: 'num',
      cell: (r) => (r.valued ? fmtMoney(r.avgRate) : '<span class="pill pill-warning">no rate</span>') },
    { label: 'Value', align: 'num', cell: (r) => fmtMoney(r.value) }
  ], d.items), { sub: 'highest value first', flush: true }));

  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ================= 5. item movement ================= */

async function renderMovement(payload) {
  const d = await api.reportItemMovement(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');

  wrap.appendChild(kpi([
    { label: 'Items that moved', value: fmtNum(d.totals.items),
      sub: `${d.totals.movements} ledger lines` },
    { label: 'Came in', value: fmtNum(d.totals.inQty), sub: fmtMoney(d.totals.inValue) },
    { label: 'Went out', value: fmtNum(d.totals.outQty), sub: fmtMoney(d.totals.outValue) },
    { label: 'Closing quantity', html: signed(d.totals.closing, fmtNum),
      sub: `opened at ${fmtNum(d.totals.opening)}` }
  ]));

  wrap.appendChild(card('Movement', table([
    { label: 'Code', cell: (r) => `<span class="mono">${esc(r.itemCode)}</span>` },
    { label: 'Item', cell: (r) => esc(r.itemName) },
    { label: 'Opening', align: 'num', cell: (r) => signed(r.opening, fmtNum) },
    { label: 'In', align: 'num', cell: (r) => fmtNum(r.inQty) },
    { label: 'Out', align: 'num', cell: (r) => fmtNum(r.outQty) },
    { label: 'Closing', align: 'num', cell: (r) => signed(r.closing, fmtNum) },
    { label: 'Movements', cell: (r) => (r.types.length
      ? r.types.map((t) => `<span class="pill xs">${esc(t.type)} ${esc(fmtNum(t.quantity))}</span>`).join(' ')
      : '<span class="small muted">—</span>') }
  ], d.items, {
    foot: (c) => ({
      Code: 'Total', Opening: fmtNum(d.totals.opening), In: fmtNum(d.totals.inQty),
      Out: fmtNum(d.totals.outQty), Closing: fmtNum(d.totals.closing)
    }[c.label])
  }), { sub: `${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`, flush: true }));

  wrap.appendChild(notesCard(d.notes));
  return wrap;
}

/* ================= 6. profitability ================= */

async function renderProfit(payload) {
  const d = await api.reportProfitability(payload);
  const wrap = el('<div class="col" style="gap:16px"></div>');
  const t = d.totals;

  wrap.appendChild(kpi([
    { label: 'Revenue, net of returns', html: signed(t.revenue),
      sub: `${t.items} items · taxable value` },
    { label: 'Cost of goods', value: fmtMoney(t.cost),
      sub: 'weighted average rate' },
    { label: 'Margin', html: signed(t.margin),
      sub: `${fmtNum(t.marginPercent)}% of ${fmtMoney(t.revenueWithCost)}` },
    { label: 'Cost unknown', value: fmtMoney(t.revenueWithoutCost),
      sub: `${t.itemsWithoutCost} items, left out of the margin` }
  ]));

  if (t.itemsWithoutCost > 0) {
    wrap.appendChild(el(`
      <div class="card"><div class="card-body small" style="color:var(--warning)">
        ${esc(fmtNum(t.itemsWithoutCost))} items were sold with no purchase rate on record,
        ${esc(fmtMoney(t.revenueWithoutCost))} of revenue. Their cost is unknown, so they are
        left out of the margin entirely rather than counted as pure profit. The margin above
        covers ${esc(fmtMoney(t.revenueWithCost))} of the ${esc(fmtMoney(t.revenue))} total.
      </div></div>
    `));
  }

  wrap.appendChild(card('Item by item', table([
    { label: 'Code', cell: (r) => `<span class="mono">${esc(r.itemCode)}</span>` },
    { label: 'Item', cell: (r) => esc(r.itemName) },
    { label: 'Sold', align: 'num',
      cell: (r) => `${esc(fmtNum(r.qtyNet))}${r.qtyReturned
        ? `<div class="small muted">${esc(fmtNum(r.qtySold))} less ${esc(fmtNum(r.qtyReturned))} back</div>` : ''}` },
    { label: 'Revenue', align: 'num', cell: (r) => signed(r.revenue) },
    { label: 'Cost rate', align: 'num',
      cell: (r) => (r.costKnown ? fmtMoney(r.avgRate) : '<span class="pill pill-warning">unknown</span>') },
    { label: 'Cost', align: 'num', cell: (r) => (r.costKnown ? fmtMoney(r.cost) : '—') },
    { label: 'Margin', align: 'num', cell: (r) => (r.costKnown ? signed(r.margin) : '—') },
    { label: 'Margin %', align: 'num',
      cell: (r) => (r.costKnown ? `${esc(fmtNum(r.marginPercent))}%` : '—') }
  ], d.items, {
    foot: (c) => ({
      Code: 'Total', Revenue: signed(t.revenue), Cost: fmtMoney(t.cost), Margin: signed(t.margin),
      'Margin %': `${fmtNum(t.marginPercent)}%`
    }[c.label])
  }), { sub: 'best margin first', flush: true }));

  wrap.appendChild(notesCard(d.notes));
  return wrap;
}
