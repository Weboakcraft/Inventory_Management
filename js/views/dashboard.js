/**
 * dashboard.js - the landing screen.
 *
 * What a person wants on opening the app is the state of the business, not a
 * list of what has been built. So this screen answers four questions, each in
 * its own block: what the year looks like in money, who owes whom, what the
 * stock needs, and what was entered lately.
 *
 * Every block loads on its own and is drawn the moment its own answer lands.
 * The screen itself appears immediately, so one slow report cannot hold up the
 * rest, and a block that fails says so and offers to try again rather than
 * disappearing - an empty space is indistinguishable from "nothing to show",
 * which would be a lie.
 *
 * Nothing here is ever filled with an invented number. When the books are
 * genuinely empty the screen says that in words instead of showing a wall of
 * zeroes that looks like a fault.
 */

import { api } from '../api.js';
import {
  el, esc, emptyState, fmtDate, fmtDateTime, fmtMoney, fmtNum, skeletonRows
} from '../ui.js';

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

/** Which stock this account may work on, in words. */
function scopeText(state) {
  if (state.user?.allModules) return 'All stock';
  const labels = state.user?.moduleLabels || [];
  return labels.length ? labels.join(' + ') : 'No stock access';
}

/* Moving to another screen without importing the shell at load time: app.js
   already imports this file, and a static import back would be a cycle. The
   module is in memory by the time anyone can click, so this resolves at once.
   If it ever does not, the sidebar button does the same job. */
async function goTo(route) {
  try {
    const shell = await import('../app.js');
    shell.navigate(route);
  } catch {
    document.querySelector(`.nav-item[data-route="${route}"]`)?.click();
  }
}

/* ---------- small building blocks ---------- */

function tile({ label, value, sub, tone, route }) {
  const node = el(`
    <div class="card"${route ? ' role="button" tabindex="0" style="cursor:pointer"' : ''}>
      <div class="card-body">
        <div class="small muted">${esc(label)}</div>
        <div style="font-size:24px;font-weight:700${tone ? `;color:var(--${tone})` : ''}">${esc(value)}</div>
        ${sub ? `<div class="small muted">${esc(sub)}</div>` : ''}
      </div>
    </div>
  `);
  if (route) {
    node.onclick = () => goTo(route);
    node.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goTo(route); }
    };
  }
  return node;
}

const grid = (tiles) => {
  const g = el('<div class="grid grid-kpi"></div>');
  tiles.forEach((t) => g.appendChild(t));
  return g;
};

/**
 * Fills a host with whatever the loader returns, and keeps the person informed
 * while it is on its way or when it never arrives.
 */
function block(host, loader) {
  const run = async () => {
    host.replaceChildren(skeletonRows(2));
    try {
      const node = await loader();
      host.replaceChildren(node || el('<div></div>'));
    } catch (err) {
      const fail = el(`
        <div class="card"><div class="card-body row wrap" style="gap:12px;align-items:center">
          <div style="flex:1;min-width:220px">
            <b>This did not load.</b>
            <div class="small muted">${esc(err.message || 'The server did not answer.')}</div>
          </div>
          <button class="btn btn-sm">Try again</button>
        </div></div>
      `);
      fail.querySelector('button').onclick = run;
      host.replaceChildren(fail);
    }
  };
  run();
  return run;
}

const sectionTitle = (text, linkLabel, route) => {
  const row = el(`
    <div class="row wrap" style="gap:8px;align-items:baseline;justify-content:space-between">
      <h3 style="margin:0">${esc(text)}</h3>
      ${route ? `<button class="btn btn-sm btn-ghost">${esc(linkLabel)} \u2192</button>` : ''}
    </div>
  `);
  const btn = row.querySelector('button');
  if (btn) btn.onclick = () => goTo(route);
  return row;
};

const listCard = (title, route, linkLabel, bodyNode) => {
  const card = el(`
    <div class="card">
      <div class="card-head"></div>
      <div class="card-body" style="padding-top:0"></div>
    </div>
  `);
  card.querySelector('.card-head').appendChild(sectionTitle(title, linkLabel, route));
  card.querySelector('.card-body').appendChild(bodyNode);
  return card;
};

