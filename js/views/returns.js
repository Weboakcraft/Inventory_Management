/**
 * returns.js — M4: the returns screen.
 *
 * One screen for both kinds, switched by a toggle, because they read and
 * behave almost identically. The entry flow is the part worth describing:
 *
 *   pick a kind  ->  find the original document  ->  say how much of each
 *   line is coming back  ->  save
 *
 * The quantity box on every line is capped at what is still returnable, and
 * the cap comes from the server, not from anything held here: the backend
 * re-reads it when saving, so a figure that went stale while the form was
 * open is refused rather than quietly accepted.
 *
 * Rate and GST are shown but never editable. A return priced differently
 * from the original is not a return, and letting it be typed would only
 * invite the question later.
 */

import { api, newIdempotencyKey } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtNum, fmtDate
} from '../ui.js';

const numOf = (v) => (Number(v) || 0);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const can = (state, perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

const KINDS = {
  PURCHASE: {
    kind: 'PURCHASE',
    label: 'Purchase returns',
    party: 'Vendor',
    original: 'Purchase',
    note: 'Debit note',
    blurb: 'Goods going back to a vendor. Stock leaves the ledger, so a return can be refused when the goods have already been sold.'
  },
  SALES: {
    kind: 'SALES',
    label: 'Sales returns',
    party: 'Customer',
    original: 'Sale',
    note: 'Credit note',
    blurb: 'Goods coming back from a customer. Stock returns to the ledger, and anything marked damaged is written off rather than counted as sellable.'
  }
};

/* ================= the screen ================= */

export async function renderReturns(state) {
  const canReturn = can(state, 'RETURN');

  const page = el('<div class="col" style="gap:16px"></div>');

  const switcher = el(`
    <div class="card"><div class="card-body">
      <div class="row wrap" style="gap:12px;align-items:center">
        <div class="row" style="gap:6px">
          <button class="btn btn-sm" data-kind="PURCHASE">Purchase returns</button>
          <button class="btn btn-sm" data-kind="SALES">Sales returns</button>
        </div>
        <span class="small muted" style="flex:1;min-width:240px" data-blurb></span>
      </div>
    </div></div>
  `);

  const host = el('<div></div>');
  page.appendChild(switcher);
  page.appendChild(host);

  let kind = 'PURCHASE';

  function paintSwitcher() {
    switcher.querySelectorAll('[data-kind]').forEach((b) => {
      const on = b.dataset.kind === kind;
      b.className = on ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-ghost';
    });
    switcher.querySelector('[data-blurb]').textContent = KINDS[kind].blurb;
  }

  function showList() {
    paintSwitcher();
    host.replaceChildren(buildList({ spec: KINDS[kind], canReturn, showEntry }));
  }

  function showEntry() {
    paintSwitcher();
    host.replaceChildren(buildEntry({ spec: KINDS[kind], onLeave: showList }));
  }

  switcher.querySelectorAll('[data-kind]').forEach((b) => {
    b.onclick = () => { kind = b.dataset.kind; showList(); };
  });

  showList();
  return page;
}

/* ---------------- the list ---------------- */

function buildList({ spec, canReturn, showEntry }) {
  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card"><div class="card-body">
        <div class="row wrap" style="gap:12px;align-items:flex-end">
          <div class="field" style="flex:1;min-width:200px">
            <label for="rl-search">Search</label>
            <input class="input" id="rl-search" type="search" data-search
                   placeholder="${esc(spec.party)}, return id, ${esc(spec.original.toLowerCase())} id, note no…" />
          </div>
          <div class="field" style="min-width:140px">
            <label for="rl-from">From</label>
            <input class="input" id="rl-from" type="date" data-from />
          </div>
          <div class="field" style="min-width:140px">
            <label for="rl-to">To</label>
            <input class="input" id="rl-to" type="date" data-to />
          </div>
          <div class="field" style="min-width:160px">
            <label for="rl-status">Show</label>
            <select class="select" id="rl-status" data-status>
              <option value="active">Active only</option>
              <option value="all">Including cancelled</option>
              <option value="cancelled">Cancelled only</option>
            </select>
          </div>
          <span class="spacer"></span>
          ${canReturn
            ? `<button class="btn btn-primary" data-new>+ New ${esc(spec.original.toLowerCase())} return</button>`
            : '<span class="small muted">Your role can view returns but not record them.</span>'}
        </div>
      </div></div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>${esc(spec.label)}</h3>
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

  const view = { kind: spec.kind, page: 1, search: '', from: '', to: '', status: 'active' };

  const kpi = (label, value, note) => el(`
    <div class="card"><div class="card-body">
      <div class="small muted">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      ${note ? `<div class="small muted">${esc(note)}</div>` : ''}
    </div></div>
  `);

  function paint(result) {
    const { rows, total, page: p, totalPages, totals } = result;
    countBox.textContent = total ? `${fmtNum(total)} return(s)` : '';

    kpiBox.replaceChildren(
      kpi('Returns', fmtNum(totals.returns)),
      kpi('Taxable', fmtMoney(totals.taxable)),
      kpi(`${spec.note}s`, fmtMoney(totals.grandTotal), 'including GST')
    );

    if (!rows.length) {
      const body = el('<div class="card-body"></div>');
      body.appendChild(emptyState({
        icon: '↩',
        title: view.search ? 'Nothing matches those filters' : `No ${spec.label.toLowerCase()} yet`,
        message: view.search
          ? 'Try a shorter search, or widen the dates.'
          : `A return is always recorded against an existing ${spec.original.toLowerCase()}.`,
        action: canReturn && !view.search
          ? (() => {
              const b = el('<button class="btn btn-primary" style="margin-top:12px">+ New return</button>');
              b.onclick = showEntry;
              return b;
            })()
          : undefined
      }));
      listBox.replaceChildren(body);
      pager.style.display = 'none';
      return;
    }

    const table = el(`
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>ID</th><th>Date</th><th>${esc(spec.party)}</th>
            <th>Against</th><th>${esc(spec.note)}</th>
            <th class="num">Taxable</th><th class="num">GST</th><th class="num">Total</th>
            <th>Reason</th><th class="num">Actions</th>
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
          <td>${esc(fmtDate(r.returnDate))}</td>
          <td>${esc(r.partyName)}${cancelled ? ' <span class="pill pill-danger">cancelled</span>' : ''}</td>
          <td class="mono small">${esc(r.originalId)}</td>
          <td class="small">${esc(r.noteNumber || '—')}</td>
          <td class="num">${esc(fmtMoney(r.taxable))}</td>
          <td class="num">${esc(fmtMoney(gst))}${r.igst ? ' <span class="small muted">IGST</span>' : ''}</td>
          <td class="num"><b>${esc(fmtMoney(r.grandTotal))}</b></td>
          <td class="small truncate" style="max-width:180px" title="${esc(r.reason)}">${esc(r.reason)}</td>
          <td class="num row-actions"></td>
        </tr>
      `);

      const openBtn = el('<button class="btn btn-sm btn-ghost">Open</button>');
      openBtn.onclick = () => openDetail(spec, r.id, { canReturn, onChanged: load });
      tr.querySelector('.row-actions').appendChild(openBtn);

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
      paint(await api.returnsList({ ...view }));
    } catch (err) {
      listBox.replaceChildren(el(`
        <div class="card-body"><p class="muted">Could not load returns: ${esc(err.message)}</p></div>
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
  wrap.querySelector('[data-status]').onchange = (e) => { view.status = e.target.value; view.page = 1; load(); };
  wrap.querySelector('[data-prev]').onclick = () => { if (view.page > 1) { view.page--; load(); } };
  wrap.querySelector('[data-next]').onclick = () => { view.page++; load(); };

  const newBtn = wrap.querySelector('[data-new]');
  if (newBtn) newBtn.onclick = showEntry;

  load();
  return wrap;
}

/* ---------------- one return ---------------- */

async function openDetail(spec, id, { canReturn, onChanged }) {
  const host = el('<div></div>');
  host.appendChild(skeletonRows(4));
  modal({ title: `${spec.note} ${id}`, body: host, wide: true });

  let data;
  try {
    data = await api.returnGet(spec.kind, id);
  } catch (err) {
    host.replaceChildren(el(`<p class="muted">Could not load it: ${esc(err.message)}</p>`));
    return;
  }

  const { header: h, lines } = data;
  const cancelled = String(h.status).toLowerCase() === 'cancelled';
  const gst = h.cgst + h.sgst + h.igst;
  const damaged = lines.filter((l) => l.condition === 'Damaged');

  const body = el(`
    <div class="col" style="gap:16px">
      <div class="row wrap" style="gap:24px">
        <div><div class="small muted">${esc(spec.party)}</div><div><b>${esc(h.partyName)}</b></div></div>
        <div><div class="small muted">Return date</div><div>${esc(fmtDate(h.returnDate))}</div></div>
        <div><div class="small muted">Against</div><div class="mono small">${esc(h.originalId)}</div></div>
        <div><div class="small muted">${esc(spec.note)}</div><div>${esc(h.noteNumber || '—')}</div></div>
        <div><div class="small muted">Tax</div><div>${h.igst ? 'IGST (inter-state)' : 'CGST + SGST'}</div></div>
        <div><div class="small muted">Status</div>
             <div>${cancelled
               ? '<span class="pill pill-danger">Cancelled</span>'
               : '<span class="pill pill-success">Active</span>'}</div></div>
      </div>

      <div><div class="small muted">Reason</div><div>${esc(h.reason)}</div></div>

      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>#</th><th>Code</th><th>Item</th>
            <th class="num">Qty</th><th class="num">Rate</th>
            <th class="num">Taxable</th><th class="num">GST</th><th class="num">Total</th>
            ${spec.kind === 'SALES' ? '<th>Condition</th>' : ''}
          </tr></thead>
          <tbody>${lines.map((l) => `
            <tr>
              <td class="small muted">${l.lineNo}</td>
              <td class="mono">${esc(l.itemCode)}</td>
              <td>${esc(l.itemName)}</td>
              <td class="num">${esc(fmtNum(l.quantity))} <span class="small muted">${esc(l.uom)}</span></td>
              <td class="num">${esc(fmtMoney(l.rate))}</td>
              <td class="num">${esc(fmtMoney(l.taxable))}</td>
              <td class="num">${esc(fmtNum(l.gstRate))}%</td>
              <td class="num">${esc(fmtMoney(l.lineTotal))}</td>
              ${spec.kind === 'SALES'
                ? `<td>${l.condition === 'Damaged'
                    ? '<span class="pill pill-warning">Damaged</span>'
                    : '<span class="small muted">Good</span>'}</td>`
                : ''}
            </tr>`).join('')}
          </tbody>
        </table>
      </div>

      ${damaged.length ? `
        <p class="small muted">
          ${damaged.length} line(s) came back damaged. The ${spec.note.toLowerCase()} credits them,
          and a matching write-off keeps them out of sellable stock — both are on the ledger.
        </p>` : ''}

      <div class="row wrap" style="gap:24px;justify-content:flex-end">
        <div><div class="small muted">Sub total</div><div>${esc(fmtMoney(h.subTotal))}</div></div>
        ${h.discount ? `<div><div class="small muted">Discount carried</div><div>${esc(fmtMoney(h.discount))}</div></div>` : ''}
        <div><div class="small muted">Taxable</div><div>${esc(fmtMoney(h.taxable))}</div></div>
        <div><div class="small muted">GST</div><div>${esc(fmtMoney(gst))}</div></div>
        <div><div class="small muted">${esc(spec.note)} total</div>
             <div style="font-size:20px;font-weight:700">${esc(fmtMoney(h.grandTotal))}</div></div>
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

  if (canReturn && !cancelled) {
    const cancelBtn = el('<button class="btn btn-danger">Cancel this return</button>');
    cancelBtn.onclick = () => askCancel(spec, h, { onDone: () => { close(); onChanged(); } });
    foot.appendChild(cancelBtn);
  }

  host.replaceChildren(body);
}

function askCancel(spec, header, { onDone }) {
  const host = el(`
    <div class="col" style="gap:12px">
      <p>Cancelling <b>${esc(header.id)}</b> undoes its stock movement and makes the
         quantity returnable again. Nothing is deleted: the return and its reversal
         both stay on the ledger.</p>
      ${spec.kind === 'SALES'
        ? '<p class="small muted">This takes the returned goods back out of stock. If they have since been sold again, it will be refused rather than letting stock go negative.</p>'
        : '<p class="small muted">This puts the goods back into stock.</p>'}
      <div class="field">
        <label for="rc-reason">Why is it being cancelled?</label>
        <input class="input" id="rc-reason" data-reason placeholder="Entered twice, wrong document…" />
      </div>
      <div class="modal-foot" data-foot></div>
    </div>
  `);

  modal({ title: 'Cancel this return', body: host });

  const foot = host.querySelector('[data-foot]');
  const close = () => host.parentElement?.closeModal?.();

  const back = el('<button class="btn">Keep it</button>');
  back.onclick = close;

  const go = el('<button class="btn btn-danger">Cancel the return</button>');
  go.onclick = () => withBusy(go, async () => {
    const reason = host.querySelector('[data-reason]').value.trim();
    if (!reason) { toast('Give a reason first.', 'warn'); return; }
    try {
      const res = await api.returnCancel(spec.kind, header.id, reason);
      toast(res.alreadyCancelled
        ? 'It was already cancelled.'
        : `Cancelled. ${res.movementsReversed} stock movement(s) reversed.`, 'good');
      close();
      onDone();
    } catch (err) {
      toast(err.message, 'bad', 12000);
    }
  });

  foot.appendChild(back);
  foot.appendChild(go);
}

/* ---------------- entry ---------------- */

function buildEntry({ spec, onLeave }) {
  let chosen = null;        // the original document, as the server describes it
  let saved = false;
  const draft = { returnDate: '', noteNumber: '', reason: '', remarks: '', lines: {} };

  const wrap = el(`
    <div class="col" style="gap:16px">
      <div class="card"><div class="card-body">
        <div class="row wrap" style="gap:12px;align-items:center">
          <div style="flex:1;min-width:240px">
            <b>New ${esc(spec.original.toLowerCase())} return</b>
            <div class="small muted">
              Find the ${esc(spec.original.toLowerCase())} the goods came from, then say how much
              of each line is coming back. Rate and GST come from that document and cannot be changed here.
            </div>
          </div>
          <button class="btn btn-ghost" data-back>← Back to list</button>
        </div>
      </div></div>

      <div data-step></div>
    </div>
  `);

  const stepBox = wrap.querySelector('[data-step]');

  /* ---- step one: find the original ---- */

  function showPicker() {
    const box = el(`
      <div class="card">
        <div class="card-head"><h3>Which ${esc(spec.original.toLowerCase())}?</h3></div>
        <div class="card-body col" style="gap:12px">
          <div class="field">
            <label for="rp-search">Search by ${esc(spec.party.toLowerCase())}, invoice number or id</label>
            <input class="input" id="rp-search" type="search" data-search autofocus
                   placeholder="Start typing…" />
          </div>
          <div data-results></div>
        </div>
      </div>
    `);

    const results = box.querySelector('[data-results]');

    async function search(text) {
      results.replaceChildren(skeletonRows(3));
      try {
        const data = await api.returnOriginals(spec.kind, text);
        if (!data.documents.length) {
          results.replaceChildren(el(`
            <p class="muted small">No ${esc(spec.original.toLowerCase())} matches that.
            A return can only be recorded against one that exists and is not cancelled.</p>
          `));
          return;
        }

        const table = el(`
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr>
                <th>ID</th><th>Date</th><th>${esc(spec.party)}</th><th>Invoice</th>
                <th class="num">Total</th><th class="num">Returnable</th><th class="num"></th>
              </tr></thead>
              <tbody></tbody>
            </table>
          </div>
        `);
        const tbody = table.querySelector('tbody');

        data.documents.forEach((d) => {
          const tr = el(`
            <tr${d.fullyReturned ? ' style="opacity:.5"' : ''}>
              <td class="mono small">${esc(d.id)}</td>
              <td>${esc(fmtDate(d.date))}</td>
              <td>${esc(d.partyName)}</td>
              <td class="small">${esc(d.invoiceNumber || '—')}</td>
              <td class="num">${esc(fmtMoney(d.grandTotal))}</td>
              <td class="num">${d.fullyReturned
                ? '<span class="small muted">fully returned</span>'
                : `${esc(fmtNum(d.returnableUnits))} <span class="small muted">unit(s)</span>`}</td>
              <td class="num"></td>
            </tr>
          `);
          if (!d.fullyReturned) {
            const pick = el('<button class="btn btn-sm btn-primary">Choose</button>');
            pick.onclick = () => withBusy(pick, () => choose(d.id));
            tr.lastElementChild.appendChild(pick);
          }
          tbody.appendChild(tr);
        });

        results.replaceChildren(table);
      } catch (err) {
        results.replaceChildren(el(`<p class="muted small">${esc(err.message)}</p>`));
      }
    }

    let timer = null;
    box.querySelector('[data-search]').oninput = (e) => {
      clearTimeout(timer);
      const value = e.target.value;
      timer = setTimeout(() => search(value), 300);
    };

    stepBox.replaceChildren(box);
    search('');
  }

  async function choose(originalId) {
    try {
      chosen = await api.returnOriginal(spec.kind, originalId);
    } catch (err) {
      toast(err.message, 'bad', 9000);
      return;
    }
    draft.returnDate = chosen.today;
    draft.lines = {};
    chosen.lines.forEach((l) => {
      draft.lines[l.originalLineId] = { quantity: '', condition: 'Good', reason: '' };
    });
    showForm();
  }

  /* ---- step two: how much is coming back ---- */

  function lineMath(line, entry) {
    const q = numOf(entry.quantity);
    const taxable = round2(q * line.taxablePerUnit);
    const tax = round2(taxable * line.gstRate / 100);
    return { q, taxable, tax, total: round2(taxable + tax) };
  }

  function totals() {
    let gross = 0, taxable = 0, tax = 0, lines = 0, units = 0;
    chosen.lines.forEach((l) => {
      const entry = draft.lines[l.originalLineId];
      const m = lineMath(l, entry);
      if (m.q <= 0) return;
      lines += 1;
      units += m.q;
      gross   = round2(gross + m.q * l.rate);
      taxable = round2(taxable + m.taxable);
      tax     = round2(tax + m.tax);
    });
    return { gross, taxable, tax, lines, units, grand: round2(taxable + tax) };
  }

  function showForm() {
    const h = chosen.header;

    const box = el(`
      <div class="col" style="gap:16px">
        <div class="card">
          <div class="card-head">
            <h3>Against ${esc(h.id)}</h3>
            <span class="small muted">${h.interState ? 'IGST (inter-state)' : 'CGST + SGST'}</span>
            <button class="btn btn-sm btn-ghost" data-change>Choose a different one</button>
          </div>
          <div class="card-body col" style="gap:14px">
            <div class="row wrap" style="gap:24px">
              <div><div class="small muted">${esc(spec.party)}</div><div><b>${esc(h.partyName)}</b></div></div>
              <div><div class="small muted">Dated</div><div>${esc(fmtDate(h.date))}</div></div>
              <div><div class="small muted">Invoice</div><div>${esc(h.invoiceNumber || '—')}</div></div>
              <div><div class="small muted">Its total</div><div>${esc(fmtMoney(h.grandTotal))}</div></div>
            </div>

            <div class="row wrap" style="gap:12px;align-items:flex-end">
              <div class="field" style="min-width:150px">
                <label>Return date</label>
                <input class="input" type="date" data-date
                       min="${esc(h.date)}" max="${esc(chosen.today)}"
                       value="${esc(draft.returnDate)}" />
              </div>
              <div class="field" style="min-width:160px">
                <label>${esc(spec.note)} number</label>
                <input class="input" data-note value="${esc(draft.noteNumber)}" placeholder="optional" />
              </div>
              <div class="field" style="flex:1;min-width:220px">
                <label>Why are these coming back?</label>
                <input class="input" data-reason value="${esc(draft.reason)}"
                       placeholder="Damaged in transit, wrong finish…" />
              </div>
            </div>

            <div class="table-wrap">
              <table class="tbl">
                <thead><tr>
                  <th>Code</th><th>Item</th>
                  <th class="num">On the ${esc(spec.original.toLowerCase())}</th>
                  <th class="num">Already back</th>
                  <th class="num">Can return</th>
                  <th class="num" style="min-width:90px">Returning</th>
                  ${spec.kind === 'SALES' ? '<th style="min-width:110px">Condition</th>' : ''}
                  <th class="num">Rate</th><th class="num">GST</th><th class="num">Value</th>
                </tr></thead>
                <tbody data-lines></tbody>
              </table>
            </div>

            <div class="field">
              <label>Remarks</label>
              <input class="input" data-remarks value="${esc(draft.remarks)}" placeholder="optional" />
            </div>
          </div>
        </div>

        <div class="card" data-summary></div>
      </div>
    `);

    const tbody = box.querySelector('[data-lines]');
    const summary = box.querySelector('[data-summary]');

    const drawSummary = () => {
      const t = totals();
      const body = el(`
        <div class="card-body">
          <div class="row wrap" style="gap:16px;align-items:flex-end">
            <div>
              <div class="small muted">${t.lines} line(s) · ${fmtNum(t.units)} unit(s)</div>
              <div style="font-size:22px;font-weight:700">${esc(fmtMoney(t.grand))}</div>
              <div class="small muted">
                taxable ${esc(fmtMoney(t.taxable))} · GST ${esc(fmtMoney(t.tax))}
                · ${esc(spec.note.toLowerCase())} value
              </div>
            </div>
            <span class="spacer"></span>
            <button class="btn btn-ghost" data-discard>Discard</button>
            <button class="btn btn-primary btn-lg" data-save>Save return</button>
          </div>
          <p class="small muted" style="margin:12px 0 0">
            ${spec.kind === 'PURCHASE'
              ? 'Stock leaves the ledger when this saves. If the goods have already been sold, it will be refused.'
              : 'Stock returns to the ledger when this saves. Damaged lines are credited and written off in the same step.'}
            Nothing is saved until the server confirms it.
          </p>
        </div>
      `);
      body.querySelector('[data-discard]').onclick = () => leave();
      const saveBtn = body.querySelector('[data-save]');
      saveBtn.onclick = () => withBusy(saveBtn, submit);
      summary.replaceChildren(body);
    };

    const drawLines = () => {
      tbody.replaceChildren(...chosen.lines.map((l) => {
        const entry = draft.lines[l.originalLineId];
        const m = lineMath(l, entry);
        const none = l.returnable <= 0;

        const tr = el(`
          <tr${none ? ' style="opacity:.5"' : ''}>
            <td class="mono">${esc(l.itemCode)}</td>
            <td>${esc(l.itemName)} <span class="small muted">${esc(l.uom)}</span></td>
            <td class="num">${esc(fmtNum(l.originalQuantity))}</td>
            <td class="num">${l.returnedQuantity ? esc(fmtNum(l.returnedQuantity)) : '—'}</td>
            <td class="num"><b>${esc(fmtNum(l.returnable))}</b></td>
            <td class="num">
              ${none
                ? '<span class="small muted">none left</span>'
                : `<input class="input num" type="number" step="0.001" min="0" max="${l.returnable}"
                          data-qty value="${esc(entry.quantity)}" style="min-width:80px" />`}
            </td>
            ${spec.kind === 'SALES' ? `
              <td>${none ? '' : `
                <select class="select" data-condition style="min-width:105px">
                  ${(chosen.conditions || ['Good', 'Damaged']).map((c) => `
                    <option value="${esc(c)}" ${c === entry.condition ? 'selected' : ''}>${esc(c)}</option>
                  `).join('')}
                </select>`}</td>` : ''}
            <td class="num">${esc(fmtMoney(l.rate))}</td>
            <td class="num">${esc(fmtNum(l.gstRate))}%</td>
            <td class="num"><b data-total>${esc(fmtMoney(m.total))}</b></td>
          </tr>
        `);

        const qtyInput = tr.querySelector('[data-qty]');
        if (qtyInput) {
          qtyInput.oninput = (e) => {
            entry.quantity = e.target.value;
            // The server re-reads the cap and refuses anything over it; saying so
            // here just saves the round trip.
            if (numOf(entry.quantity) > l.returnable) {
              e.target.setAttribute('aria-invalid', 'true');
              e.target.title = `Only ${l.returnable} can still be returned.`;
            } else {
              e.target.removeAttribute('aria-invalid');
              e.target.title = '';
            }
            tr.querySelector('[data-total]').textContent = fmtMoney(lineMath(l, entry).total);
            drawSummary();
          };
        }

        const cond = tr.querySelector('[data-condition]');
        if (cond) cond.onchange = (e) => { entry.condition = e.target.value; };

        return tr;
      }));
    };

    box.querySelector('[data-date]').onchange    = (e) => { draft.returnDate = e.target.value; };
    box.querySelector('[data-note]').oninput     = (e) => { draft.noteNumber = e.target.value; };
    box.querySelector('[data-reason]').oninput   = (e) => { draft.reason = e.target.value; };
    box.querySelector('[data-remarks]').oninput  = (e) => { draft.remarks = e.target.value; };
    box.querySelector('[data-change]').onclick   = async () => {
      if (totals().lines > 0) {
        const go = await confirmDialog({
          title: 'Start again?',
          message: 'The quantities typed for this document will be cleared.',
          confirmLabel: 'Start again',
          danger: true
        });
        if (!go) return;
      }
      chosen = null;
      showPicker();
    };

    stepBox.replaceChildren(box);
    drawLines();
    drawSummary();
  }

  /* ---- leaving ---- */

  const isDirty = () => !!chosen && (draft.reason || draft.noteNumber || totals().lines > 0);

  async function leave() {
    if (!saved && isDirty()) {
      const go = await confirmDialog({
        title: 'Discard this return?',
        message: 'What has been typed will be lost. Nothing has been saved yet.',
        confirmLabel: 'Discard',
        danger: true
      });
      if (!go) return;
    }
    onLeave();
  }

  wrap.querySelector('[data-back]').onclick = () => leave();

  /* ---- validate and save ---- */

  function validate() {
    const problems = [];
    const t = totals();

    if (!t.lines) problems.push('Put a quantity against at least one line.');
    if (!draft.reason.trim()) problems.push('Say why the goods are coming back.');
    if (!draft.returnDate) problems.push('Pick a return date.');
    if (draft.returnDate && draft.returnDate < chosen.header.date) {
      problems.push(`The return date is before ${chosen.header.id} was dated (${fmtDate(chosen.header.date)}).`);
    }

    chosen.lines.forEach((l) => {
      const q = numOf(draft.lines[l.originalLineId].quantity);
      if (q > l.returnable) {
        problems.push(`${l.itemCode}: only ${fmtNum(l.returnable)} of ${fmtNum(l.originalQuantity)} can still be returned.`);
      }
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
      idempotencyKey: newIdempotencyKey(spec.kind === 'PURCHASE' ? 'PRT' : 'SRT'),
      kind: spec.kind,
      originalId: chosen.header.id,
      returnDate: draft.returnDate,
      noteNumber: draft.noteNumber,
      reason: draft.reason,
      remarks: draft.remarks,
      lines: chosen.lines
        .filter((l) => numOf(draft.lines[l.originalLineId].quantity) > 0)
        .map((l) => {
          const entry = draft.lines[l.originalLineId];
          const line = {
            originalLineId: l.originalLineId,
            quantity: entry.quantity,
            reason: entry.reason
          };
          if (spec.kind === 'SALES') line.condition = entry.condition;
          return line;
        })
    };

    let result;
    try {
      result = await api.returnSave(payload);
    } catch (err) {
      toast(err.message, 'bad', 12000);
      return;
    }

    saved = true;
    toast(`${result.noteLabel} ${result.returnId} saved`, 'good', 6000);

    modal({
      title: 'Saved',
      body: el(`
        <div class="col" style="gap:12px">
          <p>${esc(result.noteLabel)} <b>${esc(result.returnId)}</b> is on the sheet, against
             ${esc(result.originalId)} for ${esc(result.partyName)}.</p>
          <div class="row wrap" style="gap:24px">
            <div><div class="small muted">Lines</div><div>${esc(fmtNum(result.lines))}</div></div>
            <div><div class="small muted">Taxable</div><div>${esc(fmtMoney(result.taxable))}</div></div>
            <div><div class="small muted">Total</div>
                 <div><b>${esc(fmtMoney(result.grandTotal))}</b></div></div>
            <div><div class="small muted">Tax</div>
                 <div>${result.interState ? 'IGST' : 'CGST + SGST'}</div></div>
          </div>
          <p class="small muted">
            ${spec.kind === 'PURCHASE'
              ? 'The stock has left the ledger.'
              : result.damagedWrittenOff
                ? `The stock is back on the ledger. ${result.damagedWrittenOff} damaged line(s) were written off in the same step, so they are credited but not sellable.`
                : 'The stock is back on the ledger.'}
          </p>
        </div>
      `)
    });

    onLeave();
  }

  showPicker();
  return wrap;
}
