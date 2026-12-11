/**
 * dashboard.js — the landing screen.
 *
 * The KPI tiles come from the reports module, which derives them from the
 * sheet on request. They are loaded after the page is drawn, so the dashboard
 * appears at once and a slow or missing report cannot hold up the whole
 * screen — if the figures do not arrive, the tiles are simply not shown.
 * Nothing here is ever filled with an invented number.
 */

import { api } from '../api.js';
import { el, esc, fmtDateTime, fmtMoney, fmtNum } from '../ui.js';

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

export function renderDashboard(state) {
  const page = el('<div class="col" style="gap:20px"></div>');

  page.appendChild(el(`
    <div class="card">
      <div class="card-body">
        <div class="row wrap" style="gap:16px">
          <div style="flex:1;min-width:240px">
            <h2>Welcome, ${esc((state.user?.name || '').split(' ')[0] || 'there')}</h2>
            <p class="muted" style="margin:4px 0 0">
              ${esc(state.company?.name || '')} · signed in as ${esc(state.user?.role || '')}
            </p>
          </div>
          <div class="row" style="gap:8px">
            <span class="pill pill-primary">FY ${esc(state.config?.financialYear || '')}</span>
            <span class="pill">${esc(state.config?.defaultLocation || 'MAIN')}</span>
          </div>
        </div>
      </div>
    </div>
  `));

  /* Live figures, when this role may see reports at all. */
  if (can(state, 'REPORT')) {
    const kpiHost = el('<div></div>');
    page.appendChild(kpiHost);
    loadKpis(kpiHost);
  }

  /* What this build can and cannot do, stated plainly. */
  const ready = [
    ['Database', 'All 24 tabs created with their headers'],
    ['Sign-in', 'Email code, roles and permissions'],
    ['Stock engine', 'Ledger, snapshot and item history'],
    ['Audit trail', 'Every action recorded with who and when'],
    ['Masters', 'Items, vendors and customers — with GST validation'],
    ['Purchase', 'Multi-vendor entry, per-vendor invoices, stock received'],
    ['Stock screens', 'Live stock, full ledger, and adjustments with reasons'],
    ['Sales', 'Multi-customer entry, stock and credit limits checked'],
    ['Returns', 'Against the original document, debit and credit notes'],
    ['Payments', 'Vendor payments and customer receipts, against what is owed'],
    ['Reports', 'Summary, GST, ageing, valuation, movement and margin — with CSV'],
    ['Documents', 'Tax invoices, credit and debit notes, vouchers — ready to print']
  ];

  const next = [
    ['User management', 'Adding people and changing what each role may do']
  ];

  const list = (rows, kind) => rows.map(([title, desc]) => `
    <div class="row" style="align-items:flex-start;gap:12px;padding:10px 0;border-bottom:1px solid var(--border)">
      <span class="pill ${kind}">${kind === 'pill-success' ? '✓' : '○'}</span>
      <div style="flex:1;min-width:0">
        <div style="font-weight:600">${esc(title)}</div>
        <div class="small muted">${esc(desc)}</div>
      </div>
    </div>
  `).join('');

  page.appendChild(el(`
    <div class="grid grid-2">
      <div class="card">
        <div class="card-head"><h3>Working now</h3></div>
        <div class="card-body" style="padding-top:0">${list(ready, 'pill-success')}</div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Coming next</h3></div>
        <div class="card-body" style="padding-top:0">${list(next, 'pill')}</div>
      </div>
    </div>
  `));

  page.appendChild(el(`
    <div class="card"><div class="card-body">
      <div class="row wrap small muted" style="gap:20px">
        <span>Valuation: <b>${esc(state.config?.valuationMethod || '')}</b></span>
        <span>Negative stock: <b>${state.config?.allowNegativeStock ? 'allowed' : 'blocked'}</b></span>
        <span>Server time: <b>${esc(fmtDateTime(state.serverTime))}</b></span>
      </div>
    </div></div>
  `));

  return page;
}

/**
 * Fills the tiles from the financial year so far.
 *
 * A failure here is deliberately quiet: the dashboard is the first thing seen
 * after signing in, and an error banner about a report would be alarming when
 * everything else on the screen is working. The tiles just do not appear.
 */
async function loadKpis(host) {
  let data;
  try {
    data = await api.reportSummary({});
  } catch {
    host.remove();
    return;
  }

  const net = data.net || {};
  const tax = data.tax || {};
  const payable = tax.direction === 'PAYABLE';

  const tiles = [
    { label: 'Sales this year', value: fmtMoney(net.salesValue),
      sub: `${fmtNum(data.sales.count)} invoices, net of returns` },
    { label: 'Purchases this year', value: fmtMoney(net.purchaseValue),
      sub: `${fmtNum(data.purchases.count)} invoices, net of returns` },
    { label: 'Received', value: fmtMoney(data.receipts.amount),
      sub: `paid out ${fmtMoney(data.payments.amount)}` },
    { label: `Net tax ${payable ? 'payable' : 'credit'}`, value: fmtMoney(Math.abs(tax.net || 0)),
      sub: 'on these books only' }
  ];

  host.replaceChildren(el(`
    <div class="col" style="gap:8px">
      <div class="grid grid-kpi">
        ${tiles.map((t) => `
          <div class="card"><div class="card-body">
            <div class="small muted">${esc(t.label)}</div>
            <div style="font-size:24px;font-weight:700">${esc(t.value)}</div>
            <div class="small muted">${esc(t.sub)}</div>
          </div></div>
        `).join('')}
      </div>
      <div class="small muted">
        ${esc(data.period.from)} to ${esc(data.period.to)} · figures derived from the sheet, not stored
      </div>
    </div>
  `));
}
