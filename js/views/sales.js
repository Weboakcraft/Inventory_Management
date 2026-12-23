/**
 * sales.js — M3: the sales screen.
 *
 * Two states, like purchase: a list of what has been invoiced, and an entry
 * form that can carry several customers at once.
 *
 * What this screen is careful about:
 *
 *   - Stock. A sale can fail for a reason a purchase never does: there is not
 *     enough. The form shows what is on hand next to every line and adds up
 *     the quantity across ALL customers in the entry, because two invoices can
 *     each be within stock alone and over it together. The backend refuses it
 *     either way; this just means the person finds out while typing.
 *   - Credit. A customer with a limit shows what they already owe and what
 *     this entry would add.
 *   - Nothing claims to be saved before the backend confirms it, and a
 *     part-typed entry is never thrown away without asking.
 */

import { api, newIdempotencyKey } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtNum, fmtDate
} from '../ui.js';

const numOf = (v) => (Number(v) || 0);

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

const PAY_PILL = {
  Paid:    'pill-success',
  Partial: 'pill-warning',
  Unpaid:  'pill-danger'
};

/* ================= the screen ================= */

export async function renderSales(state) {
  const canSell = can(state, 'SALES');
  const options = await api.salesOptions();

  const page = el('<div class="col" style="gap:16px"></div>');
  const host = el('<div></div>');
  page.appendChild(host);

  function showList() {
    host.replaceChildren(buildList({ options, canSell, showEntry }));
  }

  function showEntry() {
    host.replaceChildren(buildEntry({
      options,
      onLeave: showList
    }));
  }

  showList();
  return page;
}

/* ---------------- the list ---------------- */

