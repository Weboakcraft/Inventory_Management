/**
 * dashboard.js — the landing screen.
 *
 * In this release it confirms the connection and shows what is ready. KPI
 * tiles and charts are added in M7, once purchase, sales and the stock ledger
 * are carrying real transactions. Showing invented figures before then would
 * be worse than showing none.
 */

import { el, esc, fmtDateTime } from '../ui.js';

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
    ['Payments', 'Vendor payments and customer receipts, against what is owed']
  ];

  const next = [
    ['Reports', 'Ageing, GST summaries and stock valuation'],
    ['Documents', 'Printable invoices, notes and receipts']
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
