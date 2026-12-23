/**
 * stock.js — M5: Live Stock, Stock Ledger, and Adjustments.
 *
 * Three routes, one file, because they are three views of the same thing: the
 * ledger. Live Stock is the ledger added up, the Ledger screen is the ledger
 * itself, and an Adjustment is a new line in it.
 *
 * What this file is careful about:
 *
 *   - It never presents the snapshot as gospel. When the cached snapshot does
 *     not cover the whole catalogue the screen says so and offers a rebuild,
 *     rather than quietly showing a short list.
 *   - An adjustment always carries a reason, and the screen shows the stock
 *     the server reports afterwards — not the number the browser predicted.
 *   - Nothing claims to be saved before the backend confirms it.
 */

import { api, newIdempotencyKey } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtNum, fmtDate, fmtDateTime
} from '../ui.js';

const numOf = (v) => (Number(v) || 0);

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

/** How the snapshot's stock states read on screen. */
const STATUS_LABEL = {
  OUT_OF_STOCK: ['Out of stock', 'pill-danger'],
  BELOW_MIN:    ['Below minimum', 'pill-warning'],
  REORDER:      ['Reorder', 'pill-warning'],
  OK:           ['OK', 'pill-success']
};

const statusPill = (status) => {
  const [label, cls] = STATUS_LABEL[status] || [status || '—', 'pill'];
  return `<span class="pill ${cls}">${esc(label)}</span>`;
};

/* ================= Live Stock ================= */

