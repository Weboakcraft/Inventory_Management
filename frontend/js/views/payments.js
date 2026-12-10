/**
 * payments.js — M6: money out to vendors, money in from customers.
 *
 * The screen is built around one figure: what is actually outstanding. The
 * backend works that out from the invoice, what has been settled, and any
 * debit or credit note against it, and refuses anything larger. This screen
 * shows all three parts of that sum rather than only the answer, because a
 * person who cannot see why 426 is owed on an 1180 invoice will assume the
 * figure is wrong.
 *
 * The amount boxes are capped and totalled as you type, but the cap shown
 * here is a courtesy. Whatever the browser believes, the backend reads the
 * position again at save time and refuses an overpay.
 */

import { api, newIdempotencyKey } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtDate
} from '../ui.js';

const numOf = (v) => (Number(v) || 0);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

const KINDS = {
  PAYMENT: {
    kind: 'PAYMENT',
    label: 'Payments',
    one: 'Payment',
    party: 'Vendor',
    parties: 'Vendors',
    doc: 'Purchase',
    note: 'debit note',
    verb: 'paid',
    owedLabel: 'We owe',
    refundLabel: 'Due back to us',
    blurb: 'Money going out to vendors, against their invoices. A debit note reduces what is owed, so the amount allowed here is the invoice less anything sent back.'
  },
  RECEIPT: {
    kind: 'RECEIPT',
    label: 'Receipts',
    one: 'Receipt',
    party: 'Customer',
    parties: 'Customers',
    doc: 'Sale',
    note: 'credit note',
    verb: 'received',
    owedLabel: 'Owed to us',
    refundLabel: 'Due back to them',
    blurb: 'Money coming in from customers, against our invoices. A credit note reduces what they owe, so the amount allowed here is the invoice less anything returned.'
  }
};

/* ================= the screen ================= */

