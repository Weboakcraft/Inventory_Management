/**
 * purchase.js — M2: the purchase screen.
 *
 * Two views in one route: a list of what has been bought, and an entry form
 * that can carry several vendors at once, each with its own invoice.
 *
 * Habits this file keeps:
 *
 *   - The totals on screen are a preview. They are worked out with the same
 *     arithmetic as the backend, but the figures that get stored are the ones
 *     the backend returns, and those are what the success message reports.
 *   - Nothing says "saved" until the server has said so.
 *   - A form with typing in it is never thrown away by a stray click. Leaving
 *     entry asks first.
 *   - CGST/SGST versus IGST follows the vendor's state code, shown on screen
 *     so the user can see which one is being applied and why.
 */

import { api, newIdempotencyKey } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtNum, fmtDate, fmtDateTime
} from '../ui.js';

/* ---------------- arithmetic ---------------- */

/** Rounds to paise. Mirrors money() in the backend. */
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const numOf = (v) => (Number(v) || 0);

/**
 * Prices one line. This is deliberately the same shape as purchaseLine_() in
 * backend/Purchase.gs: if the two ever disagree, the preview is wrong and the
 * stored invoice is right.
 */
function priceLine(line, interState) {
  const quantity = numOf(line.quantity);
  const rate = money(line.rate);
  const gross = money(quantity * rate);

  const discountPercent = numOf(line.discountPercent);
  const discountAmount = discountPercent > 0
    ? money(gross * discountPercent / 100)
    : money(line.discountAmount);

  const taxable = money(gross - Math.min(discountAmount, gross));
  const gstRate = numOf(line.gstRate);
  const tax = money(taxable * gstRate / 100);

  let cgst = 0, sgst = 0, igst = 0;
  if (interState) {
    igst = tax;
  } else {
    cgst = money(tax / 2);
    sgst = money(tax - cgst);
  }

  return {
    gross, discountAmount, taxable, gstRate, tax, cgst, sgst, igst,
    total: money(taxable + tax)
  };
}

/** Totals one vendor block. */
function priceBlock(block) {
  const interState = !!block.interState;
  const priced = block.lines.map((l) => priceLine(l, interState));

  const sum = (pick) => money(priced.reduce((t, p) => t + pick(p), 0));

  const subTotal = sum((p) => p.gross);
  const discount = sum((p) => p.discountAmount);
  const taxable  = sum((p) => p.taxable);
  const cgst     = sum((p) => p.cgst);
  const sgst     = sum((p) => p.sgst);
  const igst     = sum((p) => p.igst);
  const additional = money(block.additionalCharges);

  const exact = money(taxable + cgst + sgst + igst + additional);
  const grand = Math.round(exact);

  return {
    priced, subTotal, discount, taxable, cgst, sgst, igst, additional,
    roundOff: money(grand - exact),
    grand,
    paid: money(block.paidAmount),
    balance: money(grand - money(block.paidAmount))
  };
}

/* ---------------- the route ---------------- */

export async function renderPurchase(state) {
  const canEdit = can(state, 'PURCHASE');

  const [options, first] = await Promise.all([
    api.purchaseOptions(),
    api.purchaseList({ page: 1 })
  ]);

  const page = el('<div class="col" style="gap:16px"></div>');

  /* The two views swap inside this node, so the route itself never reloads. */
  const host = el('<div></div>');
  page.appendChild(host);

  function showList(result) {
    host.replaceChildren(buildList({ state, options, canEdit, first: result || first, showEntry }));
  }

  function showEntry() {
    if (!options.vendors.length) {
      toast('Add a vendor first — a purchase has to be from someone.', 'warn', 6000);
      return;
    }
    host.replaceChildren(buildEntry({
      options,
      onCancel: () => showList(),
      onSaved: async () => {
        // Reload rather than patching the table, so what is shown is what the
        // sheet now holds.
        const fresh = await api.purchaseList({ page: 1 });
        showList(fresh);
      }
    }));
  }

  showList();
  return page;
}

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

/* ---------------- list view ---------------- */