export async function renderStock(state) {
  const canAdjust = can(state, 'STOCK');

  const [options, first] = await Promise.all([
    api.stockOptions(),
    api.stockLive({ page: 1 })
  ]);

  const page = el(`
    <div class="col" style="gap:16px">
      <div data-notice></div>

      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="s-search">Search</label>
              <input class="input" id="s-search" type="search"
                     placeholder="Item code, name, category…" data-search />
            </div>
            ${(options.itemTypes || []).length > 1
              ? `<div class="field" style="min-width:170px">
                   <label for="s-type">Item type</label>
                   <select class="select" id="s-type" data-itemtype>
                     <option value="all">Both departments</option>
                     ${options.itemTypes.map((t) =>
                       `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
                   </select>
                 </div>`
              : ''}
            <div class="field" style="min-width:160px">
              <label for="s-cat">Category</label>
              <select class="select" id="s-cat" data-category>
                <option value="">All categories</option>
                ${options.categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:160px">
              <label for="s-status">Show</label>
              <select class="select" id="s-status" data-status>
                <option value="all">Everything</option>
                <option value="low">Needs attention</option>
                <option value="OUT_OF_STOCK">Out of stock</option>
                <option value="BELOW_MIN">Below minimum</option>
                <option value="REORDER">Reorder</option>
                <option value="OK">OK</option>
              </select>
            </div>
            <div class="field" style="min-width:150px">
              <label for="s-sort">Sort by</label>
              <select class="select" id="s-sort" data-sort>
                <option value="code">Item code</option>
                <option value="name">Item name</option>
                <option value="stock">Lowest stock</option>
                <option value="value">Highest value</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>Live stock</h3>
          <span class="small muted" data-count></span>
        </div>
        <div data-list></div>
        <div class="modal-foot" data-pager style="display:none">
          <button class="btn btn-sm" data-prev>← Previous</button>
          <span class="small muted" data-pageinfo></span>
          <button class="btn btn-sm" data-next>Next →</button>
        </div>
      </div>
    </div>
  `);

  const listBox   = page.querySelector('[data-list]');
  const kpiBox    = page.querySelector('[data-kpi]');
  const countBox  = page.querySelector('[data-count]');
  const noticeBox = page.querySelector('[data-notice]');
  const pager     = page.querySelector('[data-pager]');
  const pageInfo  = page.querySelector('[data-pageinfo]');

  const view = { page: 1, search: '', category: '', itemType: 'all', status: 'all', sortBy: 'code' };

  const kpi = (label, value, note) => el(`
    <div class="card"><div class="card-body">
      <div class="small muted">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      ${note ? `<div class="small muted">${esc(note)}</div>` : ''}
    </div></div>
  `);

  function paintNotice(snapshot) {
    noticeBox.replaceChildren();
    if (!snapshot?.stale) return;

    // The snapshot is a cache. Saying so beats showing a short list silently.
    const card = el(`
      <div class="card">
        <div class="card-body row wrap" style="gap:12px;align-items:center">
          <div style="flex:1;min-width:240px">
            <b>Stock figures are from a cache that is behind the catalogue.</b>
            <div class="small muted">
              It covers ${fmtNum(snapshot.coversItems)} of ${fmtNum(snapshot.catalogueItems)} items.
              Rebuilding reads the ledger again; it cannot change what was bought or sold.
            </div>
          </div>
          ${canAdjust ? '<button class="btn btn-primary" data-rebuild>Rebuild now</button>' : ''}
        </div>
      </div>
    `);
    const btn = card.querySelector('[data-rebuild]');
    if (btn) btn.onclick = () => withBusy(btn, async () => {
      const res = await api.stockRebuild();
      toast(`Snapshot rebuilt for ${fmtNum(res.items)} items.`, 'good');
      load();
    });
    noticeBox.appendChild(card);
  }

  function paint(result) {
    const { rows, total, page: p, totalPages, totals, snapshot, scope } = result;

    paintNotice(snapshot);

    /* When the list covers one department only, say so. A short list and a
       filtered list look identical, and only one of them means "that is all
       there is". */
    const scopeNote = scope && !scope.all && scope.moduleLabels?.length
      ? scope.moduleLabels.join(' + ') + ' only'
      : '';

    kpiBox.replaceChildren(
      kpi('Items', fmtNum(totals.items), `${fmtNum(totals.inStock)} with stock on hand`),
      kpi('Total quantity', fmtNum(totals.quantity)),
      kpi('Stock value', fmtMoney(totals.value), 'at weighted average rate'),
      kpi('Out of stock', fmtNum(totals.outOfStock), `${fmtNum(totals.needAttention)} need attention`)
    );

    countBox.textContent = [scopeNote, snapshot?.updatedAt ? `as at ${fmtDateTime(snapshot.updatedAt)}` : '']
      .filter(Boolean).join(' · ');

    if (!rows.length) {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(emptyState({
        icon: '▤',
        title: 'Nothing matches those filters',
        message: 'Try a shorter search, or set Show to Everything.'
      }));
      pager.style.display = 'none';
      return;
    }

    const table = el(`
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>Code</th><th>Item</th><th>Type</th><th>Category</th>
            <th class="num">In</th><th class="num">Out</th>
            <th class="num">Current</th><th>UOM</th>
            <th class="num">Avg rate</th><th class="num">Value</th>
            <th>Status</th><th class="num">Actions</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    rows.forEach((row) => {
      const tr = el(`
        <tr>
          <td class="mono">${esc(row.code)}</td>
          <td>${esc(row.name)}</td>
          <td class="small muted">${esc(row.itemType || 'not set')}</td>
          <td class="small muted">${esc(row.category || '—')}</td>
          <td class="num">${esc(fmtNum(row.totalIn))}</td>
          <td class="num">${esc(fmtNum(row.totalOut))}</td>
          <td class="num"><b>${esc(fmtNum(row.current))}</b></td>
          <td class="small muted">${esc(row.uom)}</td>
          <td class="num">${row.avgRate ? esc(fmtMoney(row.avgRate)) : '—'}</td>
          <td class="num">${row.value ? esc(fmtMoney(row.value)) : '—'}</td>
          <td>${statusPill(row.status)}</td>
          <td class="num row-actions"></td>
        </tr>
      `);

      const actions = tr.querySelector('.row-actions');
      const historyBtn = el('<button class="btn btn-sm btn-ghost">History</button>');
      historyBtn.onclick = () => openItemHistory(row.itemId, row.name);
      actions.appendChild(historyBtn);

      tbody.appendChild(tr);
    });

    listBox.replaceChildren(table);

    pager.style.display = totalPages > 1 ? '' : 'none';
    pageInfo.textContent = `Page ${p} of ${totalPages} · ${fmtNum(total)} items`;
    page.querySelector('[data-prev]').disabled = p <= 1;
    page.querySelector('[data-next]').disabled = p >= totalPages;
  }

  async function load() {
    listBox.replaceChildren(skeletonRows(6));
    try {
      paint(await api.stockLive({ ...view }));
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body"><p class="muted">Could not load stock: ${esc(err.message)}</p></div>
      `));
    }
  }

  let timer = null;
  page.querySelector('[data-search]').oninput = (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => { view.search = value; view.page = 1; load(); }, 300);
  };
  page.querySelector('[data-category]').onchange = (e) => { view.category = e.target.value; view.page = 1; load(); };
  const typeBox = page.querySelector('[data-itemtype]');
  if (typeBox) {
    typeBox.onchange = (e) => { view.itemType = e.target.value; view.page = 1; load(); };
  }
  page.querySelector('[data-status]').onchange   = (e) => { view.status = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-sort]').onchange     = (e) => { view.sortBy = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  page.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  paint(first);
  return page;
}

/* ---------------- one item's history ---------------- */

async function openItemHistory(itemId, itemName) {
  const host = el('<div></div>');
  host.appendChild(skeletonRows(5));
  modal({ title: `Stock history — ${itemName}`, body: host, wide: true });

  try {
    const { item, stock, movements, ledgerBalance } = await api.stockItem(itemId);

    // The snapshot and the ledger are two different readings. If they ever
    // disagree the screen says so rather than picking one.
    const disagrees = stock && Math.abs(numOf(stock.current) - numOf(ledgerBalance)) > 0.0001;

    const rows = movements.map((m) => `
      <tr>
        <td>${esc(fmtDate(m.date))}</td>
        <td>${esc(m.type)}</td>
        <td>${esc(m.party || '—')}</td>
        <td class="num">${m.qtyIn ? esc(fmtNum(m.qtyIn)) : ''}</td>
        <td class="num">${m.qtyOut ? esc(fmtNum(m.qtyOut)) : ''}</td>
        <td class="num"><b>${esc(fmtNum(m.balance))}</b></td>
        <td class="num">${m.rate ? esc(fmtMoney(m.rate)) : '—'}</td>
        <td class="mono small">${esc(m.sourceId || '—')}</td>
        <td class="small muted">${esc(m.remarks || '')}</td>
      </tr>
    `).join('');

    host.replaceChildren(el(`
      <div class="col" style="gap:16px">
        <div class="row wrap" style="gap:24px">
          <div><div class="small muted">Item</div><div><b>${esc(item.code)}</b> · ${esc(item.name)}</div></div>
          <div><div class="small muted">Current stock</div>
               <div style="font-size:20px;font-weight:700">${esc(fmtNum(stock?.current ?? ledgerBalance))} ${esc(item.uom)}</div></div>
          <div><div class="small muted">Movements</div><div>${fmtNum(movements.length)}</div></div>
          ${stock ? `<div><div class="small muted">Status</div><div>${statusPill(stock.status)}</div></div>` : ''}
        </div>

        ${disagrees ? `
          <div class="card"><div class="card-body">
            <b>The cached figure and the ledger disagree.</b>
            <div class="small muted">Cache says ${esc(fmtNum(stock.current))}, the ledger adds up to
            ${esc(fmtNum(ledgerBalance))}. Rebuild the snapshot from the Live Stock screen;
            the ledger is the one to trust.</div>
          </div></div>` : ''}

        ${movements.length ? `
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>
                <th>Date</th><th>Movement</th><th>Party</th>
                <th class="num">In</th><th class="num">Out</th><th class="num">Balance</th>
                <th class="num">Rate</th><th>Document</th><th>Remarks</th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <p class="small muted">Newest first. Balance is the stock as it stood right after
             that movement.</p>`
          : '<p class="muted">No movements yet. This item has never been bought, sold or adjusted.</p>'}
      </div>
    `));
  } catch (err) {
    host.replaceChildren(el(`<p class="muted">Could not load the history: ${esc(err.message)}</p>`));
  }
}

/* ================= Stock Ledger ================= */

export async function renderLedger(state) {
  const [options, first] = await Promise.all([
    api.stockOptions(),
    api.stockLedger({ page: 1 })
  ]);

  const page = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="l-search">Search</label>
              <input class="input" id="l-search" type="search"
                     placeholder="Item, party, document id…" data-search />
            </div>
            <div class="field" style="min-width:170px">
              <label for="l-type">Movement</label>
              <select class="select" id="l-type" data-type>
                <option value="all">All movements</option>
                ${options.movementTypes.map((t) =>
                  `<option value="${esc(t.label)}">${esc(t.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:140px">
              <label for="l-from">From</label>
              <input class="input" id="l-from" type="date" data-from />
            </div>
            <div class="field" style="min-width:140px">
              <label for="l-to">To</label>
              <input class="input" id="l-to" type="date" data-to />
            </div>
            <div class="field" style="min-width:150px">
              <label for="l-cancelled">Cancelled rows</label>
              <select class="select" id="l-cancelled" data-cancelled>
                <option value="">Hidden</option>
                <option value="1">Shown</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>Stock ledger</h3>
          <span class="small muted">every movement, newest first</span>
        </div>
        <div data-list></div>
        <div class="modal-foot" data-pager style="display:none">
          <button class="btn btn-sm" data-prev>← Previous</button>
          <span class="small muted" data-pageinfo></span>
          <button class="btn btn-sm" data-next>Next →</button>
        </div>
      </div>
    </div>
  `);

  const listBox  = page.querySelector('[data-list]');
  const kpiBox   = page.querySelector('[data-kpi]');
  const pager    = page.querySelector('[data-pager]');
  const pageInfo = page.querySelector('[data-pageinfo]');

  const view = { page: 1, search: '', movementType: 'all', from: '', to: '', includeCancelled: false };

  const kpi = (label, value, note) => el(`
    <div class="card"><div class="card-body">
      <div class="small muted">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      ${note ? `<div class="small muted">${esc(note)}</div>` : ''}
    </div></div>
  `);

  function paint(result) {
    const { rows, total, page: p, totalPages, totals } = result;

    kpiBox.replaceChildren(
      kpi('Movements', fmtNum(totals.movements)),
      kpi('Quantity in', fmtNum(totals.quantityIn)),
      kpi('Quantity out', fmtNum(totals.quantityOut)),
      kpi('Net change', fmtNum(totals.netQuantity), 'over the filtered period')
    );

    if (!rows.length) {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(emptyState({
        icon: '≡',
        title: 'No movements match those filters',
        message: 'Widen the dates, or set Movement to All.'
      }));
      pager.style.display = 'none';
      return;
    }

    const table = el(`
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>Date</th><th>Code</th><th>Item</th><th>Movement</th><th>Party</th>
            <th class="num">In</th><th class="num">Out</th>
            <th class="num">Rate</th><th class="num">Value</th>
            <th>Document</th><th>By</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    rows.forEach((r) => {
      const cancelled = String(r.status).toLowerCase() !== 'active';
      tbody.appendChild(el(`
        <tr${cancelled ? ' style="opacity:.55;text-decoration:line-through"' : ''}>
          <td>${esc(fmtDate(r.date))}</td>
          <td class="mono">${esc(r.code)}</td>
          <td>${esc(r.name)}</td>
          <td>${esc(r.type)}</td>
          <td class="small">${esc(r.party || '—')}</td>
          <td class="num">${r.qtyIn ? esc(fmtNum(r.qtyIn)) : ''}</td>
          <td class="num">${r.qtyOut ? esc(fmtNum(r.qtyOut)) : ''}</td>
          <td class="num">${r.rate ? esc(fmtMoney(r.rate)) : '—'}</td>
          <td class="num">${r.value ? esc(fmtMoney(r.value)) : '—'}</td>
          <td class="mono small">${esc(r.sourceId || '—')}</td>
          <td class="small muted">${esc(r.createdBy || '')}</td>
        </tr>
      `));
    });

    listBox.replaceChildren(table);
    pager.style.display = totalPages > 1 ? '' : 'none';
    pageInfo.textContent = `Page ${p} of ${totalPages} · ${fmtNum(total)} movements`;
    page.querySelector('[data-prev]').disabled = p <= 1;
    page.querySelector('[data-next]').disabled = p >= totalPages;
  }

  async function load() {
    listBox.replaceChildren(skeletonRows(6));
    try {
      paint(await api.stockLedger({ ...view }));
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body"><p class="muted">Could not load the ledger: ${esc(err.message)}</p></div>
      `));
    }
  }

  let timer = null;
  page.querySelector('[data-search]').oninput = (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => { view.search = value; view.page = 1; load(); }, 300);
  };
  page.querySelector('[data-type]').onchange = (e) => { view.movementType = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-from]').onchange = (e) => { view.from = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-to]').onchange   = (e) => { view.to = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-cancelled]').onchange = (e) => {
    view.includeCancelled = !!e.target.value; view.page = 1; load();
  };
  page.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  page.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  paint(first);
  return page;
}

/* ================= Adjustments ================= */

export async function renderAdjustments(state) {
  const canAdjust = can(state, 'STOCK');

  const [options, first] = await Promise.all([
    api.stockOptions(),
    api.stockAdjustments({ page: 1 })
  ]);

  const page = el('<div class="col" style="gap:16px"></div>');
  const host = el('<div></div>');
  page.appendChild(host);

  function showList(result) {
    host.replaceChildren(buildAdjustmentList({ options, canAdjust, first: result || first, showEntry }));
  }

  function showEntry() {
    host.replaceChildren(buildAdjustmentEntry({
      options,
      onCancel: () => showList(),
      onSaved: async () => showList(await api.stockAdjustments({ page: 1 }))
    }));
  }

  showList();
  return page;
}

function buildAdjustmentList({ options, canAdjust, first, showEntry }) {
  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="a-search">Search</label>
              <input class="input" id="a-search" type="search"
                     placeholder="Item, reason, adjustment id…" data-search />
            </div>
            <div class="field" style="min-width:170px">
              <label for="a-type">Type</label>
              <select class="select" id="a-type" data-type>
                <option value="all">All types</option>
                ${options.adjustmentTypes.map((t) =>
                  `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:140px">
              <label for="a-from">From</label>
              <input class="input" id="a-from" type="date" data-from />
            </div>
            <div class="field" style="min-width:140px">
              <label for="a-to">To</label>
              <input class="input" id="a-to" type="date" data-to />
            </div>
            <span class="spacer"></span>
            ${canAdjust
              ? '<button class="btn btn-primary" data-new>+ New adjustment</button>'
              : '<span class="small muted">Your role can view adjustments but not make them.</span>'}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Stock adjustments</h3>
          <span class="small muted" data-count></span>
        </div>
        <div data-list></div>
        <div class="modal-foot" data-pager style="display:none">
          <button class="btn btn-sm" data-prev>← Previous</button>
          <span class="small muted" data-pageinfo></span>
          <button class="btn btn-sm" data-next>Next →</button>
        </div>
      </div>
    </div>
  `);

  const listBox  = wrap.querySelector('[data-list]');
  const countBox = wrap.querySelector('[data-count]');
  const pager    = wrap.querySelector('[data-pager]');
  const pageInfo = wrap.querySelector('[data-pageinfo]');

  const view = { page: 1, search: '', adjustmentType: 'all', from: '', to: '' };

  function paint(result) {
    const { rows, total, page: p, totalPages } = result;
    countBox.textContent = total ? `${fmtNum(total)} recorded` : '';

    if (!rows.length) {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(emptyState({
        icon: '⚖',
        title: view.search ? 'Nothing matches those filters' : 'No adjustments yet',
        message: view.search
          ? 'Try a shorter search, or widen the dates.'
          : 'Use an adjustment to record opening stock, a count correction, or damage.',
        action: canAdjust && !view.search
          ? (() => {
              const b = el('<button class="btn btn-primary" style="margin-top:12px">+ New adjustment</button>');
              b.onclick = showEntry;
              return b;
            })()
          : undefined
      }));
      pager.style.display = 'none';
      return;
    }

    const table = el(`
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>ID</th><th>Date</th><th>Code</th><th>Item</th>
            <th>Type</th><th class="num">Quantity</th><th class="num">Rate</th>
            <th>Reason</th><th>By</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    rows.forEach((r) => {
      const inward = r.direction === 'IN';
      tbody.appendChild(el(`
        <tr>
          <td class="mono small">${esc(r.id)}</td>
          <td>${esc(fmtDate(r.date))}</td>
          <td class="mono">${esc(r.code)}</td>
          <td>${esc(r.name)}</td>
          <td><span class="pill ${inward ? 'pill-success' : 'pill-warning'}">${esc(r.type)}</span></td>
          <td class="num"><b>${inward ? '+' : '−'}${esc(fmtNum(r.quantity))}</b></td>
          <td class="num">${r.rate ? esc(fmtMoney(r.rate)) : '—'}</td>
          <td class="small">${esc(r.reason)}</td>
          <td class="small muted">${esc(r.createdBy)}</td>
        </tr>
      `));
    });

    listBox.replaceChildren(table);
    pager.style.display = totalPages > 1 ? '' : 'none';
    pageInfo.textContent = `Page ${p} of ${totalPages}`;
    wrap.querySelector('[data-prev]').disabled = p <= 1;
    wrap.querySelector('[data-next]').disabled = p >= totalPages;
  }

  async function load() {
    listBox.replaceChildren(skeletonRows(5));
    try {
      paint(await api.stockAdjustments({ ...view }));
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body"><p class="muted">Could not load adjustments: ${esc(err.message)}</p></div>
      `));
    }
  }

  let timer = null;
  wrap.querySelector('[data-search]').oninput = (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => { view.search = value; view.page = 1; load(); }, 300);
  };
  wrap.querySelector('[data-type]').onchange = (e) => { view.adjustmentType = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-from]').onchange = (e) => { view.from = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-to]').onchange   = (e) => { view.to = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  wrap.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  const newBtn = wrap.querySelector('[data-new]');
  if (newBtn) newBtn.onclick = showEntry;

  paint(first);
  return wrap;
}

/* ---------------- adjustment entry ---------------- */

function buildAdjustmentEntry({ options, onCancel, onSaved }) {
  const itemsByCode = new Map(options.items.map((i) => [i.code.toUpperCase(), i]));
  const typeByName = new Map(options.adjustmentTypes.map((t) => [t.name, t]));

  const draft = {
    adjustmentDate: options.today,
    reason: '',
    lines: []
  };
  let saved = false;

  const blankLine = () => ({
    itemId: '', code: '', name: '', uom: '',
    adjustmentType: 'Adjustment In', quantity: '', rate: '', reason: ''
  });

  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body col" style="gap:14px">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="min-width:170px">
              <label for="ae-date">Adjustment date</label>
              <input class="input" id="ae-date" type="date" max="${esc(options.today)}"
                     value="${esc(options.today)}" data-date />
            </div>
            <div class="field" style="flex:1;min-width:240px">
              <label for="ae-reason">Reason for all lines</label>
              <input class="input" id="ae-reason" data-reason
                     placeholder="Physical count on 9 Dec, damage in transit…" />
            </div>
            <span class="spacer"></span>
            <button class="btn btn-ghost" data-back>← Back to list</button>
          </div>
          <div class="row wrap" style="gap:16px">
            ${options.adjustmentTypes.map((t) => `
              <div class="small muted" style="min-width:200px">
                <b>${esc(t.name)}</b> ${t.direction === 'IN' ? '(adds)' : '(removes)'}<br>${esc(t.help)}
              </div>`).join('')}
          </div>
          ${options.allowNegativeStock
            ? '<p class="small muted">Settings currently allow stock to go negative.</p>'
            : '<p class="small muted">An outward adjustment that would take an item below zero is refused.</p>'}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3>Lines</h3></div>
        <div class="card-body col" style="gap:12px">
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>
                <th style="min-width:130px">Item code</th>
                <th style="min-width:170px">Item</th>
                <th style="min-width:150px">Type</th>
                <th class="num" style="min-width:90px">Quantity</th>
                <th class="num" style="min-width:100px">Rate</th>
                <th style="min-width:180px">Reason (optional)</th>
                <th class="num"></th>
              </tr></thead>
              <tbody data-lines></tbody>
            </table>
          </div>
          <div class="row wrap" style="gap:8px">
            <button class="btn btn-sm" data-add-line>+ Add line</button>
          </div>
        </div>
      </div>

      <div class="card" data-summary></div>
    </div>
  `);

  const tbody = wrap.querySelector('[data-lines]');
  const summaryBox = wrap.querySelector('[data-summary]');

  const datalist = el(`<datalist id="ae-items">${
    options.items.map((i) => `<option value="${esc(i.code)}">${esc(i.name)}</option>`).join('')
  }</datalist>`);
  wrap.appendChild(datalist);

  function paintLines() {
    tbody.replaceChildren(...draft.lines.map((line, i) => lineRow(line, i)));
    paintSummary();
  }

  function lineRow(line, li) {
    const tr = el(`
      <tr>
        <td><input class="input" list="ae-items" data-code value="${esc(line.code)}"
                   placeholder="Code" style="min-width:120px" /></td>
        <td><span class="small" data-name>${esc(line.name || '—')}</span></td>
        <td>
          <select class="select" data-type>
            ${options.adjustmentTypes.map((t) => `
              <option value="${esc(t.name)}" ${t.name === line.adjustmentType ? 'selected' : ''}>
                ${esc(t.name)}
              </option>`).join('')}
          </select>
        </td>
        <td class="num"><input class="input num" type="number" step="0.001" min="0"
                   data-qty value="${esc(line.quantity)}" style="min-width:80px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0"
                   data-rate value="${esc(line.rate)}" style="min-width:90px" /></td>
        <td><input class="input" data-reason value="${esc(line.reason)}"
                   placeholder="overrides the shared reason" /></td>
        <td class="num"><button class="btn btn-sm btn-ghost" data-drop title="Remove line">✕</button></td>
      </tr>
    `);

    const nameBox = tr.querySelector('[data-name]');
    const rateInput = tr.querySelector('[data-rate]');

    // A rate on an outward line would be ignored by the backend, so the field
    // is disabled rather than quietly thrown away.
    function syncRateField() {
      const t = typeByName.get(line.adjustmentType);
      const outward = t && t.direction === 'OUT';
      rateInput.disabled = !!outward;
      rateInput.placeholder = outward ? 'not used' : 'optional';
    }

    tr.querySelector('[data-code]').oninput = (e) => {
      const code = e.target.value.trim().toUpperCase();
      const item = itemsByCode.get(code);
      if (item) {
        line.itemId = item.id;
        line.code = item.code;
        line.name = item.name;
        line.uom = item.uom;
        if (line.rate === '' && item.rate) {
          line.rate = item.rate;
          rateInput.value = item.rate;
        }
        nameBox.textContent = `${item.name} · ${item.uom}`;
      } else {
        line.itemId = '';
        line.code = e.target.value;
        line.name = '';
        nameBox.textContent = code ? 'no item with that code' : '—';
      }
      paintSummary();
    };

    tr.querySelector('[data-type]').onchange = (e) => {
      line.adjustmentType = e.target.value;
      syncRateField();
      paintSummary();
    };
    tr.querySelector('[data-qty]').oninput    = (e) => { line.quantity = e.target.value; paintSummary(); };
    rateInput.oninput                          = (e) => { line.rate = e.target.value; };
    tr.querySelector('[data-reason]').oninput  = (e) => { line.reason = e.target.value; };

    tr.querySelector('[data-drop]').onclick = () => {
      if (draft.lines.length === 1) draft.lines[0] = blankLine();
      else draft.lines.splice(li, 1);
      paintLines();
    };

    if (line.itemId) nameBox.textContent = `${line.name} · ${line.uom}`;
    syncRateField();
    return tr;
  }

  function paintSummary() {
    const usable = draft.lines.filter((l) => l.itemId && numOf(l.quantity) > 0);
    let adds = 0, removes = 0;
    usable.forEach((l) => {
      const t = typeByName.get(l.adjustmentType);
      if (t && t.direction === 'IN') adds += numOf(l.quantity);
      else removes += numOf(l.quantity);
    });

    const body = el(`
      <div class="card-body">
        <div class="row wrap" style="gap:16px;align-items:flex-end">
          <div>
            <div class="small muted">${usable.length} line(s) ready</div>
            <div style="font-size:22px;font-weight:700">
              +${fmtNum(adds)} / −${fmtNum(removes)}
            </div>
            <div class="small muted">units added and removed</div>
          </div>
          <span class="spacer"></span>
          <button class="btn btn-ghost" data-cancel>Discard</button>
          <button class="btn btn-primary btn-lg" data-save>Save adjustment</button>
        </div>
        <p class="small muted" style="margin:12px 0 0">
          Each line is written to the ledger as its own movement, so the change stays
          visible and explained. Existing rows are never edited.
        </p>
      </div>
    `);

    body.querySelector('[data-cancel]').onclick = () => leave();
    const saveBtn = body.querySelector('[data-save]');
    saveBtn.onclick = () => withBusy(saveBtn, submit);

    summaryBox.replaceChildren(body);
  }

  const isDirty = () => draft.reason ||
    draft.lines.some((l) => l.itemId || l.quantity || l.reason);

  async function leave() {
    if (!saved && isDirty()) {
      const ok = await confirmDialog({
        title: 'Discard this adjustment?',
        message: 'What has been typed will be lost. Nothing has been saved yet.',
        confirmLabel: 'Discard',
        danger: true
      });
      if (!ok) return;
    }
    onCancel();
  }

  wrap.querySelector('[data-back]').onclick = () => leave();
  wrap.querySelector('[data-date]').onchange = (e) => { draft.adjustmentDate = e.target.value; };
  wrap.querySelector('[data-reason]').oninput = (e) => { draft.reason = e.target.value; };
  wrap.querySelector('[data-add-line]').onclick = () => { draft.lines.push(blankLine()); paintLines(); };

  /** Catches the obvious before a round trip. The backend checks it all again. */
  function validate() {
    const problems = [];
    const usable = draft.lines.filter((l) => l.itemId);

    if (!draft.adjustmentDate) problems.push('Pick an adjustment date.');
    if (!usable.length) problems.push('Add at least one line with an item code that exists.');

    usable.forEach((l, i) => {
      if (!(numOf(l.quantity) > 0)) {
        problems.push(`Line ${i + 1} (${l.code}): quantity must be more than zero.`);
      }
      if (!l.reason && !draft.reason) {
        problems.push(`Line ${i + 1} (${l.code}): give a reason, here or as the shared reason.`);
      }
    });

    const seen = new Set();
    usable.forEach((l) => {
      const key = `${l.itemId}::${l.adjustmentType}`;
      if (seen.has(key)) {
        problems.push(`${l.code} appears twice with the same type — combine them into one line.`);
      }
      seen.add(key);
    });

    return problems;
  }

  async function submit() {
    const problems = validate();
    if (problems.length) {
      toast(problems[0], 'bad', 7000);
      if (problems.length > 1) {
        modal({
          title: 'Fix these first',
          body: el(`<ul style="margin:0;padding-left:20px">${
            problems.map((p) => `<li style="margin:6px 0">${esc(p)}</li>`).join('')
          }</ul>`)
        });
      }
      return;
    }

    const payload = {
      idempotencyKey: newIdempotencyKey('ADJ'),
      adjustmentDate: draft.adjustmentDate,
      reason: draft.reason,
      lines: draft.lines.filter((l) => l.itemId).map((l) => ({
        itemId: l.itemId,
        adjustmentType: l.adjustmentType,
        quantity: l.quantity,
        rate: l.rate,
        reason: l.reason
      }))
    };

    let result;
    try {
      result = await api.stockAdjust(payload);
    } catch (err) {
      toast(err.message, 'bad', 10000);
      return;
    }

    saved = true;
    toast(`${result.count} adjustment(s) recorded · batch ${result.batchId}`, 'good', 6000);

    modal({
      title: 'Recorded',
      body: el(`
        <div class="col" style="gap:12px">
          <p>The ledger has been written and the stock figures rebuilt from it.</p>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>ID</th><th>Item</th><th>Type</th>
                <th class="num">Quantity</th><th class="num">Stock now</th></tr></thead>
              <tbody>${result.saved.map((s) => `
                <tr>
                  <td class="mono small">${esc(s.adjustmentId)}</td>
                  <td>${esc(s.itemCode)} · ${esc(s.itemName)}</td>
                  <td>${esc(s.type)}</td>
                  <td class="num">${esc(fmtNum(s.quantity))}</td>
                  <td class="num"><b>${s.stockNow === null ? '—' : esc(fmtNum(s.stockNow))}</b></td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
          <p class="small muted">"Stock now" is read back from the rebuilt figures, not predicted.</p>
        </div>
      `),
      wide: true
    });

    onSaved();
  }

  draft.lines.push(blankLine());
  paintLines();
  return wrap;
}