export async function renderPayments(state) {
  const canPay = can(state, 'PAYMENT');

  const page = el('<div class="col" style="gap:16px"></div>');

  const switcher = el(`
    <div class="card"><div class="card-body">
      <div class="row wrap" style="gap:12px;align-items:center">
        <div class="row" style="gap:6px">
          <button class="btn btn-sm" data-kind="PAYMENT">Payments</button>
          <button class="btn btn-sm" data-kind="RECEIPT">Receipts</button>
        </div>
        <span class="small muted" style="flex:1;min-width:240px" data-blurb></span>
      </div>
    </div></div>
  `);

  const host = el('<div></div>');
  page.appendChild(switcher);
  page.appendChild(host);

  let kind = 'PAYMENT';

  const paint = async () => {
    switcher.querySelectorAll('[data-kind]').forEach((b) => {
      const on = b.dataset.kind === kind;
      b.className = 'btn btn-sm' + (on ? ' btn-primary' : '');
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    switcher.querySelector('[data-blurb]').textContent = KINDS[kind].blurb;

    host.replaceChildren(skeletonRows(4));
    try {
      host.replaceChildren(await renderOneKind(state, kind, canPay, paint));
    } catch (err) {
      host.replaceChildren(el(`
        <div class="card"><div class="card-body">
          <div class="empty">
            <div class="empty-icon">⚠</div>
            <div class="empty-title">Could not load ${esc(KINDS[kind].label.toLowerCase())}</div>
            <div class="small">${esc(err.message)}</div>
          </div>
        </div></div>
      `));
    }
  };

  switcher.querySelectorAll('[data-kind]').forEach((b) => {
    b.onclick = () => { kind = b.dataset.kind; paint(); };
  });

  await paint();
  return page;
}

async function renderOneKind(state, kind, canPay, reload) {
  const K = KINDS[kind];
  const [list, options] = await Promise.all([
    api.paymentsList({ kind, status: 'active' }),
    api.paymentOptions(kind)
  ]);

  const wrap = el('<div class="col" style="gap:16px"></div>');

  /* ---- what is outstanding overall ---- */

  const kpi = el(`
    <div class="grid grid-kpi">
      <div class="card"><div class="card-body">
        <div class="small muted">${esc(K.owedLabel)}</div>
        <div style="font-size:24px;font-weight:700">${esc(fmtMoney(options.totalPayable))}</div>
        <div class="small muted">${options.parties.filter((p) => p.payable > 0).length} ${esc(K.parties.toLowerCase())}</div>
      </div></div>
      <div class="card"><div class="card-body">
        <div class="small muted">${esc(K.refundLabel)}</div>
        <div style="font-size:24px;font-weight:700">${esc(fmtMoney(options.totalRefundDue))}</div>
        <div class="small muted">after ${esc(K.note)}s</div>
      </div></div>
      <div class="card"><div class="card-body">
        <div class="small muted">${esc(K.label)} recorded</div>
        <div style="font-size:24px;font-weight:700">${list.totals.entries}</div>
        <div class="small muted">cancelled ones excluded</div>
      </div></div>
      <div class="card"><div class="card-body">
        <div class="small muted">Total ${esc(K.verb)}</div>
        <div style="font-size:24px;font-weight:700">${esc(fmtMoney(list.totals.amount))}</div>
        <div class="small muted">${list.totals.byMode.map((m) => esc(m.mode)).join(' · ') || '—'}</div>
      </div></div>
    </div>
  `);
  wrap.appendChild(kpi);

  /* ---- who to settle ---- */

  const owing = options.parties.filter((p) => p.payable > 0 || p.refundDue > 0);

  const outstanding = el(`
    <div class="card">
      <div class="card-head">
        <h3>Outstanding by ${esc(K.party.toLowerCase())}</h3>
        ${canPay ? `<button class="btn btn-primary btn-sm" data-new>Record ${esc(K.one.toLowerCase())}</button>` : ''}
      </div>
      <div class="card-body" style="padding-top:0" data-owing></div>
    </div>
  `);

  const owingBody = outstanding.querySelector('[data-owing]');
  if (!owing.length) {
    owingBody.appendChild(emptyState({
      icon: '✓',
      title: `Nothing outstanding`,
      message: `No ${K.party.toLowerCase()} has an unsettled ${K.doc.toLowerCase()} right now.`
    }));
  } else {
    owingBody.appendChild(el(`
      <div style="overflow-x:auto"><table class="table">
        <thead><tr>
          <th>${esc(K.party)}</th>
          <th class="num">Open ${esc(K.doc.toLowerCase())}s</th>
          <th class="num">${esc(K.owedLabel)}</th>
          <th class="num">${esc(K.refundLabel)}</th>
          <th></th>
        </tr></thead>
        <tbody>${owing.map((p) => `
          <tr>
            <td>
              <div style="font-weight:600">${esc(p.name)}</div>
              <div class="small muted">${esc(p.id)}${p.terms ? ' · ' + esc(p.terms) : ''}</div>
            </td>
            <td class="num">${p.openDocuments || '—'}</td>
            <td class="num" style="font-weight:600">${p.payable > 0 ? esc(fmtMoney(p.payable)) : '—'}</td>
            <td class="num">${p.refundDue > 0 ? esc(fmtMoney(p.refundDue)) : '—'}</td>
            <td class="num">
              <button class="btn btn-ghost btn-sm" data-open-party="${esc(p.id)}">View</button>
            </td>
          </tr>
        `).join('')}</tbody>
      </table></div>
    `));
  }
  wrap.appendChild(outstanding);

  owingBody.querySelectorAll('[data-open-party]').forEach((b) => {
    b.onclick = () => showParty(kind, b.dataset.openParty, canPay, reload);
  });

  const newBtn = outstanding.querySelector('[data-new]');
  if (newBtn) newBtn.onclick = () => startEntry(kind, options, reload);

  /* ---- what has been recorded ---- */

  wrap.appendChild(renderLedger(kind, list, options, canPay, reload));
  return wrap;
}

/* ================= the recorded list ================= */

function renderLedger(kind, firstPage, options, canPay, reload) {
  const K = KINDS[kind];

  const card = el(`
    <div class="card">
      <div class="card-head"><h3>${esc(K.label)} recorded</h3></div>
      <div class="card-body">
        <div class="row wrap" style="gap:8px">
          <input class="input" data-search placeholder="Search ${esc(K.one.toLowerCase())}, ${esc(K.party.toLowerCase())}, ${esc(K.doc.toLowerCase())} or reference" style="flex:1;min-width:220px" />
          <select class="input" data-mode style="max-width:160px">
            <option value="all">Any mode</option>
            ${options.modes.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
          </select>
          <select class="input" data-status style="max-width:150px">
            <option value="active">Active</option>
            <option value="cancelled">Cancelled</option>
            <option value="all">All</option>
          </select>
          <input class="input" type="date" data-from style="max-width:150px" />
          <input class="input" type="date" data-to style="max-width:150px" />
        </div>
      </div>
      <div class="card-body" style="padding-top:0" data-rows></div>
    </div>
  `);

  const body = card.querySelector('[data-rows]');
  let page = 1;

  const draw = (data) => {
    if (!data.rows.length) {
      body.replaceChildren(emptyState({
        icon: '📄',
        title: `No ${K.label.toLowerCase()} match`,
        message: 'Change the filters, or record one.'
      }));
      return;
    }

    const node = el(`
      <div class="col" style="gap:10px">
        <div style="overflow-x:auto"><table class="table">
          <thead><tr>
            <th>${esc(K.one)}</th><th>Date</th><th>${esc(K.party)}</th>
            <th>Against</th><th>Mode</th><th>Reference</th>
            <th class="num">Amount</th><th>Status</th>
          </tr></thead>
          <tbody>${data.rows.map((r) => `
            <tr data-id="${esc(r.id)}" style="cursor:pointer">
              <td style="font-weight:600">${esc(r.id)}</td>
              <td>${esc(fmtDate(r.date))}</td>
              <td>${esc(r.partyName)}</td>
              <td>${esc(r.documentId || '—')}</td>
              <td>${esc(r.mode)}</td>
              <td class="small muted">${esc(r.reference || '—')}</td>
              <td class="num" style="font-weight:600">${esc(fmtMoney(r.amount))}</td>
              <td>${r.status === 'Cancelled'
                ? '<span class="pill pill-danger">Cancelled</span>'
                : '<span class="pill pill-success">Active</span>'}</td>
            </tr>
          `).join('')}</tbody>
        </table></div>
        <div class="row small muted" style="gap:12px">
          <span>${data.total} in total${data.totalPages > 1 ? ` · page ${data.page} of ${data.totalPages}` : ''}</span>
          <span class="spacer"></span>
          ${data.page > 1 ? '<button class="btn btn-ghost btn-sm" data-prev>Previous</button>' : ''}
          ${data.page < data.totalPages ? '<button class="btn btn-ghost btn-sm" data-next>Next</button>' : ''}
        </div>
      </div>
    `);

    node.querySelectorAll('tbody tr').forEach((tr) => {
      tr.onclick = () => showOne(kind, tr.dataset.id, canPay, reload);
    });
    const prev = node.querySelector('[data-prev]');
    const next = node.querySelector('[data-next]');
    if (prev) prev.onclick = () => { page -= 1; load(); };
    if (next) next.onclick = () => { page += 1; load(); };

    body.replaceChildren(node);
  };

  const read = () => ({
    kind,
    page,
    search: card.querySelector('[data-search]').value.trim(),
    mode: card.querySelector('[data-mode]').value,
    status: card.querySelector('[data-status]').value,
    from: card.querySelector('[data-from]').value,
    to: card.querySelector('[data-to]').value
  });

  const load = async () => {
    body.replaceChildren(skeletonRows(4));
    try {
      draw(await api.paymentsList(read()));
    } catch (err) {
      body.replaceChildren(el(`<div class="small" style="color:var(--danger)">${esc(err.message)}</div>`));
    }
  };

  let timer;
  card.querySelectorAll('[data-search],[data-mode],[data-status],[data-from],[data-to]').forEach((input) => {
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { page = 1; load(); }, 240);
    });
  });

  draw(firstPage);
  return card;
}