function buildList({ state, options, canEdit, first, showEntry }) {
  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="p-search">Search</label>
              <input class="input" id="p-search" type="search"
                     placeholder="Vendor, invoice no, purchase id…" data-search />
            </div>
            <div class="field" style="min-width:140px">
              <label for="p-from">From</label>
              <input class="input" id="p-from" type="date" data-from />
            </div>
            <div class="field" style="min-width:140px">
              <label for="p-to">To</label>
              <input class="input" id="p-to" type="date" data-to />
            </div>
            <div class="field" style="min-width:140px">
              <label for="p-status">Show</label>
              <select class="select" id="p-status" data-status>
                <option value="active">Active only</option>
                <option value="all">All</option>
                <option value="cancelled">Cancelled only</option>
              </select>
            </div>
            <span class="spacer"></span>
            ${canEdit
              ? '<button class="btn btn-primary" data-new>+ New purchase</button>'
              : '<span class="small muted">Your role can view purchases but not enter them.</span>'}
          </div>
        </div>
      </div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>Purchases</h3>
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

  const view = { page: 1, search: '', from: '', to: '', status: 'active' };

  function paint(result) {
    const { rows, total, page: p, totalPages, totals } = result;

    // el() returns a single node, so each tile is built separately.
    const kpi = (label, value) => el(`
      <div class="card"><div class="card-body">
        <div class="small muted">${esc(label)}</div>
        <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      </div></div>
    `);
    kpiBox.replaceChildren(
      kpi('Purchases',   fmtNum(totals?.purchases ?? 0)),
      kpi('Total value', fmtMoney(totals?.grandTotal ?? 0)),
      kpi('Outstanding', fmtMoney(totals?.balance ?? 0))
    );
    countBox.textContent = total ? `${fmtNum(total)} matching` : '';

    if (!rows.length) {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(emptyState({
        icon: '📦',
        title: view.search || view.from || view.to
          ? 'No purchases match those filters'
          : 'No purchases entered yet',
        message: view.search || view.from || view.to
          ? 'Widen the dates, or switch Show to All.'
          : 'Enter your first purchase to start building stock.',
        action: canEdit && !view.search
          ? (() => {
              const b = el('<button class="btn btn-primary" style="margin-top:12px">+ New purchase</button>');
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
            <th>Purchase ID</th><th>Date</th><th>Vendor</th><th>Invoice</th>
            <th>Tax</th><th class="num">Taxable</th><th class="num">GST</th>
            <th class="num">Total</th><th class="num">Balance</th>
            <th>Payment</th><th>Status</th><th class="num">Actions</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    rows.forEach((row) => {
      const gst = money(row.cgst + row.sgst + row.igst);
      const taxKind = row.igst > 0 ? 'IGST' : (gst > 0 ? 'CGST+SGST' : '—');
      const cancelled = String(row.status).toLowerCase() === 'cancelled';

      const tr = el(`
        <tr${cancelled ? ' style="opacity:.6"' : ''}>
          <td class="mono">${esc(row.id)}</td>
          <td>${esc(fmtDate(row.purchaseDate))}</td>
          <td>${esc(row.vendorName)}</td>
          <td>${esc(row.invoiceNumber || '—')}</td>
          <td><span class="small muted">${esc(taxKind)}</span></td>
          <td class="num">${esc(fmtMoney(row.taxable))}</td>
          <td class="num">${esc(fmtMoney(gst))}</td>
          <td class="num"><b>${esc(fmtMoney(row.grandTotal))}</b></td>
          <td class="num">${esc(fmtMoney(row.balance))}</td>
          <td><span class="pill ${paymentPill(row.paymentStatus)}">${esc(row.paymentStatus || '—')}</span></td>
          <td><span class="pill ${cancelled ? 'pill-danger' : 'pill-success'}">${esc(row.status)}</span></td>
          <td class="num row-actions"></td>
        </tr>
      `);

      const actions = tr.querySelector('.row-actions');

      const viewBtn = el('<button class="btn btn-sm btn-ghost">View</button>');
      viewBtn.onclick = () => openDetail(row.id);
      actions.appendChild(viewBtn);

      if (canEdit && !cancelled) {
        const cancelBtn = el('<button class="btn btn-sm btn-danger">Cancel</button>');
        cancelBtn.onclick = () => askCancel(row, load);
        actions.appendChild(cancelBtn);
      }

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
      const result = await api.purchaseList({
        page: view.page,
        search: view.search,
        status: view.status,
        from: view.from,
        to: view.to
      });
      paint(result);
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body">
          <p class="muted">Could not load purchases: ${esc(err.message)}</p>
        </div>
      `));
    }
  }

  /* ---- filters ---- */

  let timer = null;
  wrap.querySelector('[data-search]').oninput = (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => { view.search = value; view.page = 1; load(); }, 300);
  };
  ['from', 'to', 'status'].forEach((key) => {
    wrap.querySelector(`[data-${key}]`).onchange = (e) => {
      view[key] = e.target.value; view.page = 1; load();
    };
  });
  wrap.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  wrap.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  const newBtn = wrap.querySelector('[data-new]');
  if (newBtn) newBtn.onclick = showEntry;

  paint(first);
  return wrap;
}

function paymentPill(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'pill-success';
  if (s === 'partial') return 'pill-warning';
  return 'pill';
}

/* ---------------- one purchase, in full ---------------- */

async function openDetail(id) {
  // The modal opens at once with a skeleton; its contents are swapped in when
  // the reply arrives, so a slow connection does not look like a dead click.
  const host = el('<div></div>');
  host.appendChild(skeletonRows(4));
  modal({ title: `Purchase ${id}`, body: host, wide: true });

  try {
    const { header: h, lines } = await api.purchaseGet(id);
    const interState = h.igst > 0;

    const rows = lines.map((l) => `
      <tr>
        <td class="num">${l.lineNo}</td>
        <td class="mono">${esc(l.itemCode)}</td>
        <td>${esc(l.itemName)}</td>
        <td class="num">${esc(fmtNum(l.quantity))}</td>
        <td>${esc(l.uom)}</td>
        <td class="num">${esc(fmtMoney(l.rate))}</td>
        <td class="num">${l.discountAmount ? esc(fmtMoney(l.discountAmount)) : '—'}</td>
        <td class="num">${esc(fmtMoney(l.taxable))}</td>
        <td class="num">${esc(fmtNum(l.gstRate))}%</td>
        <td class="num">${esc(fmtMoney(l.cgst + l.sgst + l.igst))}</td>
        <td class="num"><b>${esc(fmtMoney(l.lineTotal))}</b></td>
      </tr>
    `).join('');

    const line = (label, value, strong) => `
      <div class="row" style="justify-content:space-between;padding:4px 0">
        <span class="${strong ? '' : 'muted small'}">${esc(label)}</span>
        <span class="${strong ? '' : 'small'}" ${strong ? 'style="font-weight:700"' : ''}>${esc(value)}</span>
      </div>`;

    host.replaceChildren(el(`
      <div class="col" style="gap:16px">
        <div class="grid grid-2">
          <div>
            ${line('Vendor', h.vendorName)}
            ${line('Purchase date', fmtDate(h.purchaseDate))}
            ${line('Type', h.purchaseType)}
            ${line('Invoice', h.invoiceNumber || '—')}
            ${line('Invoice date', h.invoiceDate ? fmtDate(h.invoiceDate) : '—')}
            ${line('Batch', h.batchId)}
          </div>
          <div>
            ${line('Entered by', h.createdBy)}
            ${line('Entered at', fmtDateTime(h.createdAt))}
            ${line('Tax applied', interState ? 'IGST (inter-state)' : 'CGST + SGST (intra-state)')}
            ${line('Status', h.status)}
            ${h.remarks ? line('Remarks', h.remarks) : ''}
          </div>
        </div>

        <div class="table-wrap">
          <table class="tbl">
            <thead><tr>
              <th class="num">#</th><th>Code</th><th>Item</th>
              <th class="num">Qty</th><th>UOM</th><th class="num">Rate</th>
              <th class="num">Disc</th><th class="num">Taxable</th>
              <th class="num">GST %</th><th class="num">GST</th><th class="num">Total</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>

        <div style="max-width:360px;margin-left:auto;width:100%">
          ${line('Sub total', fmtMoney(h.subTotal))}
          ${h.discount ? line('Discount', '− ' + fmtMoney(h.discount)) : ''}
          ${line('Taxable', fmtMoney(h.taxable))}
          ${interState
            ? line('IGST', fmtMoney(h.igst))
            : line('CGST', fmtMoney(h.cgst)) + line('SGST', fmtMoney(h.sgst))}
          ${h.additional ? line('Additional charges', fmtMoney(h.additional)) : ''}
          ${h.roundOff ? line('Round off', fmtMoney(h.roundOff)) : ''}
          ${line('Grand total', fmtMoney(h.grandTotal), true)}
          ${line('Paid', fmtMoney(h.paid))}
          ${line('Balance', fmtMoney(h.balance), true)}
        </div>
      </div>
    `));
  } catch (err) {
    host.replaceChildren(el(`<p class="muted">Could not load this purchase: ${esc(err.message)}</p>`));
  }
}

/* ---------------- cancelling ---------------- */

async function askCancel(row, reload) {
  const body = el(`
    <div class="col" style="gap:12px">
      <p>Cancelling <b>${esc(row.id)}</b> (${esc(row.vendorName)}, ${esc(fmtMoney(row.grandTotal))})
         will take its stock back out. The record stays, marked cancelled.</p>
      <div class="field">
        <label for="p-cancel-reason">Why is it being cancelled?</label>
        <input class="input" id="p-cancel-reason" placeholder="Wrong invoice, goods returned, entered twice…" />
        <div class="field-error" data-err style="display:none"></div>
      </div>
      <p class="small muted">If any of this stock has already gone out, the cancellation will be
         refused rather than pushing the item negative.</p>
    </div>
  `);

  const confirmBtn = el('<button class="btn btn-danger">Cancel purchase</button>');
  const keepBtn = el('<button class="btn btn-ghost">Keep it</button>');
  const foot = el('<div class="row" style="gap:8px;justify-content:flex-end"></div>');
  foot.append(keepBtn, confirmBtn);

  modal({ title: 'Cancel purchase', body, footer: foot });

  // modal() appends synchronously, so the body's parent carries closeModal.
  const close = () => body.parentElement?.closeModal?.();
  keepBtn.onclick = close;

  confirmBtn.onclick = () => withBusy(confirmBtn, async () => {
    const input = body.querySelector('#p-cancel-reason');
    const err = body.querySelector('[data-err]');
    const reason = input.value.trim();
    if (!reason) {
      err.textContent = 'A reason is needed, so the record explains itself later.';
      err.style.display = '';
      input.focus();
      return;
    }
    const res = await api.purchaseCancel(row.id, reason);
    close();
    toast(res.alreadyCancelled
      ? 'That purchase was already cancelled.'
      : `${row.id} cancelled · ${res.movementsReversed} stock entries reversed`, 'good');
    reload();
  });
}

/* ---------------- entry ---------------- */

function buildEntry({ options, onCancel, onSaved }) {
  const itemsByCode = new Map(options.items.map((i) => [i.code.toUpperCase(), i]));
  const vendorsById = new Map(options.vendors.map((v) => [v.id, v]));

  /* The whole entry lives in this object; the DOM only reflects it. */
  const draft = {
    purchaseDate: options.today,
    vendors: []
  };
  let saved = false;

  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="min-width:170px">
              <label for="pe-date">Purchase date</label>
              <input class="input" id="pe-date" type="date" max="${esc(options.today)}"
                     value="${esc(options.today)}" data-date />
            </div>
            <div style="flex:1;min-width:200px">
              <p class="small muted" style="margin:0">
                Company state: <b>${esc(options.company.state || options.company.stateCode || '—')}</b>.
                A vendor in the same state is taxed CGST + SGST; any other state is IGST.
              </p>
            </div>
            <span class="spacer"></span>
            <button class="btn btn-ghost" data-back>← Back to list</button>
          </div>
        </div>
      </div>

      <div class="col" style="gap:16px" data-blocks></div>

      <div class="row wrap" style="gap:8px">
        <button class="btn" data-add-vendor>+ Add another vendor</button>
      </div>

      <div class="card" data-summary></div>
    </div>
  `);

  const blocksBox = wrap.querySelector('[data-blocks]');
  const summaryBox = wrap.querySelector('[data-summary]');

  /* One shared datalist for every item input — 287 options rendered once. */
  const datalist = el(`<datalist id="pe-items">${
    options.items.map((i) => `<option value="${esc(i.code)}">${esc(i.name)}</option>`).join('')
  }</datalist>`);
  wrap.appendChild(datalist);

  /* ---- draft shape ---- */

  const blankLine = () => ({
    itemId: '', code: '', name: '', uom: '', quantity: '', rate: '',
    discountPercent: '', discountAmount: '', gstRate: '', description: '', remarks: ''
  });

  function addVendor(vendorId) {
    const vendor = vendorsById.get(vendorId) || options.vendors[0];
    draft.vendors.push({
      vendorId: vendor.id,
      interState: isInterState(vendor),
      purchaseType: 'Credit',
      invoiceNumber: '',
      invoiceDate: '',
      additionalCharges: '',
      paidAmount: '',
      remarks: '',
      lines: [blankLine()]
    });
    paint();
  }

  const isInterState = (vendor) =>
    !!(vendor && options.company.stateCode && vendor.stateCode &&
       vendor.stateCode !== options.company.stateCode);

  /* ---- painting ---- */

  function paint() {
    blocksBox.replaceChildren(...draft.vendors.map((block, bi) => vendorCard(block, bi)));
    paintSummary();
  }

  function vendorCard(block, bi) {
    const vendor = vendorsById.get(block.vendorId);
    const totals = priceBlock(block);

    const card = el(`
      <div class="card">
        <div class="card-head">
          <h3>Vendor ${bi + 1}</h3>
          <div class="row" style="gap:8px;align-items:center">
            <span class="pill ${block.interState ? 'pill-warning' : 'pill-primary'}">
              ${block.interState ? 'IGST' : 'CGST + SGST'}
            </span>
            ${draft.vendors.length > 1
              ? '<button class="btn btn-sm btn-danger" data-remove>Remove vendor</button>'
              : ''}
          </div>
        </div>
        <div class="card-body col" style="gap:14px">
          <div class="grid grid-form">
            <div class="field">
              <label for="pe-v-${bi}">Vendor</label>
              <select class="select" id="pe-v-${bi}" data-vendor>
                ${options.vendors.map((v) => `
                  <option value="${esc(v.id)}" ${v.id === block.vendorId ? 'selected' : ''}>
                    ${esc(v.name)}${v.stateCode ? ` · ${esc(v.stateCode)}` : ''}
                  </option>`).join('')}
              </select>
              <div class="small muted">
                ${vendor?.gstin ? `GSTIN ${esc(vendor.gstin)}` : 'No GSTIN on record'}
                ${vendor && !vendor.stateCode ? ' · <b>no state code — GST cannot be worked out</b>' : ''}
              </div>
            </div>
            <div class="field">
              <label for="pe-t-${bi}">Type</label>
              <select class="select" id="pe-t-${bi}" data-type>
                ${options.purchaseTypes.map((t) => `
                  <option value="${esc(t)}" ${t === block.purchaseType ? 'selected' : ''}>${esc(t)}</option>
                `).join('')}
              </select>
            </div>
            <div class="field">
              <label for="pe-i-${bi}">Invoice number</label>
              <input class="input" id="pe-i-${bi}" data-invoice
                     value="${esc(block.invoiceNumber)}" placeholder="As printed on the bill" />
            </div>
            <div class="field">
              <label for="pe-id-${bi}">Invoice date</label>
              <input class="input" id="pe-id-${bi}" type="date" data-invoice-date
                     value="${esc(block.invoiceDate)}" />
            </div>
          </div>

          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>
                <th style="min-width:120px">Item code</th>
                <th style="min-width:160px">Item</th>
                <th class="num" style="min-width:80px">Qty</th>
                <th class="num" style="min-width:100px">Rate</th>
                <th class="num" style="min-width:80px">Disc %</th>
                <th class="num" style="min-width:80px">GST %</th>
                <th class="num" style="min-width:100px">Taxable</th>
                <th class="num" style="min-width:90px">GST</th>
                <th class="num" style="min-width:110px">Total</th>
                <th class="num"></th>
              </tr></thead>
              <tbody data-lines></tbody>
            </table>
          </div>

          <div class="row wrap" style="gap:8px">
            <button class="btn btn-sm" data-add-line>+ Add line</button>
          </div>

          <div class="grid grid-2" style="gap:16px">
            <div class="grid grid-form">
              <div class="field">
                <label for="pe-ac-${bi}">Additional charges</label>
                <input class="input num" id="pe-ac-${bi}" type="number" step="0.01" min="0"
                       data-additional value="${esc(block.additionalCharges)}"
                       placeholder="Freight, packing…" />
              </div>
              <div class="field">
                <label for="pe-p-${bi}">Paid now</label>
                <input class="input num" id="pe-p-${bi}" type="number" step="0.01" min="0"
                       data-paid value="${esc(block.paidAmount)}" placeholder="0" />
              </div>
              <div class="field" style="grid-column:1/-1">
                <label for="pe-r-${bi}">Remarks</label>
                <input class="input" id="pe-r-${bi}" data-remarks value="${esc(block.remarks)}" />
              </div>
            </div>
            <div data-block-totals></div>
          </div>
        </div>
      </div>
    `);

    /* ---- lines ---- */

    const tbody = card.querySelector('[data-lines]');
    block.lines.forEach((line, li) => tbody.appendChild(lineRow(block, bi, line, li)));

    card.querySelector('[data-add-line]').onclick = () => {
      block.lines.push(blankLine());
      paint();
    };

    /* ---- header fields ---- */

    card.querySelector('[data-vendor]').onchange = (e) => {
      block.vendorId = e.target.value;
      block.interState = isInterState(vendorsById.get(block.vendorId));
      paint();                        // the tax split changed, so repaint
    };
    card.querySelector('[data-type]').onchange = (e) => { block.purchaseType = e.target.value; };
    card.querySelector('[data-invoice]').oninput = (e) => { block.invoiceNumber = e.target.value; };
    card.querySelector('[data-invoice-date]').onchange = (e) => { block.invoiceDate = e.target.value; };
    card.querySelector('[data-additional]').oninput = (e) => {
      block.additionalCharges = e.target.value; refreshTotals();
    };
    card.querySelector('[data-paid]').oninput = (e) => {
      block.paidAmount = e.target.value; refreshTotals();
    };
    card.querySelector('[data-remarks]').oninput = (e) => { block.remarks = e.target.value; };

    const removeBtn = card.querySelector('[data-remove]');
    if (removeBtn) removeBtn.onclick = async () => {
      const hasData = block.lines.some((l) => l.itemId || l.quantity || l.rate);
      if (hasData) {
        const ok = await confirmDialog({
          title: 'Remove this vendor?',
          message: 'The lines typed under it will be discarded.',
          confirmLabel: 'Remove',
          danger: true
        });
        if (!ok) return;
      }
      draft.vendors.splice(bi, 1);
      paint();
    };

    /* ---- block totals ---- */

    const totalsBox = card.querySelector('[data-block-totals]');

    function refreshTotals() {
      const t = priceBlock(block);
      const row = (label, value, strong) => `
        <div class="row" style="justify-content:space-between;padding:3px 0">
          <span class="${strong ? '' : 'muted small'}">${esc(label)}</span>
          <span ${strong ? 'style="font-weight:700"' : 'class="small"'}>${esc(value)}</span>
        </div>`;

      totalsBox.replaceChildren(el(`
        <div style="max-width:320px;margin-left:auto;width:100%">
          ${row('Sub total', fmtMoney(t.subTotal))}
          ${t.discount ? row('Discount', '− ' + fmtMoney(t.discount)) : ''}
          ${row('Taxable', fmtMoney(t.taxable))}
          ${block.interState
            ? row('IGST', fmtMoney(t.igst))
            : row('CGST', fmtMoney(t.cgst)) + row('SGST', fmtMoney(t.sgst))}
          ${t.additional ? row('Additional charges', fmtMoney(t.additional)) : ''}
          ${t.roundOff ? row('Round off', fmtMoney(t.roundOff)) : ''}
          ${row('Invoice total', fmtMoney(t.grand), true)}
          ${t.paid ? row('Balance', fmtMoney(t.balance)) : ''}
          <p class="small muted" style="margin:8px 0 0">Preview — the stored figures are the
             ones the server returns.</p>
        </div>
      `));
      paintSummary();
    }

    card._refreshTotals = refreshTotals;
    refreshTotals();
    return card;
  }

  function lineRow(block, bi, line, li) {
    const tr = el(`
      <tr>
        <td><input class="input" list="pe-items" data-code
                   value="${esc(line.code)}" placeholder="Code" style="min-width:110px" /></td>
        <td><span class="small" data-name>${esc(line.name || '—')}</span></td>
        <td class="num"><input class="input num" type="number" step="0.001" min="0"
                   data-qty value="${esc(line.quantity)}" style="min-width:70px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0"
                   data-rate value="${esc(line.rate)}" style="min-width:90px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0" max="100"
                   data-disc value="${esc(line.discountPercent)}" style="min-width:70px" /></td>
        <td class="num"><input class="input num" type="number" step="0.01" min="0" max="28"
                   data-gst value="${esc(line.gstRate)}" style="min-width:70px" /></td>
        <td class="num" data-taxable>—</td>
        <td class="num" data-tax>—</td>
        <td class="num" data-total>—</td>
        <td class="num"><button class="btn btn-sm btn-ghost" data-drop title="Remove line">✕</button></td>
      </tr>
    `);

    const nameBox = tr.querySelector('[data-name]');

    function refreshLine() {
      const p = priceLine(line, block.interState);
      tr.querySelector('[data-taxable]').textContent = line.itemId ? fmtMoney(p.taxable) : '—';
      tr.querySelector('[data-tax]').textContent = line.itemId ? fmtMoney(p.tax) : '—';
      tr.querySelector('[data-total]').textContent = line.itemId ? fmtMoney(p.total) : '—';
      const card = tr.closest('.card');
      if (card && card._refreshTotals) card._refreshTotals();
    }

    tr.querySelector('[data-code]').oninput = (e) => {
      const code = e.target.value.trim().toUpperCase();
      const item = itemsByCode.get(code);
      if (item) {
        line.itemId = item.id;
        line.code = item.code;
        line.name = item.name;
        line.uom = item.uom;
        // The item's own figures are the starting point; either can be typed over.
        if (line.gstRate === '') line.gstRate = item.gstRate;
        if (line.rate === '' && item.rate) line.rate = item.rate;
        nameBox.textContent = `${item.name} · ${item.uom}`;
        tr.querySelector('[data-gst]').value = line.gstRate;
        tr.querySelector('[data-rate]').value = line.rate;
      } else {
        line.itemId = '';
        line.code = e.target.value;
        line.name = '';
        nameBox.textContent = code ? 'no item with that code' : '—';
      }
      refreshLine();
    };

    tr.querySelector('[data-qty]').oninput  = (e) => { line.quantity = e.target.value; refreshLine(); };
    tr.querySelector('[data-rate]').oninput = (e) => { line.rate = e.target.value; refreshLine(); };
    tr.querySelector('[data-disc]').oninput = (e) => { line.discountPercent = e.target.value; refreshLine(); };
    tr.querySelector('[data-gst]').oninput  = (e) => { line.gstRate = e.target.value; refreshLine(); };

    tr.querySelector('[data-drop]').onclick = () => {
      if (block.lines.length === 1) {
        block.lines[0] = blankLine();
      } else {
        block.lines.splice(li, 1);
      }
      paint();
    };

    if (line.itemId) nameBox.textContent = `${line.name} · ${line.uom}`;
    refreshLine();
    return tr;
  }

  /* ---- the submission summary ---- */

  function paintSummary() {
    const totals = draft.vendors.map(priceBlock);
    const grand = money(totals.reduce((t, x) => t + x.grand, 0));
    const lines = draft.vendors.reduce((t, b) => t + b.lines.filter((l) => l.itemId).length, 0);

    const body = el(`
      <div class="card-body">
        <div class="row wrap" style="gap:16px;align-items:flex-end">
          <div>
            <div class="small muted">${draft.vendors.length} vendor(s) · ${lines} line(s)</div>
            <div style="font-size:26px;font-weight:700">${esc(fmtMoney(grand))}</div>
            <div class="small muted">Preview total across all vendors</div>
          </div>
          <span class="spacer"></span>
          <button class="btn btn-ghost" data-cancel>Discard</button>
          <button class="btn btn-primary btn-lg" data-save>Save purchase</button>
        </div>
        <p class="small muted" style="margin:12px 0 0">
          Each vendor is saved as its own purchase under one batch. Google Sheets has no
          multi-table transaction, so if a later vendor fails the earlier ones stay saved —
          you will be told exactly which ones went through.
        </p>
      </div>
    `);

    body.querySelector('[data-cancel]').onclick = () => leave();
    const saveBtn = body.querySelector('[data-save]');
    saveBtn.onclick = () => withBusy(saveBtn, submit);

    summaryBox.replaceChildren(body);
  }

  /* ---- leaving ---- */

  async function leave() {
    if (!saved && isDirty()) {
      const ok = await confirmDialog({
        title: 'Discard this entry?',
        message: 'What has been typed will be lost. Nothing has been saved yet.',
        confirmLabel: 'Discard',
        danger: true
      });
      if (!ok) return;
    }
    onCancel();
  }

  const isDirty = () => draft.vendors.some((b) =>
    b.invoiceNumber || b.paidAmount || b.additionalCharges || b.remarks ||
    b.lines.some((l) => l.itemId || l.quantity || l.rate));

  wrap.querySelector('[data-back]').onclick = () => leave();
  wrap.querySelector('[data-date]').onchange = (e) => { draft.purchaseDate = e.target.value; };
  wrap.querySelector('[data-add-vendor]').onclick = () => addVendor(options.vendors[0].id);

  /* ---- saving ---- */

  /**
   * Checks what can be checked here, so an obvious mistake is caught before a
   * round trip. The backend checks all of it again — this is politeness, not
   * security.
   */
  function validate() {
    const problems = [];

    if (!draft.purchaseDate) problems.push('Pick a purchase date.');

    draft.vendors.forEach((block, i) => {
      const vendor = vendorsById.get(block.vendorId);
      const label = vendor ? vendor.name : `Vendor ${i + 1}`;
      const usable = block.lines.filter((l) => l.itemId);

      if (!usable.length) {
        problems.push(`${label}: add at least one item with a code that exists.`);
        return;
      }

      usable.forEach((l, li) => {
        if (!(numOf(l.quantity) > 0)) problems.push(`${label}, line ${li + 1}: quantity must be more than zero.`);
        if (l.rate === '' || numOf(l.rate) < 0) problems.push(`${label}, line ${li + 1}: enter a rate.`);
        if (numOf(l.gstRate) > 0 && !vendor?.stateCode) {
          problems.push(`${label}: no state code on the vendor, so GST cannot be split. Fix the vendor first.`);
        }
      });

      const t = priceBlock(block);
      if (money(block.paidAmount) > t.grand) {
        problems.push(`${label}: paid amount is more than the invoice total.`);
      }
    });

    // The same invoice number twice for one vendor is almost always a slip.
    const seen = new Set();
    draft.vendors.forEach((block) => {
      const key = `${block.vendorId}::${String(block.invoiceNumber).trim().toUpperCase()}`;
      if (!String(block.invoiceNumber).trim()) return;
      if (seen.has(key)) {
        problems.push(`Invoice ${block.invoiceNumber} appears twice for the same vendor.`);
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
      idempotencyKey: newIdempotencyKey('PUR'),
      vendors: draft.vendors.map((block) => ({
        vendorId: block.vendorId,
        purchaseType: block.purchaseType,
        purchaseDate: draft.purchaseDate,
        invoiceNumber: block.invoiceNumber,
        invoiceDate: block.invoiceDate,
        additionalCharges: block.additionalCharges,
        paidAmount: block.paidAmount,
        remarks: block.remarks,
        lines: block.lines.filter((l) => l.itemId).map((l) => ({
          itemId: l.itemId,
          quantity: l.quantity,
          rate: l.rate,
          discountPercent: l.discountPercent,
          gstRate: l.gstRate,
          description: l.description,
          remarks: l.remarks
        }))
      }))
    };

    let result;
    try {
      result = await api.purchaseSave(payload);
    } catch (err) {
      // Some of it may have been saved; the message from the server says so
      // when that happened. Never pretend the entry is gone.
      toast(err.message, 'bad', 10000);
      return;
    }

    saved = true;
    const total = result.saved.reduce((t, s) => t + s.grandTotal, 0);
    toast(`${result.count} purchase(s) saved · ${fmtMoney(total)} · batch ${result.batchId}`, 'good', 6000);

    modal({
      title: 'Saved',
      body: el(`
        <div class="col" style="gap:12px">
          <p>Stock has been received and the ledger updated.</p>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>Purchase ID</th><th>Vendor</th><th>Invoice</th>
                <th class="num">Lines</th><th class="num">Total</th><th>Tax</th></tr></thead>
              <tbody>${result.saved.map((s) => `
                <tr>
                  <td class="mono">${esc(s.purchaseId)}</td>
                  <td>${esc(s.vendorName)}</td>
                  <td>${esc(s.invoiceNumber || '—')}</td>
                  <td class="num">${esc(String(s.lines))}</td>
                  <td class="num"><b>${esc(fmtMoney(s.grandTotal))}</b></td>
                  <td class="small muted">${s.interState ? 'IGST' : 'CGST+SGST'}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
          <p class="small muted">Batch ${esc(result.batchId)}</p>
        </div>
      `),
      wide: true
    });

    onSaved();
  }

  /* Start with one vendor block ready to type into. */
  addVendor(options.vendors[0].id);
  return wrap;
}