function buildList({ options, canSell, showEntry }) {
  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="sl-search">Search</label>
              <input class="input" id="sl-search" type="search"
                     placeholder="Customer, invoice no, sale id…" data-search />
            </div>
            <div class="field" style="min-width:140px">
              <label for="sl-from">From</label>
              <input class="input" id="sl-from" type="date" data-from />
            </div>
            <div class="field" style="min-width:140px">
              <label for="sl-to">To</label>
              <input class="input" id="sl-to" type="date" data-to />
            </div>
            <div class="field" style="min-width:150px">
              <label for="sl-pay">Payment</label>
              <select class="select" id="sl-pay" data-pay>
                <option value="all">Any</option>
                <option value="Unpaid">Unpaid</option>
                <option value="Partial">Partial</option>
                <option value="Paid">Paid</option>
              </select>
            </div>
            <div class="field" style="min-width:150px">
              <label for="sl-status">Show</label>
              <select class="select" id="sl-status" data-status>
                <option value="active">Active only</option>
                <option value="all">Including cancelled</option>
                <option value="cancelled">Cancelled only</option>
              </select>
            </div>
            <span class="spacer"></span>
            ${canSell
              ? '<button class="btn btn-primary" data-new>+ New sale</button>'
              : '<span class="small muted">Your role can view sales but not enter them.</span>'}
          </div>
        </div>
      </div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>Sales</h3>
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
  const kpiBox   = wrap.querySelector('[data-kpi]');
  const countBox = wrap.querySelector('[data-count]');
  const pager    = wrap.querySelector('[data-pager]');
  const pageInfo = wrap.querySelector('[data-pageinfo]');

  const view = { page: 1, search: '', from: '', to: '', paymentStatus: 'all', status: 'active' };

  const kpi = (label, value, note) => el(`
    <div class="card"><div class="card-body">
      <div class="small muted">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      ${note ? `<div class="small muted">${esc(note)}</div>` : ''}
    </div></div>
  `);

  function paint(result) {
    const { rows, total, page: p, totalPages, totals } = result;
    countBox.textContent = total ? `${fmtNum(total)} invoice(s)` : '';

    kpiBox.replaceChildren(
      kpi('Invoices', fmtNum(totals.invoices)),
      kpi('Invoiced', fmtMoney(totals.grandTotal)),
      kpi('Received', fmtMoney(totals.received)),
      kpi('Outstanding', fmtMoney(totals.balance), 'still to come in')
    );

    if (!rows.length) {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(emptyState({
        icon: '⬆',
        title: view.search ? 'Nothing matches those filters' : 'No sales entered yet',
        message: view.search
          ? 'Try a shorter search, or widen the dates.'
          : 'Enter your first sale. Stock comes out of the ledger as you do.',
        action: canSell && !view.search
          ? (() => {
              const b = el('<button class="btn btn-primary" style="margin-top:12px">+ New sale</button>');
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
            <th>ID</th><th>Date</th><th>Customer</th><th>Invoice</th>
            <th class="num">Taxable</th><th class="num">GST</th><th class="num">Total</th>
            <th class="num">Balance</th><th>Payment</th><th class="num">Actions</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    rows.forEach((r) => {
      const cancelled = String(r.status).toLowerCase() === 'cancelled';
      const gst = r.cgst + r.sgst + r.igst;
      const tr = el(`
        <tr${cancelled ? ' style="opacity:.55"' : ''}>
          <td class="mono small">${esc(r.id)}</td>
          <td>${esc(fmtDate(r.salesDate))}</td>
          <td>${esc(r.customerName)}${cancelled ? ' <span class="pill pill-danger">cancelled</span>' : ''}</td>
          <td class="small">${esc(r.invoiceNumber || '—')}</td>
          <td class="num">${esc(fmtMoney(r.taxable))}</td>
          <td class="num">${esc(fmtMoney(gst))}${r.igst ? ' <span class="small muted">IGST</span>' : ''}</td>
          <td class="num"><b>${esc(fmtMoney(r.grandTotal))}</b></td>
          <td class="num">${r.balance ? esc(fmtMoney(r.balance)) : '—'}</td>
          <td><span class="pill ${PAY_PILL[r.paymentStatus] || 'pill'}">${esc(r.paymentStatus)}</span></td>
          <td class="num row-actions"></td>
        </tr>
      `);

      const actions = tr.querySelector('.row-actions');
      const openBtn = el('<button class="btn btn-sm btn-ghost">Open</button>');
      openBtn.onclick = () => openDetail(r.id, { canSell, onChanged: load });
      actions.appendChild(openBtn);

      tbody.appendChild(tr);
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
      paint(await api.salesList({ ...view }));
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body"><p class="muted">Could not load sales: ${esc(err.message)}</p></div>
      `));
    }
  }

  let timer = null;
  wrap.querySelector('[data-search]').oninput = (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => { view.search = value; view.page = 1; load(); }, 300);
  };
  wrap.querySelector('[data-from]').onchange   = (e) => { view.from = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-to]').onchange     = (e) => { view.to = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-pay]').onchange    = (e) => { view.paymentStatus = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-status]').onchange = (e) => { view.status = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  wrap.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  const newBtn = wrap.querySelector('[data-new]');
  if (newBtn) newBtn.onclick = showEntry;

  load();
  return wrap;
}

/* ---------------- one invoice ---------------- */

async function openDetail(id, { canSell, onChanged }) {
  const host = el('<div></div>');
  host.appendChild(skeletonRows(4));
  modal({ title: `Sale ${id}`, body: host, wide: true });

  let data;
  try {
    data = await api.salesGet(id);
  } catch (err) {
    host.replaceChildren(el(`<p class="muted">Could not load it: ${esc(err.message)}</p>`));
    return;
  }

  const { header: h, lines } = data;
  const cancelled = String(h.status).toLowerCase() === 'cancelled';
  const gst = h.cgst + h.sgst + h.igst;

  const body = el(`
    <div class="col" style="gap:16px">
      <div class="row wrap" style="gap:24px">
        <div><div class="small muted">Customer</div><div><b>${esc(h.customerName)}</b></div></div>
        <div><div class="small muted">Date</div><div>${esc(fmtDate(h.salesDate))}</div></div>
        <div><div class="small muted">Invoice</div><div>${esc(h.invoiceNumber || '—')}</div></div>
        <div><div class="small muted">Tax</div><div>${h.igst ? 'IGST (inter-state)' : 'CGST + SGST'}</div></div>
        ${h.salesperson ? `<div><div class="small muted">Salesperson</div><div>${esc(h.salesperson)}</div></div>` : ''}
        <div><div class="small muted">Status</div>
             <div>${cancelled ? '<span class="pill pill-danger">Cancelled</span>'
                              : `<span class="pill ${PAY_PILL[h.paymentStatus] || 'pill'}">${esc(h.paymentStatus)}</span>`}</div></div>
      </div>

      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>#</th><th>Code</th><th>Item</th>
            <th class="num">Qty</th><th class="num">Rate</th><th class="num">Discount</th>
            <th class="num">Taxable</th><th class="num">GST</th><th class="num">Total</th>
          </tr></thead>
          <tbody>${lines.map((l) => `
            <tr>
              <td class="small muted">${l.lineNo}</td>
              <td class="mono">${esc(l.itemCode)}</td>
              <td>${esc(l.itemName)}</td>
              <td class="num">${esc(fmtNum(l.quantity))} <span class="small muted">${esc(l.uom)}</span></td>
              <td class="num">${esc(fmtMoney(l.rate))}</td>
              <td class="num">${l.discountAmount ? esc(fmtMoney(l.discountAmount)) : '—'}</td>
              <td class="num">${esc(fmtMoney(l.taxable))}</td>
              <td class="num">${esc(fmtNum(l.gstRate))}%</td>
              <td class="num">${esc(fmtMoney(l.lineTotal))}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>

      <div class="row wrap" style="gap:24px;justify-content:flex-end">
        <div><div class="small muted">Taxable</div><div>${esc(fmtMoney(h.taxable))}</div></div>
        <div><div class="small muted">GST</div><div>${esc(fmtMoney(gst))}</div></div>
        ${h.additional ? `<div><div class="small muted">Charges</div><div>${esc(fmtMoney(h.additional))}</div></div>` : ''}
        ${h.roundOff ? `<div><div class="small muted">Round off</div><div>${esc(fmtMoney(h.roundOff))}</div></div>` : ''}
        <div><div class="small muted">Total</div>
             <div style="font-size:20px;font-weight:700">${esc(fmtMoney(h.grandTotal))}</div></div>
        <div><div class="small muted">Received</div><div>${esc(fmtMoney(h.received))}</div></div>
        <div><div class="small muted">Balance</div><div><b>${esc(fmtMoney(h.balance))}</b></div></div>
      </div>

      ${h.remarks ? `<p class="small muted">${esc(h.remarks)}</p>` : ''}

      <div class="modal-foot" data-foot></div>
    </div>
  `);

  const foot = body.querySelector('[data-foot]');
  const close = () => host.parentElement?.closeModal?.();

  const closeBtn = el('<button class="btn">Close</button>');
  closeBtn.onclick = close;
  foot.appendChild(closeBtn);

  if (canSell && !cancelled) {
    const cancelBtn = el('<button class="btn btn-danger">Cancel this sale</button>');
    cancelBtn.onclick = () => askCancel(h, { onDone: () => { close(); onChanged(); } });
    foot.appendChild(cancelBtn);
  }

  host.replaceChildren(body);
}

/** Cancelling needs a reason, and says plainly what it will do to stock. */
function askCancel(header, { onDone }) {
  const host = el(`
    <div class="col" style="gap:12px">
      <p>Cancelling <b>${esc(header.id)}</b> puts its stock back and marks the invoice
         cancelled. Nothing is deleted: both the sale and the reversal stay in the ledger.</p>
      <div class="field">
        <label for="sc-reason">Why is it being cancelled?</label>
        <input class="input" id="sc-reason" data-reason placeholder="Order withdrawn, wrong customer…" />
      </div>
      <div class="modal-foot" data-foot></div>
    </div>
  `);

  modal({ title: 'Cancel this sale', body: host });

  const foot = host.querySelector('[data-foot]');
  const close = () => host.parentElement?.closeModal?.();

  const back = el('<button class="btn">Keep it</button>');
  back.onclick = close;

  const go = el('<button class="btn btn-danger">Cancel the sale</button>');
  go.onclick = () => withBusy(go, async () => {
    const reason = host.querySelector('[data-reason]').value.trim();
    if (!reason) { toast('Give a reason first.', 'warn'); return; }
    try {
      const res = await api.salesCancel(header.id, reason);
      toast(res.alreadyCancelled
        ? 'It was already cancelled.'
        : `Cancelled. ${res.movementsReversed} stock movement(s) reversed.`, 'good');
      close();
      onDone();
    } catch (err) {
      toast(err.message, 'bad', 9000);
    }
  });

  foot.appendChild(back);
  foot.appendChild(go);
}

/* ---------------- entry ---------------- */

function buildEntry({ options, onLeave }) {
  const itemsByCode = new Map(options.items.map((i) => [i.code.toUpperCase(), i]));
  const customerById = new Map(options.customers.map((c) => [c.id, c]));
  const companyCode = options.company.stateCode;

  let saved = false;

  const blankLine = () => ({
    itemId: '', code: '', name: '', uom: '', inStock: 0,
    quantity: '', rate: '', discountPercent: '', gstRate: ''
  });

  const blankBlock = () => ({
    customerId: '', salesDate: options.today, invoiceNumber: '', invoiceDate: '',
    salesperson: '', additionalCharges: '', receivedAmount: '', remarks: '',
    lines: [blankLine()]
  });

  const draft = { blocks: [blankBlock()] };

  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card"><div class="card-body">
        <div class="row wrap" style="gap:12px;align-items:center">
          <div style="flex:1;min-width:240px">
            <b>New sale</b>
            <div class="small muted">
              One entry can cover several customers. Each becomes its own invoice;
              they share a batch so the day's work reads as one piece.
            </div>
          </div>
          <button class="btn btn-ghost" data-back>← Back to list</button>
        </div>
        ${options.allowNegativeStock
          ? '<p class="small muted" style="margin:10px 0 0">Settings currently allow stock to go negative.</p>'
          : '<p class="small muted" style="margin:10px 0 0">A line that would take an item below zero is refused when you save.</p>'}
      </div></div>

      <div data-blocks class="col" style="gap:16px"></div>

      <div class="row wrap" style="gap:8px">
        <button class="btn" data-add-block>+ Add another customer</button>
      </div>

      <div class="card" data-summary></div>
    </div>
  `);

  const blocksBox = wrap.querySelector('[data-blocks]');
  const summaryBox = wrap.querySelector('[data-summary]');

  wrap.appendChild(el(`<datalist id="se-items">${
    options.items.map((i) => `<option value="${esc(i.code)}">${esc(i.name)}</option>`).join('')
  }</datalist>`));

  /* ---- line arithmetic, mirroring the backend exactly ---- */

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  function lineMath(line) {
    const qty = numOf(line.quantity);
    const rate = numOf(line.rate);
    const gross = round2(qty * rate);
    const pct = numOf(line.discountPercent);
    const discount = pct > 0 ? round2(gross * pct / 100) : 0;
    const taxable = round2(gross - discount);
    const gstRate = line.gstRate === '' ? numOf(line.gstRateDefault) : numOf(line.gstRate);
    const tax = round2(taxable * gstRate / 100);
    return { qty, gross, discount, taxable, gstRate, tax, total: round2(taxable + tax) };
  }

  function blockTotals(block) {
    let taxable = 0, tax = 0;
    block.lines.forEach((l) => {
      if (!l.itemId) return;
      const m = lineMath(l);
      taxable = round2(taxable + m.taxable);
      tax = round2(tax + m.tax);
    });
    const additional = numOf(block.additionalCharges);
    const exact = round2(taxable + tax + additional);
    const grand = Math.round(exact);
    return { taxable, tax, additional, grand, roundOff: round2(grand - exact) };
  }

  /** Quantity wanted per item across EVERY customer in this entry. */
  function wantedByItem() {
    const want = new Map();
    draft.blocks.forEach((b) => b.lines.forEach((l) => {
      if (!l.itemId) return;
      want.set(l.itemId, (want.get(l.itemId) || 0) + numOf(l.quantity));
    }));
    return want;
  }

  function shortages() {
    const want = wantedByItem();
    const out = [];
    want.forEach((q, itemId) => {
      const item = options.items.find((i) => i.id === itemId);
      if (item && q > item.inStock) {
        out.push({ name: item.name, code: item.code, have: item.inStock, want: q });
      }
    });
    return out;
  }

  /* ---- drawing ---- */

  function paintAll() {
    blocksBox.replaceChildren(...draft.blocks.map((b, i) => blockCard(b, i)));
    paintSummary();
  }

  function blockCard(block, bi) {
    const customer = customerById.get(block.customerId);
    const interState = customer && customer.stateCode && customer.stateCode !== companyCode;

    const card = el(`
      <div class="card">
        <div class="card-head">
          <h3>Customer ${bi + 1}</h3>
          <span class="small muted" data-taxnote></span>
          ${draft.blocks.length > 1
            ? '<button class="btn btn-sm btn-ghost" data-drop-block>Remove this customer</button>' : ''}
        </div>
        <div class="card-body col" style="gap:14px">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:220px">
              <label>Customer</label>
              <select class="select" data-customer>
                <option value="">Choose a customer…</option>
                ${options.customers.map((c) => `
                  <option value="${esc(c.id)}" ${c.id === block.customerId ? 'selected' : ''}>
                    ${esc(c.name)}${c.state ? ' · ' + esc(c.state) : ''}
                  </option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:150px">
              <label>Sale date</label>
              <input class="input" type="date" max="${esc(options.today)}"
                     value="${esc(block.salesDate)}" data-date />
            </div>
            <div class="field" style="min-width:150px">
              <label>Invoice number</label>
              <input class="input" value="${esc(block.invoiceNumber)}" data-invoice placeholder="optional" />
            </div>
            <div class="field" style="min-width:150px">
              <label>Salesperson</label>
              <input class="input" value="${esc(block.salesperson)}" data-salesperson placeholder="optional" />
            </div>
          </div>

          <div data-credit></div>

          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>
                <th style="min-width:120px">Item code</th>
                <th style="min-width:180px">Item</th>
                <th class="num" style="min-width:80px">Qty</th>
                <th class="num" style="min-width:95px">Rate</th>
                <th class="num" style="min-width:75px">Disc %</th>
                <th class="num" style="min-width:70px">GST %</th>
                <th class="num" style="min-width:95px">Total</th>
                <th class="num"></th>
              </tr></thead>
              <tbody data-lines></tbody>
            </table>
          </div>

          <div class="row wrap" style="gap:8px">
            <button class="btn btn-sm" data-add-line>+ Add line</button>
          </div>

          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="min-width:150px">
              <label>Other charges</label>
              <input class="input num" type="number" step="0.01" min="0"
                     value="${esc(block.additionalCharges)}" data-additional placeholder="0.00" />
            </div>
            <div class="field" style="min-width:150px">
              <label>Received now</label>
              <input class="input num" type="number" step="0.01" min="0"
                     value="${esc(block.receivedAmount)}" data-received placeholder="0.00" />
            </div>
            <div class="field" style="flex:1;min-width:200px">
              <label>Remarks</label>
              <input class="input" value="${esc(block.remarks)}" data-remarks placeholder="optional" />
            </div>
            <div style="text-align:right;min-width:170px" data-blocktotal></div>
          </div>
        </div>
      </div>
    `);

    const taxNote = card.querySelector('[data-taxnote]');
    if (customer) {
      taxNote.textContent = customer.stateCode
        ? (interState ? `IGST — ${customer.state || 'out of state'}` : `CGST + SGST — ${customer.state || 'in state'}`)
        : 'no state on this customer; GST cannot be split';
    }

    /* credit standing, when a limit is set */
    const creditBox = card.querySelector('[data-credit]');
    if (customer && customer.creditLimit > 0) {
      const t = blockTotals(block);
      const adding = Math.max(0, round2(t.grand - numOf(block.receivedAmount)));
      const after = round2(customer.outstanding + adding);
      const over = after > customer.creditLimit;
      creditBox.replaceChildren(el(`
        <div class="small ${over ? '' : 'muted'}">
          ${over ? '<b>Past the credit limit.</b> ' : ''}
          Credit limit ${esc(fmtMoney(customer.creditLimit))} ·
          already owes ${esc(fmtMoney(customer.outstanding))} ·
          this invoice would add ${esc(fmtMoney(adding))} → ${esc(fmtMoney(after))}
        </div>
      `));
    }

    /* lines */
    const tbody = card.querySelector('[data-lines]');
    const drawLines = () => {
      tbody.replaceChildren(...block.lines.map((l, li) => lineRow(block, l, li, drawLines)));
      const t = blockTotals(block);
      card.querySelector('[data-blocktotal]').replaceChildren(el(`
        <div>
          <div class="small muted">Taxable ${esc(fmtMoney(t.taxable))} · GST ${esc(fmtMoney(t.tax))}</div>
          <div style="font-size:20px;font-weight:700">${esc(fmtMoney(t.grand))}</div>
        </div>
      `));
    };
    drawLines();

    /* wiring */
    card.querySelector('[data-customer]').onchange = (e) => {
      block.customerId = e.target.value;
      // The default GST and rate stay as typed; only the tax split changes.
      paintAll();
    };
    card.querySelector('[data-date]').onchange    = (e) => { block.salesDate = e.target.value; };
    card.querySelector('[data-invoice]').oninput  = (e) => { block.invoiceNumber = e.target.value; };
    card.querySelector('[data-salesperson]').oninput = (e) => { block.salesperson = e.target.value; };
    card.querySelector('[data-remarks]').oninput  = (e) => { block.remarks = e.target.value; };
    card.querySelector('[data-additional]').oninput = (e) => {
      block.additionalCharges = e.target.value; drawLines(); paintSummary();
    };
    card.querySelector('[data-received]').oninput = (e) => {
      block.receivedAmount = e.target.value; paintAll();
    };
    card.querySelector('[data-add-line]').onclick = () => { block.lines.push(blankLine()); drawLines(); paintSummary(); };

    const dropBlock = card.querySelector('[data-drop-block]');
    if (dropBlock) dropBlock.onclick = () => {
      draft.blocks.splice(bi, 1);
      paintAll();
    };

    return card;
  }

  function lineRow(block, line, li, redraw) {
    const m = lineMath(line);
    const want = wantedByItem().get(line.itemId) || 0;
    const item = line.itemId ? options.items.find((i) => i.id === line.itemId) : null;
    const short = item && want > item.inStock;

    const tr = el(`
      <tr>
        <td><input class="input" list="se-items" data-code value="${esc(line.code)}"
                   placeholder="Code" style="min-width:110px" /></td>
        <td><span class="small" data-name>${esc(line.name || '—')}</span></td>
        <td class="num"><input class="input num" type="number" step="0.001" min="0"
                   data-qty value="${esc(line.quantity)}" style="min-width:70px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0"
                   data-rate value="${esc(line.rate)}" style="min-width:85px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0" max="100"
                   data-disc value="${esc(line.discountPercent)}" style="min-width:65px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0" max="28"
                   data-gst value="${esc(line.gstRate)}" style="min-width:60px" /></td>
        <td class="num"><b data-total>${esc(fmtMoney(m.total))}</b></td>
        <td class="num"><button class="btn btn-sm btn-ghost" data-drop title="Remove line">✕</button></td>
      </tr>
    `);

    const nameBox = tr.querySelector('[data-name]');
    const gstInput = tr.querySelector('[data-gst]');

    if (item) {
      nameBox.replaceChildren(el(`
        <span class="small">
          ${esc(item.name)} · ${esc(item.uom)}
          <span class="${short ? '' : 'muted'}">
            — ${short ? '<b>only ' : ''}${esc(fmtNum(item.inStock))}${short ? ' in stock</b>' : ' in stock'}
          </span>
        </span>
      `));
    }

    tr.querySelector('[data-code]').oninput = (e) => {
      const code = e.target.value.trim().toUpperCase();
      const found = itemsByCode.get(code);
      if (found) {
        line.itemId = found.id;
        line.code = found.code;
        line.name = found.name;
        line.uom = found.uom;
        line.inStock = found.inStock;
        line.gstRateDefault = found.gstRate;
        if (line.rate === '' && found.rate) line.rate = found.rate;
        if (line.gstRate === '') gstInput.value = found.gstRate;
        line.gstRate = line.gstRate === '' ? found.gstRate : line.gstRate;
      } else {
        line.itemId = '';
        line.code = e.target.value;
        line.name = '';
      }
      redraw();
      paintSummary();
    };

    tr.querySelector('[data-qty]').oninput  = (e) => { line.quantity = e.target.value; redraw(); paintSummary(); };
    tr.querySelector('[data-rate]').oninput = (e) => { line.rate = e.target.value; redraw(); paintSummary(); };
    tr.querySelector('[data-disc]').oninput = (e) => { line.discountPercent = e.target.value; redraw(); paintSummary(); };
    gstInput.oninput = (e) => { line.gstRate = e.target.value; redraw(); paintSummary(); };

    tr.querySelector('[data-drop]').onclick = () => {
      if (block.lines.length === 1) block.lines[0] = blankLine();
      else block.lines.splice(li, 1);
      redraw();
      paintSummary();
    };

    return tr;
  }

  function paintSummary() {
    let grand = 0, invoices = 0, units = 0;
    draft.blocks.forEach((b) => {
      if (!b.customerId || !b.lines.some((l) => l.itemId)) return;
      invoices += 1;
      grand = round2(grand + blockTotals(b).grand);
      b.lines.forEach((l) => { if (l.itemId) units += numOf(l.quantity); });
    });

    const short = shortages();

    const body = el(`
      <div class="card-body">
        ${short.length ? `
          <div class="small" style="margin-bottom:12px">
            <b>Not enough stock for this entry:</b>
            ${short.map((s) => `${esc(s.code)} ${esc(s.name)} — ${esc(fmtNum(s.have))} on hand,
               this entry needs ${esc(fmtNum(s.want))}`).join('; ')}.
            ${options.allowNegativeStock
              ? 'Settings allow negative stock, so this will still save.'
              : 'Saving will be refused until the quantity comes down or stock goes up.'}
          </div>` : ''}
        <div class="row wrap" style="gap:16px;align-items:flex-end">
          <div>
            <div class="small muted">${invoices} invoice(s) · ${fmtNum(units)} unit(s)</div>
            <div style="font-size:22px;font-weight:700">${esc(fmtMoney(grand))}</div>
            <div class="small muted">total to be invoiced</div>
          </div>
          <span class="spacer"></span>
          <button class="btn btn-ghost" data-discard>Discard</button>
          <button class="btn btn-primary btn-lg" data-save>Save sale</button>
        </div>
        <p class="small muted" style="margin:12px 0 0">
          Nothing is saved until the server confirms it. Stock leaves the ledger
          only after the invoice rows are safely written.
        </p>
      </div>
    `);

    body.querySelector('[data-discard]').onclick = () => leave();
    const saveBtn = body.querySelector('[data-save]');
    saveBtn.onclick = () => withBusy(saveBtn, submit);

    summaryBox.replaceChildren(body);
  }

  /* ---- leaving ---- */

  const isDirty = () => draft.blocks.some((b) =>
    b.customerId || b.invoiceNumber || b.salesperson || b.remarks ||
    b.additionalCharges || b.receivedAmount ||
    b.lines.some((l) => l.itemId || l.quantity || l.rate));

  async function leave() {
    if (!saved && isDirty()) {
      const ok = await confirmDialog({
        title: 'Discard this sale?',
        message: 'What has been typed will be lost. Nothing has been saved yet.',
        confirmLabel: 'Discard',
        danger: true
      });
      if (!ok) return;
    }
    onLeave();
  }

  wrap.querySelector('[data-back]').onclick = () => leave();
  wrap.querySelector('[data-add-block]').onclick = () => { draft.blocks.push(blankBlock()); paintAll(); };

  /* ---- validate and save ---- */

  function validate() {
    const problems = [];
    const usable = draft.blocks.filter((b) => b.customerId || b.lines.some((l) => l.itemId));

    if (!usable.length) problems.push('Choose a customer and add at least one line.');

    usable.forEach((b, bi) => {
      const who = `Customer ${bi + 1}`;
      if (!b.customerId) problems.push(`${who}: choose a customer.`);
      if (!b.salesDate) problems.push(`${who}: pick a sale date.`);

      const lines = b.lines.filter((l) => l.itemId);
      if (!lines.length) problems.push(`${who}: add at least one line with an item code that exists.`);

      lines.forEach((l, li) => {
        if (!(numOf(l.quantity) > 0)) problems.push(`${who}, line ${li + 1} (${l.code}): quantity must be more than zero.`);
        if (numOf(l.rate) < 0) problems.push(`${who}, line ${li + 1} (${l.code}): rate cannot be negative.`);
      });

      const t = blockTotals(b);
      if (numOf(b.receivedAmount) > t.grand) {
        problems.push(`${who}: received (${fmtMoney(numOf(b.receivedAmount))}) is more than the invoice total (${fmtMoney(t.grand)}).`);
      }

      const seen = new Set();
      lines.forEach((l) => {
        if (seen.has(l.itemId)) problems.push(`${who}: ${l.code} appears twice — combine it into one line.`);
        seen.add(l.itemId);
      });
    });

    const invoiceSeen = new Set();
    usable.forEach((b, bi) => {
      const key = `${b.customerId}::${(b.invoiceNumber || '').trim().toUpperCase()}`;
      if (!b.invoiceNumber) return;
      if (invoiceSeen.has(key)) problems.push(`Invoice ${b.invoiceNumber} is entered twice for the same customer.`);
      invoiceSeen.add(key);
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
      idempotencyKey: newIdempotencyKey('SAL'),
      customers: draft.blocks
        .filter((b) => b.customerId && b.lines.some((l) => l.itemId))
        .map((b) => ({
          customerId: b.customerId,
          salesDate: b.salesDate,
          invoiceNumber: b.invoiceNumber,
          invoiceDate: b.invoiceDate,
          salesperson: b.salesperson,
          additionalCharges: b.additionalCharges,
          receivedAmount: b.receivedAmount,
          remarks: b.remarks,
          lines: b.lines.filter((l) => l.itemId).map((l) => ({
            itemId: l.itemId,
            quantity: l.quantity,
            rate: l.rate,
            discountPercent: l.discountPercent,
            gstRate: l.gstRate
          }))
        }))
    };

    let result;
    try {
      result = await api.salesSave(payload);
    } catch (err) {
      toast(err.message, 'bad', 12000);
      return;
    }

    saved = true;
    toast(`${result.count} invoice(s) saved · batch ${result.batchId}`, 'good', 6000);

    modal({
      title: 'Saved',
      body: el(`
        <div class="col" style="gap:12px">
          <p>The invoices are on the sheet and the stock has gone out of the ledger.</p>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>Sale ID</th><th>Customer</th><th>Invoice</th>
                <th class="num">Lines</th><th class="num">Total</th><th class="num">Balance</th></tr></thead>
              <tbody>${result.saved.map((s) => `
                <tr>
                  <td class="mono small">${esc(s.salesId)}</td>
                  <td>${esc(s.customerName)}${s.interState ? ' <span class="small muted">IGST</span>' : ''}</td>
                  <td class="small">${esc(s.invoiceNumber || '—')}</td>
                  <td class="num">${esc(fmtNum(s.lines))}</td>
                  <td class="num">${esc(fmtMoney(s.grandTotal))}</td>
                  <td class="num">${esc(fmtMoney(s.balance))}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `),
      wide: true
    });

    onLeave();
  }

  paintAll();
  return wrap;
}