/* ================= one party's position ================= */

async function showParty(kind, partyId, canPay, reload) {
  const K = KINDS[kind];
  const host = el('<div></div>');
  host.appendChild(skeletonRows(4));

  modal({ title: `${K.party} position`, body: host, wide: true });

  let data;
  try {
    data = await api.paymentOutstanding(kind, partyId);
  } catch (err) {
    host.replaceChildren(el(`<div class="small" style="color:var(--danger)">${esc(err.message)}</div>`));
    return;
  }

  host.replaceChildren(el(`
    <div class="col" style="gap:14px">
      <div>
        <div style="font-size:17px;font-weight:700">${esc(data.party.name)}</div>
        <div class="small muted">${esc(data.party.id)}${data.party.gstin ? ' · ' + esc(data.party.gstin) : ''}${data.party.terms ? ' · ' + esc(data.party.terms) : ''}</div>
      </div>

      <div class="row wrap small" style="gap:18px">
        <span>Invoiced <b>${esc(fmtMoney(data.totals.invoiced))}</b></span>
        <span>${esc(K.note)}s <b>${esc(fmtMoney(data.totals.returnCredit))}</b></span>
        <span>${esc(K.verb)} <b>${esc(fmtMoney(data.totals.settled))}</b></span>
        <span>${esc(K.owedLabel)} <b>${esc(fmtMoney(data.totals.payable))}</b></span>
        ${data.totals.refundDue > 0 ? `<span>${esc(K.refundLabel)} <b>${esc(fmtMoney(data.totals.refundDue))}</b></span>` : ''}
      </div>

      ${data.documents.length ? `
        <div style="overflow-x:auto"><table class="table">
          <thead><tr>
            <th>${esc(K.doc)}</th><th>Date</th>
            <th class="num">Invoice</th><th class="num">${esc(K.note)}</th>
            <th class="num">${esc(K.verb)}</th><th class="num">Outstanding</th>
          </tr></thead>
          <tbody>${data.documents.map((d) => `
            <tr>
              <td>
                <div style="font-weight:600">${esc(d.id)}</div>
                ${d.invoiceNumber ? `<div class="small muted">${esc(d.invoiceNumber)}</div>` : ''}
              </td>
              <td>${esc(fmtDate(d.date))}</td>
              <td class="num">${esc(fmtMoney(d.grandTotal))}</td>
              <td class="num">${d.returnCredit > 0 ? '− ' + esc(fmtMoney(d.returnCredit)) : '—'}</td>
              <td class="num">
                ${esc(fmtMoney(d.settled))}
                ${d.settledAtEntry > 0 ? `<div class="small muted">${esc(fmtMoney(d.settledAtEntry))} at entry</div>` : ''}
              </td>
              <td class="num" style="font-weight:600${d.payable < 0 ? ';color:var(--warning)' : ''}">
                ${d.payable < 0
                  ? esc(fmtMoney(-d.payable)) + ' back'
                  : (d.payable > 0 ? esc(fmtMoney(d.payable)) : 'settled')}
              </td>
            </tr>
          `).join('')}</tbody>
        </table></div>
      ` : `<div class="small muted">No ${esc(K.doc.toLowerCase())}s on record for this ${esc(K.party.toLowerCase())}.</div>`}

      <div class="small muted">
        Outstanding is the invoice less any ${esc(K.note)} and less what has already been
        ${esc(K.verb)}. A figure shown as “back” means more was ${esc(K.verb)} than is now owed,
        because goods were returned afterwards.
      </div>
    </div>
  `));
}