const miniTable = (head, rows) => el(`
  <div class="table-wrap">
    <table class="tbl">
      <thead><tr>${head.map((h) => `<th${h.num ? ' class="num"' : ''}>${esc(h.label)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${head[i].num ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>
  </div>
`);

const nothingYet = (message) => {
  const box = el('<div></div>');
  box.appendChild(emptyState({ icon: '\u2014', title: 'Nothing yet', message }));
  return box;
};

/* ---------- the screen ---------- */

export function renderDashboard(state) {
  const page = el('<div class="col" style="gap:20px"></div>');

  page.appendChild(el(`
    <div class="card">
      <div class="card-body">
        <div class="row wrap" style="gap:16px">
          <div style="flex:1;min-width:240px">
            <h2>Welcome, ${esc((state.user?.name || '').split(' ')[0] || 'there')}</h2>
            <p class="muted" style="margin:4px 0 0">
              ${esc(state.company?.name || '')} \u00b7 signed in as ${esc(state.user?.role || '')}
            </p>
          </div>
          <div class="row wrap" style="gap:8px">
            <span class="pill pill-primary">FY ${esc(state.config?.financialYear || '')}</span>
            <span class="pill">${esc(state.config?.defaultLocation || 'MAIN')}</span>
            <span class="pill pill-accent">${esc(scopeText(state))}</span>
          </div>
        </div>
      </div>
    </div>
  `));

  /* Filled only when the year really has no documents in it. */
  const startHost = el('<div></div>');
  page.appendChild(startHost);

  /* Turnover, tax and who owes whom are figures for the business as a whole:
     an invoice is settled whole, so there is no department's share of them to
     show. A user limited to one module is told that in a sentence, rather than
     being shown a block that loads and then fails. */
  const allModules = !!state.user?.allModules;

  if (can(state, 'REPORT') && allModules) {
    const moneyHost = el('<div class="col" style="gap:8px"></div>');
    page.appendChild(moneyHost);
    block(moneyHost, () => loadMoney(startHost));

    const owedHost = el('<div class="col" style="gap:8px"></div>');
    page.appendChild(owedHost);
    block(owedHost, loadOwed);
  } else if (can(state, 'REPORT')) {
    page.appendChild(el(`
      <div class="card"><div class="card-body">
        <div class="small muted">
          Turnover, tax and outstanding balances cover the whole company, so they
          are not shown here. Your access is <b>${esc(scopeText(state))}</b>; the
          stock figures below, and the reports you can open, are that stock only.
        </div>
      </div></div>
    `));
  }

  const stockHost = el('<div class="col" style="gap:8px"></div>');
  page.appendChild(stockHost);
  block(stockHost, loadStock);

  const recentHost = el('<div></div>');
  page.appendChild(recentHost);
  block(recentHost, loadRecent);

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

/* ---------- the money, for the financial year so far ---------- */

async function loadMoney(startHost) {
  const d = await api.reportSummary({});
  const net = d.net || {};
  const tax = d.tax || {};
  const payable = tax.direction === 'PAYABLE';

  const docs = (d.sales?.count || 0) + (d.purchases?.count || 0)
             + (d.salesReturns?.count || 0) + (d.purchaseReturns?.count || 0);

  /* An empty year is worth saying out loud once, at the top, rather than
     leaving four zeroes to be read as a broken screen. */
  if (!docs) startHost.replaceChildren(firstEntryCard());
  else startHost.replaceChildren();

  const wrap = el('<div class="col" style="gap:8px"></div>');
  wrap.appendChild(sectionTitle('This financial year', 'All reports', 'reports'));
  wrap.appendChild(grid([
    tile({ label: 'Sales, net of returns', value: fmtMoney(net.salesValue),
           sub: `${fmtNum(d.sales.count)} invoices \u00b7 ${fmtNum(d.salesReturns.count)} credit notes`,
           route: 'sales' }),
    tile({ label: 'Purchases, net of returns', value: fmtMoney(net.purchaseValue),
           sub: `${fmtNum(d.purchases.count)} invoices \u00b7 ${fmtNum(d.purchaseReturns.count)} debit notes`,
           route: 'purchase' }),
    tile({ label: 'Received', value: fmtMoney(d.receipts.amount),
           sub: `paid out ${fmtMoney(d.payments.amount)}`, route: 'payments' }),
    tile({ label: `Net tax ${payable ? 'payable' : 'credit'}`, value: fmtMoney(Math.abs(tax.net || 0)),
           sub: 'on these books only', route: 'reports' })
  ]));
  wrap.appendChild(el(`
    <div class="small muted">
      ${esc(fmtDate(d.period.from))} to ${esc(fmtDate(d.period.to))}
      \u00b7 figures derived from the sheet, not stored
    </div>
  `));
  return wrap;
}

function firstEntryCard() {
  const card = el(`
    <div class="card">
      <div class="card-body row wrap" style="gap:14px;align-items:center">
        <div style="flex:1;min-width:260px">
          <b>No purchase or sales entry yet this year.</b>
          <div class="small muted">
            The masters are ready, so the figures below stay at zero until the first
            document is entered. Start with a purchase to bring stock in.
          </div>
        </div>
        <div class="row" style="gap:8px">
          <button class="btn btn-primary btn-sm" data-go="purchase">Enter a purchase</button>
          <button class="btn btn-sm" data-go="sales">Enter a sale</button>
        </div>
      </div>
    </div>
  `);
  card.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => goTo(b.dataset.go); });
  return card;
}

/* ---------- who owes whom ---------- */

async function loadOwed() {
  /* Both directions are asked for at once; one failing should not hide the
     other, so each is settled on its own. */
  const [recv, pay] = await Promise.allSettled([
    api.reportAgeing({ kind: 'RECEIVABLE' }),
    api.reportAgeing({ kind: 'PAYABLE' })
  ]);

  if (recv.status === 'rejected' && pay.status === 'rejected') throw recv.reason;

  const side = (res, label, route) => {
    if (res.status === 'rejected') {
      return tile({ label, value: '\u2014', sub: 'could not be read just now' });
    }
    const t = res.value.totals || {};
    return tile({
      label,
      value: fmtMoney(t.outstanding),
      sub: `${fmtNum(t.invoices)} invoices \u00b7 ${fmtNum(t.parties)} parties`,
      route
    });
  };

  const extra = [];
  if (recv.status === 'fulfilled' && recv.value.totals?.onAccount) {
    extra.push(tile({ label: 'Received on account', value: fmtMoney(recv.value.totals.onAccount),
                      sub: 'against no invoice', route: 'payments' }));
  }
  if (pay.status === 'fulfilled' && pay.value.totals?.onAccount) {
    extra.push(tile({ label: 'Paid on account', value: fmtMoney(pay.value.totals.onAccount),
                      sub: 'against no invoice', route: 'payments' }));
  }

  const wrap = el('<div class="col" style="gap:8px"></div>');
  wrap.appendChild(sectionTitle('Money owed', 'Payments & receipts', 'payments'));
  wrap.appendChild(grid([
    side(recv, 'To collect from customers', 'payments'),
    side(pay, 'To pay vendors', 'payments'),
    ...extra
  ]));

  const asOn = (recv.status === 'fulfilled' ? recv.value.asOn : null)
            || (pay.status === 'fulfilled' ? pay.value.asOn : null);
  if (asOn) wrap.appendChild(el(`<div class="small muted">as on ${esc(fmtDate(asOn))}</div>`));
  return wrap;
}

/* ---------- what the stock needs ---------- */

const STOCK_PILL = {
  OUT_OF_STOCK: ['Out of stock', 'pill-danger'],
  BELOW_MIN:    ['Below minimum', 'pill-warn'],
  REORDER:      ['Reorder', 'pill-warn'],
  OK:           ['OK', 'pill-success']
};

async function loadStock() {
  /* The totals belong to the whole catalogue, so they are read without a
     filter; the short list below is the same call narrowed to what needs
     looking at, worst first. */
  const [all, low] = await Promise.all([
    api.stockLive({ page: 1, pageSize: 1 }),
    api.stockLive({ page: 1, pageSize: 8, status: 'low', sortBy: 'stock' })
  ]);

  const t = all.totals || {};
  const wrap = el('<div class="col" style="gap:8px"></div>');
  wrap.appendChild(sectionTitle('Stock', 'Live stock', 'stock'));
  wrap.appendChild(grid([
    tile({ label: 'Items', value: fmtNum(t.items), sub: `${fmtNum(t.inStock)} with stock on hand`, route: 'items' }),
    tile({ label: 'Total quantity', value: fmtNum(t.quantity), route: 'stock' }),
    tile({ label: 'Stock value', value: fmtMoney(t.value), sub: 'at weighted average rate', route: 'stock' }),
    /* Out of stock leads, because the server counts needAttention as below
       minimum or reorder only - a zero there beside 287 out of stock reads
       as a fault. Both figures are shown, neither is renamed. */
    tile({ label: 'Out of stock', value: fmtNum(t.outOfStock),
           sub: `${fmtNum(t.needAttention)} below minimum or reorder`,
           tone: t.outOfStock ? 'danger' : null, route: 'stock' })
  ]));

  if (all.snapshot?.stale) {
    wrap.appendChild(el(`
      <div class="small muted">
        Stock figures come from a cache that covers ${fmtNum(all.snapshot.coversItems)}
        of ${fmtNum(all.snapshot.catalogueItems)} items. Rebuild it on the Live Stock screen.
      </div>
    `));
  } else if (all.snapshot?.updatedAt) {
    wrap.appendChild(el(`<div class="small muted">as at ${esc(fmtDateTime(all.snapshot.updatedAt))}</div>`));
  }

  const body = low.rows?.length
    ? miniTable(
        [{ label: 'Code' }, { label: 'Item' }, { label: 'Current', num: true }, { label: 'Status' }],
        low.rows.map((r) => {
          const [label, cls] = STOCK_PILL[r.status] || [r.status || '\u2014', 'pill'];
          return [
            `<span class="mono small">${esc(r.code)}</span>`,
            esc(r.name),
            `${esc(fmtNum(r.current))} <span class="small muted">${esc(r.uom || '')}</span>`,
            `<span class="pill ${cls}">${esc(label)}</span>`
          ];
        })
      )
    : nothingYet('No item is out of stock or below its minimum.');

  /* low.total is the whole filtered set - out of stock, below minimum and
     reorder together - so the heading counts what the list is about. */
  wrap.appendChild(listCard(
    low.total ? `Needs looking at \u2014 ${fmtNum(low.total)} items` : 'Needs looking at',
    'stock', 'See all', body
  ));
  return wrap;
}

/* ---------- what was entered lately ---------- */

async function loadRecent() {
  const [sales, purchases] = await Promise.allSettled([
    api.salesList({ page: 1, pageSize: 5, status: 'active' }),
    api.purchaseList({ page: 1, pageSize: 5, status: 'active' })
  ]);

  if (sales.status === 'rejected' && purchases.status === 'rejected') throw sales.reason;

  const side = (res, title, route, dateField, partyField) => {
    let body;
    if (res.status === 'rejected') {
      body = nothingYet(res.reason?.message || 'This list could not be read just now.');
    } else if (!res.value.rows?.length) {
      body = nothingYet('Nothing has been entered yet.');
    } else {
      body = miniTable(
        [{ label: 'Date' }, { label: 'Party' }, { label: 'Amount', num: true }],
        res.value.rows.map((r) => [
          esc(fmtDate(r[dateField])),
          esc(r[partyField] || '\u2014'),
          `<b>${esc(fmtMoney(r.grandTotal))}</b>`
        ])
      );
    }
    return listCard(title, route, 'Open', body);
  };

  const wrap = el('<div class="grid grid-2" style="gap:16px"></div>');
  wrap.appendChild(side(sales, 'Latest sales', 'sales', 'salesDate', 'customerName'));
  wrap.appendChild(side(purchases, 'Latest purchases', 'purchase', 'purchaseDate', 'vendorName'));
  return wrap;
}