/* ================= recording ================= */

function startEntry(kind, options, reload) {
  const K = KINDS[kind];

  const candidates = options.parties.filter((p) => p.payable > 0);
  if (!candidates.length) {
    toast(`No ${K.party.toLowerCase()} has anything outstanding, so there is nothing to record.`, 'warn');
    return;
  }

  const host = el('<div></div>');
  host.appendChild(el(`
    <div class="col" style="gap:12px">
      <div class="small muted">Pick the ${esc(K.party.toLowerCase())} this ${esc(K.one.toLowerCase())} is for.</div>
      <input class="input" data-find placeholder="Search ${esc(K.parties.toLowerCase())}" />
      <div style="max-height:320px;overflow-y:auto" data-hits></div>
    </div>
  `));

  modal({ title: `Record ${K.one.toLowerCase()} — choose ${K.party.toLowerCase()}`, body: host, wide: true });

  const hits = host.querySelector('[data-hits]');
  const find = host.querySelector('[data-find]');

  const draw = (term) => {
    const t = term.trim().toLowerCase();
    const rows = candidates.filter((p) =>
      !t || p.name.toLowerCase().includes(t) || p.id.toLowerCase().includes(t));

    if (!rows.length) {
      hits.replaceChildren(el('<div class="small muted">No match with anything outstanding.</div>'));
      return;
    }

    const node = el(`
      <table class="table">
        <tbody>${rows.map((p) => `
          <tr data-pick="${esc(p.id)}" style="cursor:pointer">
            <td>
              <div style="font-weight:600">${esc(p.name)}</div>
              <div class="small muted">${esc(p.id)} · ${p.openDocuments} open</div>
            </td>
            <td class="num" style="font-weight:600">${esc(fmtMoney(p.payable))}</td>
          </tr>
        `).join('')}</tbody>
      </table>
    `);
    node.querySelectorAll('[data-pick]').forEach((tr) => {
      tr.onclick = () => {
        host.parentElement?.closeModal?.();
        openForm(kind, tr.dataset.pick, options, reload);
      };
    });
    hits.replaceChildren(node);
  };

  let timer;
  find.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => draw(find.value), 200);
  });
  draw('');
  find.focus();
}

async function openForm(kind, partyId, options, reload) {
  const K = KINDS[kind];

  const host = el('<div></div>');
  host.appendChild(skeletonRows(4));
  modal({ title: `Record ${K.one.toLowerCase()}`, body: host, wide: true });

  let data;
  try {
    data = await api.paymentOutstanding(kind, partyId);
  } catch (err) {
    host.replaceChildren(el(`<div class="small" style="color:var(--danger)">${esc(err.message)}</div>`));
    return;
  }

  const open = data.documents.filter((d) => d.payable > 0);
  if (!open.length) {
    host.replaceChildren(el(`
      <div class="small muted">
        ${esc(data.party.name)} has nothing outstanding${data.totals.refundDue > 0
          ? `, and in fact ${esc(fmtMoney(data.totals.refundDue))} is due back the other way`
          : ''}.
      </div>
    `));
    return;
  }

  const form = el(`
    <div class="col" style="gap:14px">
      <div>
        <div style="font-size:16px;font-weight:700">${esc(data.party.name)}</div>
        <div class="small muted">${esc(data.party.id)} · ${esc(K.owedLabel.toLowerCase())} ${esc(fmtMoney(data.totals.payable))}</div>
      </div>

      <div class="grid grid-form">
        <div class="field">
          <label>Date</label>
          <input class="input" type="date" data-date value="${esc(data.today)}" max="${esc(data.today)}" />
        </div>
        <div class="field">
          <label>Mode</label>
          <select class="input" data-mode>
            ${data.modes.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Reference number</label>
          <input class="input" data-reference placeholder="Cheque / UTR / UPI ref" />
        </div>
      </div>

      <div style="overflow-x:auto"><table class="table">
        <thead><tr>
          <th>${esc(K.doc)}</th><th>Date</th>
          <th class="num">Invoice</th><th class="num">${esc(K.note)}</th>
          <th class="num">${esc(K.verb)}</th><th class="num">Outstanding</th>
          <th class="num" style="min-width:140px">Amount now</th>
        </tr></thead>
        <tbody>${open.map((d, i) => `
          <tr data-row="${i}">
            <td>
              <div style="font-weight:600">${esc(d.id)}</div>
              ${d.invoiceNumber ? `<div class="small muted">${esc(d.invoiceNumber)}</div>` : ''}
            </td>
            <td>${esc(fmtDate(d.date))}</td>
            <td class="num">${esc(fmtMoney(d.grandTotal))}</td>
            <td class="num">${d.returnCredit > 0 ? '− ' + esc(fmtMoney(d.returnCredit)) : '—'}</td>
            <td class="num">${d.settled > 0 ? esc(fmtMoney(d.settled)) : '—'}</td>
            <td class="num" data-payable>${esc(fmtMoney(d.payable))}</td>
            <td class="num">
              <input class="input num" type="number" step="0.01" min="0" max="${d.payable}"
                     data-amount="${esc(d.id)}" placeholder="0.00" style="max-width:130px" />
            </td>
          </tr>
        `).join('')}</tbody>
      </table></div>

      <div class="row wrap" style="gap:10px;align-items:flex-end">
        <div class="field" style="flex:1;min-width:220px">
          <label>Remarks</label>
          <input class="input" data-remarks placeholder="Optional" />
        </div>
        <div class="row" style="gap:8px">
          <button class="btn btn-ghost btn-sm" data-fill>Fill all outstanding</button>
          <button class="btn btn-ghost btn-sm" data-clear>Clear</button>
        </div>
      </div>

      <div class="row" style="gap:16px;align-items:center;border-top:1px solid var(--border);padding-top:12px">
        <div>
          <div class="small muted">${esc(K.one)} total</div>
          <div style="font-size:22px;font-weight:700" data-total>${esc(fmtMoney(0))}</div>
        </div>
        <span class="spacer"></span>
        <span class="small muted" data-warn></span>
        <button class="btn btn-primary" data-save>Record ${esc(K.one.toLowerCase())}</button>
      </div>

      <div class="small muted">
        The cap on each box is what is outstanding right now. The backend checks it again
        when saving, so a ${esc(K.note)} added in the meantime cannot slip through.
      </div>
    </div>
  `);

  host.replaceChildren(form);

  const totalNode = form.querySelector('[data-total]');
  const warnNode = form.querySelector('[data-warn]');
  const amounts = Array.from(form.querySelectorAll('[data-amount]'));

  const recompute = () => {
    let total = 0;
    let over = 0;
    amounts.forEach((input) => {
      const doc = open.find((d) => d.id === input.dataset.amount);
      const v = round2(numOf(input.value));
      if (v > doc.payable) {
        over += 1;
        input.style.borderColor = 'var(--danger)';
      } else {
        input.style.borderColor = '';
      }
      total = round2(total + Math.min(v, doc.payable));
    });
    totalNode.textContent = fmtMoney(total);
    warnNode.textContent = over
      ? `${over} amount${over > 1 ? 's are' : ' is'} more than what is outstanding.`
      : '';
    warnNode.style.color = over ? 'var(--danger)' : '';
    return { total, over };
  };

  amounts.forEach((input) => input.addEventListener('input', recompute));

  form.querySelector('[data-fill]').onclick = () => {
    amounts.forEach((input) => {
      const doc = open.find((d) => d.id === input.dataset.amount);
      input.value = String(doc.payable);
    });
    recompute();
  };
  form.querySelector('[data-clear]').onclick = () => {
    amounts.forEach((input) => { input.value = ''; });
    recompute();
  };

  /* One key per submission, so a retry cannot record the money twice. */
  let idempotencyKey = newIdempotencyKey(kind === 'PAYMENT' ? 'PAY' : 'RCP');

  form.querySelector('[data-save]').onclick = (e) => withBusy(e.currentTarget, async () => {
    const { over } = recompute();
    if (over) {
      toast('Bring every amount down to what is outstanding first.', 'warn');
      return;
    }

    const allocations = amounts.map((input) => ({
      documentId: input.dataset.amount,
      amount: round2(numOf(input.value))
    })).filter((a) => a.amount > 0);

    if (!allocations.length) {
      toast(`Put an amount against at least one ${K.doc.toLowerCase()}.`, 'warn');
      return;
    }

    const total = allocations.reduce((s, a) => round2(s + a.amount), 0);
    const ok = await confirmDialog({
      title: `Record this ${K.one.toLowerCase()}?`,
      message: `${fmtMoney(total)} ${K.verb} ${kind === 'PAYMENT' ? 'to' : 'from'} ` +
               `${data.party.name}, across ${allocations.length} ${K.doc.toLowerCase()}` +
               `${allocations.length > 1 ? 's' : ''}.`,
      confirmLabel: `Record ${K.one.toLowerCase()}`
    });
    if (!ok) return;

    try {
      const result = await api.paymentSave({
        idempotencyKey,
        kind,
        partyId: data.party.id,
        date: form.querySelector('[data-date]').value,
        mode: form.querySelector('[data-mode]').value,
        referenceNumber: form.querySelector('[data-reference]').value.trim(),
        remarks: form.querySelector('[data-remarks]').value.trim(),
        allocations
      });

      toast(
        `${result.label} recorded: ${fmtMoney(result.total)} across ${result.count} ` +
        `${K.doc.toLowerCase()}${result.count > 1 ? 's' : ''}.`,
        'good'
      );
      host.parentElement?.closeModal?.();
      reload();
    } catch (err) {
      // A fresh key would let a second attempt record the same money again, so
      // the key is kept until the server has answered one way or the other.
      if (err.code === 'TIMEOUT' || err.code === 'NETWORK') {
        toast(
          `The server did not answer. Do NOT retype this ${K.one.toLowerCase()} — ` +
          `open the list and check whether it was saved.`,
          'bad', 12000
        );
        return;
      }
      idempotencyKey = newIdempotencyKey(kind === 'PAYMENT' ? 'PAY' : 'RCP');
      toast(err.message, 'bad', 9000);
    }
  });
}

/* ================= one entry ================= */

async function showOne(kind, id, canPay, reload) {
  const K = KINDS[kind];
  const host = el('<div></div>');
  host.appendChild(skeletonRows(3));
  modal({ title: `${K.one} ${id}`, body: host, wide: true });

  let data;
  try {
    data = await api.paymentGet(kind, id);
  } catch (err) {
    host.replaceChildren(el(`<div class="small" style="color:var(--danger)">${esc(err.message)}</div>`));
    return;
  }

  const e = data.entry;
  const d = data.document;

  const node = el(`
    <div class="col" style="gap:14px">
      <div class="row wrap" style="gap:16px">
        <div style="flex:1;min-width:200px">
          <div style="font-size:17px;font-weight:700">${esc(e.partyName)}</div>
          <div class="small muted">${esc(e.partyId)}</div>
        </div>
        <div class="num">
          <div class="small muted">Amount</div>
          <div style="font-size:22px;font-weight:700">${esc(fmtMoney(e.amount))}</div>
        </div>
      </div>

      <div class="row wrap small" style="gap:18px">
        <span>Date <b>${esc(fmtDate(e.date))}</b></span>
        <span>Mode <b>${esc(e.mode)}</b></span>
        ${e.reference ? `<span>Reference <b>${esc(e.reference)}</b></span>` : ''}
        <span>Against <b>${esc(e.documentId || '—')}</b></span>
        <span>Status <b>${esc(e.status)}</b></span>
      </div>

      ${d ? `
        <div class="card"><div class="card-body">
          <div class="small muted" style="margin-bottom:6px">${esc(K.doc)} ${esc(d.id)} as it stands now</div>
          <div class="row wrap small" style="gap:18px">
            <span>Invoice <b>${esc(fmtMoney(d.grandTotal))}</b></span>
            ${d.returnCredit > 0 ? `<span>${esc(K.note)} <b>− ${esc(fmtMoney(d.returnCredit))}</b></span>` : ''}
            <span>${esc(K.verb)} <b>${esc(fmtMoney(d.settled))}</b></span>
            <span>Outstanding <b>${d.payable < 0
              ? esc(fmtMoney(-d.payable)) + ' back'
              : esc(fmtMoney(d.payable))}</b></span>
            <span>${esc(K.doc)} status <b>${esc(d.status)}</b></span>
          </div>
        </div></div>
      ` : ''}

      ${e.remarks ? `<div class="small muted">${esc(e.remarks)}</div>` : ''}
      <div class="small muted">Recorded by ${esc(e.createdBy)} on ${esc(e.createdAt)}</div>

      ${canPay && e.status !== 'Cancelled' ? `
        <div class="row" style="border-top:1px solid var(--border);padding-top:12px">
          <span class="spacer"></span>
          <button class="btn btn-danger btn-sm" data-cancel>Cancel this ${esc(K.one.toLowerCase())}</button>
        </div>
      ` : ''}
    </div>
  `);

  host.replaceChildren(node);

  const cancelBtn = node.querySelector('[data-cancel]');
  if (cancelBtn) {
    cancelBtn.onclick = () => askCancel(kind, e, host, reload);
  }
}

/**
 * Asks for a reason in a modal rather than a browser prompt, matching the rest
 * of the app — and because a prompt box cannot explain what cancelling does.
 */
function askCancel(kind, entry, parentHost, reload) {
  const K = KINDS[kind];

  const host = el(`
    <div class="col" style="gap:12px">
      <p class="small muted" style="margin:0">
        ${esc(fmtMoney(entry.amount))} will be taken back off
        ${esc(entry.documentId || 'the ' + K.doc.toLowerCase())}, which makes that amount
        outstanding again. Nothing is deleted: the ${esc(K.one.toLowerCase())} is kept and
        marked cancelled.
      </p>
      <div class="field">
        <label for="pc-reason">Why is it being cancelled?</label>
        <input class="input" id="pc-reason" data-reason placeholder="Cheque bounced, entered twice…" />
      </div>
      <div class="modal-foot" data-foot></div>
    </div>
  `);

  modal({ title: `Cancel ${K.one.toLowerCase()} ${entry.id}`, body: host });

  const foot = host.querySelector('[data-foot]');
  const close = () => host.parentElement?.closeModal?.();

  const back = el('<button class="btn">Keep it</button>');
  back.onclick = close;

  const go = el(`<button class="btn btn-danger">Cancel the ${esc(K.one.toLowerCase())}</button>`);
  go.onclick = () => withBusy(go, async () => {
    const reason = host.querySelector('[data-reason]').value.trim();
    if (!reason) { toast('Give a reason first.', 'warn'); return; }

    try {
      const out = await api.paymentCancel(kind, entry.id, reason);
      toast(
        out.alreadyCancelled
          ? `${entry.id} was already cancelled.`
          : `${entry.id} cancelled. ${fmtMoney(out.amount)} is outstanding again` +
            `${out.document ? ` on ${out.document.id}` : ''}.`,
        out.alreadyCancelled ? 'info' : 'good'
      );
      close();
      parentHost.parentElement?.closeModal?.();
      reload();
    } catch (err) {
      toast(err.message, 'bad', 9000);
    }
  });

  foot.appendChild(back);
  foot.appendChild(go);
  host.querySelector('[data-reason]').focus();
}
