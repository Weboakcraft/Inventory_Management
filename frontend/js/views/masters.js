/**
 * masters.js — M1: the Items, Vendors and Customers screens.
 *
 * All three are the same screen with different fields, so they share one
 * implementation driven by the SPECS below. Adding a field means adding a line
 * there — and the matching column in backend/Schema.gs, which is what actually
 * decides whether it can be stored.
 *
 * Two habits this file keeps:
 *
 *   - Nothing is reported as saved until the backend says so. The toast fires
 *     on the reply, never on the click.
 *   - A form with typing in it is not thrown away by a stray click outside.
 *     The user is asked first.
 */

import { api } from '../api.js';
import {
  el, esc, toast, withBusy, modal, confirmDialog,
  emptyState, skeletonRows, fmtMoney, fmtNum, fmtDateTime
} from '../ui.js';

/* ---------------- what each master looks like ---------------- */

const SPECS = {
  items: {
    entity: 'items',
    one: 'Item',
    many: 'Items',
    newLabel: 'New item',
    perms: ['MASTER', 'MASTER_ITEM'],
    columns: [
      { label: 'Code',     field: 'Item Code', mono: true },
      { label: 'Name',     field: 'Item Name', grow: true },
      { label: 'Type',     field: 'Item Type',
        fmt: (v) => (v ? v : 'not set') },
      { label: 'Category', field: 'Category' },
      { label: 'UOM',      field: 'UOM' },
      { label: 'GST %',    field: 'GST Rate',      num: true,
        fmt: (v) => (v === '' || v === null || v === undefined ? '—' : `${fmtNum(v)}%`) },
      { label: 'Purchase', field: 'Purchase Rate', num: true, fmt: fmtMoney },
      { label: 'Sales',    field: 'Sales Rate',    num: true, fmt: fmtMoney },
      { label: 'Stock',    field: 'currentStock',  num: true, fmt: fmtNum },
      { label: 'Status',   field: 'Status', status: true }
    ],
    form: [
      {
        group: 'Identity',
        fields: [
          { name: 'Item Code', required: true, help: 'Your own code. Used on every document.' },
          { name: 'Item Name', required: true, span: 2 },
          { name: 'SKU' },
          { name: 'Barcode' }
        ]
      },
      {
        group: 'Classification',
        fields: [
          /* The item type decides which department owns this item, and
             therefore who can see its stock at all. It is not a label: moving
             an item between types moves it between departments, so the server
             refuses a type the person does not hold. */
          { name: 'Item Type', type: 'select', options: 'itemTypes', required: true, autoSingle: true,
            help: 'Which department owns this item: the Store holds Raw Material, Production '
                + 'holds Finished Goods, and Import holds ready-made goods bought in to sell. '
                + 'It decides who can see this item and its stock.' },
          { name: 'Category',     list: 'categories' },
          { name: 'Sub Category', list: 'subCategories' },
          { name: 'Brand',        list: 'brands' },
          { name: 'UOM', type: 'select', options: 'uoms', required: true,
            help: 'Unit of measure. Cannot be changed casually later — every document uses it.' },
          { name: 'Description', type: 'textarea', span: 2 }
        ]
      },
      {
        group: 'Tax',
        fields: [
          { name: 'HSN Code', help: '4, 6 or 8 digits.' },
          { name: 'GST Rate', type: 'select', options: 'gstRates', suffix: '%' }
        ]
      },
      {
        group: 'Rates',
        fields: [
          { name: 'Purchase Rate', type: 'number', step: '0.01' },
          { name: 'Sales Rate',    type: 'number', step: '0.01' }
        ]
      },
      {
        group: 'Stock levels',
        fields: [
          { name: 'Min Stock',     type: 'number', step: '0.001' },
          { name: 'Max Stock',     type: 'number', step: '0.001' },
          { name: 'Reorder Level', type: 'number', step: '0.001' },
          { name: 'Avg Daily Consumption', type: 'number', step: '0.001' },
          { name: 'Lead Time Days', type: 'number', step: '1' },
          { name: 'Safety Factor',  type: 'number', step: '0.1' }
        ]
      },
      {
        group: 'Opening stock',
        createOnly: true,
        note: 'Set once, when the item is created. It is posted to the stock ledger as an opening movement. '
            + 'Afterwards, stock changes only through a transaction or an adjustment, so these fields are '
            + 'locked on an edit.',
        fields: [
          { name: 'Opening Stock', type: 'number', step: '0.001' },
          { name: 'Opening Rate',  type: 'number', step: '0.01' },
          { name: 'Opening Date',  type: 'date' }
        ]
      },
      {
        group: 'Other',
        fields: [
          { name: 'Image URL', span: 2 },
          { name: 'Status', type: 'select', options: 'statuses' }
        ]
      }
    ]
  },

  vendors: {
    entity: 'vendors',
    one: 'Vendor',
    many: 'Vendors',
    newLabel: 'New vendor',
    perms: ['MASTER', 'MASTER_VENDOR'],
    columns: [
      { label: 'Name',    field: 'Vendor Name', grow: true },
      { label: 'Contact', field: 'Contact Person' },
      { label: 'Mobile',  field: 'Mobile', mono: true },
      { label: 'City',    field: 'City' },
      { label: 'State',   field: 'State' },
      { label: 'GSTIN',   field: 'GSTIN', mono: true },
      { label: 'Opening', field: 'Opening Balance', num: true, fmt: fmtMoney },
      { label: 'Status',  field: 'Status', status: true }
    ],
    form: [
      {
        group: 'Vendor',
        fields: [
          { name: 'Vendor Name', required: true, span: 2 },
          { name: 'Contact Person' },
          { name: 'Mobile', type: 'tel', help: '10 digits.' },
          { name: 'Email', type: 'email' }
        ]
      },
      {
        group: 'Address',
        fields: [
          { name: 'Address', type: 'textarea', span: 2 },
          { name: 'City', list: 'cities' },
          { name: 'State', type: 'select', options: 'states',
            help: 'Picking the state fills the GST state code.' },
          { name: 'Pincode', help: '6 digits.' }
        ]
      },
      {
        group: 'Tax and terms',
        fields: [
          { name: 'GSTIN', span: 2, help: '15 characters. Its first two digits must match the state.' },
          { name: 'State Code', readOnly: true, help: 'Taken from the state or the GSTIN.' },
          { name: 'Opening Balance', type: 'number', step: '0.01',
            help: 'What you already owe this vendor. Positive means payable.' },
          { name: 'Payment Terms', type: 'select', options: 'paymentTerms' },
          { name: 'Status', type: 'select', options: 'statuses' }
        ]
      }
    ]
  },

  customers: {
    entity: 'customers',
    one: 'Customer',
    many: 'Customers',
    newLabel: 'New customer',
    perms: ['MASTER', 'MASTER_CUSTOMER'],
    columns: [
      { label: 'Name',    field: 'Customer Name', grow: true },
      { label: 'Contact', field: 'Contact Person' },
      { label: 'Mobile',  field: 'Mobile', mono: true },
      { label: 'City',    field: 'City' },
      { label: 'State',   field: 'State' },
      { label: 'GSTIN',   field: 'GSTIN', mono: true },
      { label: 'Credit',  field: 'Credit Limit', num: true, fmt: fmtMoney },
      { label: 'Status',  field: 'Status', status: true }
    ],
    form: [
      {
        group: 'Customer',
        fields: [
          { name: 'Customer Name', required: true, span: 2 },
          { name: 'Contact Person' },
          { name: 'Mobile', type: 'tel', help: '10 digits.' },
          { name: 'Email', type: 'email' }
        ]
      },
      {
        group: 'Address',
        fields: [
          { name: 'Billing Address',  type: 'textarea', span: 2 },
          { name: 'Shipping Address', type: 'textarea', span: 2,
            help: 'Leave blank when it is the same as billing.' },
          { name: 'City', list: 'cities' },
          { name: 'State', type: 'select', options: 'states',
            help: 'Picking the state fills the GST state code.' },
          { name: 'Pincode', help: '6 digits.' }
        ]
      },
      {
        group: 'Tax and terms',
        fields: [
          { name: 'GSTIN', span: 2, help: '15 characters. Its first two digits must match the state.' },
          { name: 'State Code', readOnly: true, help: 'Taken from the state or the GSTIN.' },
          { name: 'Opening Balance', type: 'number', step: '0.01',
            help: 'What this customer already owes you.' },
          { name: 'Credit Limit', type: 'number', step: '0.01' },
          { name: 'Payment Terms', type: 'select', options: 'paymentTerms' },
          { name: 'Status', type: 'select', options: 'statuses' }
        ]
      }
    ]
  }
};

/* ---------------- the screen ---------------- */

/** Builds the render function for one master. app.js puts these in ROUTES. */
function makeMasterView(key) {
  return async function render(state) {
    const spec = SPECS[key];
    const canEdit = hasAny(state, spec.perms);

    // Options are needed by the form, not the table, so a slow options call
    // must not hold up the list. They are fetched together but only the list
    // is awaited for the first paint.
    const [options, first] = await Promise.all([
      api.mastersOptions(),
      api.mastersList(spec.entity, { page: 1 })
    ]);

    const page = el(`
      <div class="col" style="gap:16px">
        <div class="card">
          <div class="card-body">
            <div class="row wrap" style="gap:12px;align-items:flex-end">
              <div class="field" style="flex:1;min-width:220px">
                <label for="m-search-${key}">Search ${esc(spec.many.toLowerCase())}</label>
                <input class="input" id="m-search-${key}" type="search"
                       placeholder="Name, code, mobile, GSTIN…" data-search />
              </div>
              ${spec.entity === 'items' && (options.itemTypes || []).length > 1
                ? `<div class="field" style="min-width:170px">
                     <label for="m-type-${key}">Item type</label>
                     <select class="select" id="m-type-${key}" data-itemtype>
                       <option value="all">Both departments</option>
                       ${options.itemTypes.map((t) =>
                         `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
                     </select>
                   </div>`
                : ''}
              <div class="field" style="min-width:150px">
                <label for="m-status-${key}">Show</label>
                <select class="select" id="m-status-${key}" data-status>
                  <option value="active">Active only</option>
                  <option value="all">All</option>
                  <option value="inactive">Inactive only</option>
                </select>
              </div>
              <span class="spacer"></span>
              ${canEdit
                ? `<button class="btn btn-primary" data-new>+ ${esc(spec.newLabel)}</button>`
                : '<span class="small muted">Your role can view but not change these.</span>'}
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3>${esc(spec.many)}</h3>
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
    const countBox  = page.querySelector('[data-count]');
    const pager     = page.querySelector('[data-pager]');
    const pageInfo  = page.querySelector('[data-pageinfo]');
    const searchBox = page.querySelector('[data-search]');
    const statusBox = page.querySelector('[data-status]');

    const view = { page: 1, search: '', status: 'active', itemType: 'all', last: first };

    const typeBox = page.querySelector('[data-itemtype]');
    if (typeBox) {
      typeBox.onchange = (e) => { view.itemType = e.target.value; view.page = 1; load(); };
    }

    /* ---- painting ---- */

    function paint(result) {
      view.last = result;
      const { rows, total, page: p, totalPages, counts } = result;

      countBox.textContent = counts
        ? `${counts.active} active · ${counts.inactive} inactive` +
          /* Somebody who sees four items needs to know whether that is all
             there is or all they are allowed to see. */
          (result.scoped && result.moduleLabels?.length
            ? ` · ${result.moduleLabels.join(' + ')} only`
            : '') +
          (result.unclassified
            ? ` · ${result.unclassified} with no item type`
            : '')
        : '';

      if (!rows.length) {
        const action = canEdit && !view.search
          ? (() => {
              const b = el(`<button class="btn btn-primary" style="margin-top:12px">+ ${esc(spec.newLabel)}</button>`);
              b.onclick = () => openForm(null);
              return b;
            })()
          : undefined;

        listBox.replaceChildren(el('<div class="card-body"></div>'));
        listBox.firstElementChild.appendChild(emptyState({
          icon: '📭',
          title: view.search
            ? `No ${spec.many.toLowerCase()} match “${view.search}”`
            : `No ${spec.many.toLowerCase()} yet`,
          message: view.search
            ? 'Try a shorter search, or switch Show to All.'
            : `Add your first ${spec.one.toLowerCase()} to get started.`,
          action
        }));
        pager.style.display = 'none';
        return;
      }

      const head = spec.columns.map((c) =>
        `<th${c.num ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('');

      const table = el(`
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr>${head}<th class="num">Actions</th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
      `);

      const tbody = table.querySelector('tbody');

      rows.forEach((row) => {
        const cells = spec.columns.map((c) => {
          const raw = row[c.field];

          if (c.status) {
            const active = String(raw).toLowerCase() === 'active';
            return `<td><span class="pill ${active ? 'pill-success' : ''}">${esc(raw || '—')}</span></td>`;
          }

          const text = c.fmt ? c.fmt(raw) : (raw === '' || raw === null || raw === undefined ? '—' : String(raw));
          const cls = [c.num ? 'num' : '', c.mono ? 'mono' : '', c.grow ? '' : 'nowrap']
            .filter(Boolean).join(' ');
          return `<td${cls ? ` class="${cls}"` : ''}>${esc(text)}</td>`;
        }).join('');

        const tr = el(`<tr>${cells}<td><div class="row-actions"></div></td></tr>`);
        const actions = tr.querySelector('.row-actions');

        const view_ = el('<button class="btn btn-ghost btn-sm">View</button>');
        view_.onclick = () => openForm(row.id, true);
        actions.appendChild(view_);

        if (canEdit) {
          const edit = el('<button class="btn btn-sm">Edit</button>');
          edit.onclick = () => openForm(row.id);
          actions.appendChild(edit);

          const isActive = String(row.Status).toLowerCase() === 'active';
          const toggle = el(`<button class="btn btn-sm ${isActive ? 'btn-danger' : 'btn-success'}">${isActive ? 'Deactivate' : 'Activate'}</button>`);
          toggle.onclick = () => setStatus(row, isActive ? 'Inactive' : 'Active');
          actions.appendChild(toggle);
        }

        tbody.appendChild(tr);
      });

      listBox.replaceChildren(table);

      pager.style.display = totalPages > 1 ? '' : 'none';
      pageInfo.textContent = `Showing ${rows.length} of ${total} · page ${p} of ${totalPages}`;
      page.querySelector('[data-prev]').disabled = p <= 1;
      page.querySelector('[data-next]').disabled = p >= totalPages;
    }

    async function load() {
      listBox.replaceChildren(el('<div class="card-body"></div>'));
      listBox.firstElementChild.appendChild(skeletonRows(5));
      try {
        paint(await api.mastersList(spec.entity, {
          page: view.page, search: view.search, status: view.status, itemType: view.itemType
        }));
      } catch (err) {
        listBox.replaceChildren(el('<div class="card-body"></div>'));
        const box = listBox.firstElementChild;
        box.appendChild(emptyState({ icon: '⚠', title: 'Could not load the list', message: err.message }));
        const retry = el('<button class="btn btn-primary" style="margin-top:12px">Try again</button>');
        retry.onclick = load;
        box.querySelector('.empty').appendChild(retry);
      }
    }

    /* ---- filters ---- */

    let timer;
    const onSearch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        view.search = searchBox.value.trim();
        view.page = 1;
        load();
      }, 250);
    };
    searchBox.addEventListener('input', onSearch);

    statusBox.addEventListener('change', () => {
      view.status = statusBox.value;
      view.page = 1;
      load();
    });

    page.querySelector('[data-prev]').onclick = () => { view.page -= 1; load(); };
    page.querySelector('[data-next]').onclick = () => { view.page += 1; load(); };

    const newBtn = page.querySelector('[data-new]');
    if (newBtn) newBtn.onclick = () => openForm(null);

    /* ---- status toggle ---- */

    async function setStatus(row, next) {
      const ok = await confirmDialog({
        title: `${next === 'Active' ? 'Activate' : 'Deactivate'} ${spec.one.toLowerCase()}`,
        message: next === 'Active'
          ? `${row.name} will be offered again on new documents.`
          : `${row.name} will no longer be offered on new documents. Existing documents that already name it are untouched, and nothing is deleted.`,
        confirmLabel: next === 'Active' ? 'Activate' : 'Deactivate',
        danger: next !== 'Active'
      });
      if (!ok) return;

      try {
        const out = await api.mastersSetStatus(spec.entity, row.id, next);
        toast(out.changed ? `${row.name} is now ${next.toLowerCase()}.` : `Already ${next.toLowerCase()}.`,
              out.changed ? 'good' : 'info');
        load();
      } catch (err) {
        toast(err.message, 'bad');
      }
    }

    /* ---- the form ---- */

    async function openForm(id, readOnly = false) {
      const isCreate = !id;
      let record = {};

      if (!isCreate) {
        try {
          record = await api.mastersGet(spec.entity, id);
        } catch (err) {
          toast(err.message, 'bad');
          return;
        }
      }

      const form = buildForm(spec, options, record, { isCreate, readOnly });
      const errorBox = el('<div class="field-error hidden" style="margin-bottom:12px"></div>');
      const body = el('<div></div>');
      body.append(errorBox, form.node);

      const foot = el('<div class="row" style="gap:8px;justify-content:flex-end;width:100%"></div>');
      const cancel = el(`<button class="btn">${readOnly ? 'Close' : 'Cancel'}</button>`);
      foot.appendChild(cancel);

      let saveBtn = null;
      if (!readOnly) {
        saveBtn = el(`<button class="btn btn-primary">${isCreate ? `Create ${spec.one.toLowerCase()}` : 'Save changes'}</button>`);
        foot.appendChild(saveBtn);
      }

      const title = readOnly
        ? `${spec.one} · ${record.name || id}`
        : isCreate ? `New ${spec.one.toLowerCase()}` : `Edit ${spec.one.toLowerCase()} · ${record.name || id}`;

      const dialog = modal({
        title,
        body,
        footer: foot,
        wide: true,
        // A dismissal with typing in the form asks first.
        beforeClose: async () => {
          if (readOnly || !form.isDirty()) return true;
          return confirmDialog({
            title: 'Discard your changes?',
            message: 'What you have typed here has not been saved.',
            confirmLabel: 'Discard',
            cancelLabel: 'Keep editing',
            danger: true
          });
        }
      });

      // The one we just opened. Taken from the full list rather than with
      // :last-of-type, which stops matching as soon as any other div is
      // appended to the body after it — a toast host, for instance.
      const all = document.querySelectorAll('.modal-backdrop');
      const backdrop = all[all.length - 1];
      cancel.onclick = async () => {
        if (!readOnly && form.isDirty()) {
          const go = await confirmDialog({
            title: 'Discard your changes?',
            message: 'What you have typed here has not been saved.',
            confirmLabel: 'Discard',
            cancelLabel: 'Keep editing',
            danger: true
          });
          if (!go) return;
        }
        backdrop.close(undefined);
      };

      if (saveBtn) {
        saveBtn.onclick = () => withBusy(saveBtn, async () => {
          errorBox.classList.add('hidden');
          form.clearFieldErrors();

          const local = form.validate();
          if (local) {
            errorBox.textContent = local;
            errorBox.classList.remove('hidden');
            return;
          }

          try {
            const out = await api.mastersSave(spec.entity, id || '', form.values());

            if (out.unchanged) {
              toast('Nothing had changed, so nothing was written.', 'info');
            } else {
              // The backend confirmed the write and sent back the stored row.
              toast(`${out.record.name} ${out.created ? 'created' : 'saved'}.`, 'good');
            }
            backdrop.close(true);
            load();
          } catch (err) {
            // The form stays open with everything the user typed still in it.
            errorBox.textContent = err.message;
            errorBox.classList.remove('hidden');
            form.markField(err.message);
            errorBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
        });
      }

      // Audit line at the bottom of a saved record, so who touched it is visible.
      if (!isCreate && (record.createdAt || record.modifiedAt)) {
        body.appendChild(el(`
          <div class="small muted" style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">
            ${esc(spec.one)} <span class="mono">${esc(record.id)}</span>
            · created ${esc(fmtDateTime(record.createdAt))}${record.createdBy ? ` by ${esc(record.createdBy)}` : ''}
            ${record.modifiedAt ? `· last changed ${esc(fmtDateTime(record.modifiedAt))}${record.modifiedBy ? ` by ${esc(record.modifiedBy)}` : ''}` : ''}
            ${record.currentStock !== undefined ? `· current stock <b>${esc(fmtNum(record.currentStock))}</b>` : ''}
          </div>
        `));
      }

      await dialog;
    }

    paint(first);
    return page;
  };
}

/* ---------------- form building ---------------- */

function hasAny(state, perms) {
  const list = state.user?.permissions || [];
  if (list.includes('*')) return true;
  return perms.some((p) => list.includes(p));
}

/**
 * Builds the form for one record and returns handles for reading it back.
 *
 * Fields in a createOnly group are shown disabled on an edit, with the reason,
 * rather than hidden — a value that exists should not vanish from the screen.
 */
function buildForm(spec, options, record, { isCreate, readOnly }) {
  const node = el('<div class="col" style="gap:20px"></div>');
  const inputs = new Map();
  const initial = new Map();

  spec.form.forEach((group) => {
    const locked = !isCreate && group.createOnly;

    const section = el(`
      <div>
        <div class="row" style="gap:8px;align-items:baseline;margin-bottom:10px">
          <h3 style="margin:0;font-size:var(--fs-base)">${esc(group.group)}</h3>
          ${locked ? '<span class="pill xs">set at creation</span>' : ''}
        </div>
        ${group.note ? `<p class="small muted" style="margin:0 0 12px">${esc(group.note)}</p>` : ''}
        <div class="grid grid-form"></div>
      </div>
    `);

    const grid = section.querySelector('.grid');

    group.fields.forEach((f) => {
      const id = `f-${spec.entity}-${f.name.replace(/\s+/g, '-')}`;
      const value = record[f.name];
      const disabled = readOnly || locked || f.readOnly;

      const wrap = el(`
        <div class="field${f.required ? ' req' : ''}"${f.span ? ` style="grid-column:span ${f.span}"` : ''}>
          <label for="${id}">${esc(f.name)}${f.suffix ? ` (${esc(f.suffix)})` : ''}</label>
        </div>
      `);

      let input;

      if (f.type === 'select') {
        input = el(`<select class="select" id="${id}"></select>`);
        input.appendChild(el('<option value="">— none —</option>'));

        const list = options[f.options] || [];
        list.forEach((opt) => {
          // states arrive as {code,name}; everything else as a plain value.
          const v = typeof opt === 'object' ? opt.name : String(opt);
          const label = typeof opt === 'object' ? `${opt.name} (${opt.code})` : String(opt);
          const o = el(`<option value="${esc(v)}">${esc(label)}</option>`);
          input.appendChild(o);
        });

        input.value = value === '' || value === null || value === undefined ? '' : String(value);

        // A stored value that is no longer in the list must still be visible.
        if (input.value !== String(value ?? '') ) {
          input.appendChild(el(`<option value="${esc(value)}">${esc(value)} (not in list)</option>`));
          input.value = String(value);
        }

        /* One real choice and nothing chosen yet: choose it. Somebody who
           holds a single module has exactly one item type available, and
           making them pick it from a list of one - or watch the save fail
           because they did not - is a chore with no decision in it.

           After the stale-value branch, never before it: setting a value the
           record does not have makes that branch think the record's own value
           is missing from the list, and it then adds a blank "(not in list)"
           option and selects it. */
        if (f.autoSingle && !input.value && list.length === 1) {
          input.value = typeof list[0] === 'object' ? list[0].name : String(list[0]);
        }

      } else if (f.type === 'textarea') {
        input = el(`<textarea class="textarea" id="${id}"></textarea>`);
        input.value = value ?? '';

      } else {
        const type = f.type === 'tel' ? 'tel' : f.type === 'number' ? 'number'
          : f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : 'text';
        input = el(`<input class="input" id="${id}" type="${type}"${f.step ? ` step="${f.step}"` : ''} />`);
        input.value = value ?? '';

        if (f.list && (options[f.list] || []).length) {
          const listId = `${id}-list`;
          input.setAttribute('list', listId);
          const dl = el(`<datalist id="${listId}"></datalist>`);
          options[f.list].forEach((v) => dl.appendChild(el(`<option value="${esc(v)}"></option>`)));
          wrap.appendChild(dl);
        }
      }

      if (disabled) input.disabled = true;
      input.dataset.field = f.name;

      wrap.appendChild(input);

      if (f.help) wrap.appendChild(el(`<div class="small muted">${esc(f.help)}</div>`));
      wrap.appendChild(el('<div class="field-error hidden" data-field-error></div>'));

      grid.appendChild(wrap);
      inputs.set(f.name, { input, wrap, spec: f, locked, readOnly: !!f.readOnly });
      initial.set(f.name, String(input.value));
    });

    node.appendChild(section);
  });

  /* State and its GST code move together, so the user cannot set one wrong. */
  const stateInput = inputs.get('State')?.input;
  const codeInput = inputs.get('State Code')?.input;
  if (stateInput && codeInput) {
    const sync = () => {
      const found = (options.states || []).find((s) => s.name === stateInput.value);
      codeInput.value = found ? found.code : '';
    };
    stateInput.addEventListener('change', sync);
    if (!codeInput.value) sync();
  }

  /**
   * The values to send.
   *
   * A createOnly field on an edit is left out entirely, so the backend keeps
   * what the sheet already holds. State Code is sent even though the box is
   * read-only, because the backend checks it against the GSTIN rather than
   * trusting it.
   */
  function values() {
    const out = {};
    inputs.forEach(({ input, locked }, name) => {
      if (locked) return;
      out[name] = input.value;
    });
    return out;
  }

  /** Required fields only. Everything else is the backend's job, once. */
  function validate() {
    let first = null;
    inputs.forEach(({ input, wrap, spec: f, locked }) => {
      if (locked || !f.required) return;
      if (String(input.value).trim()) return;
      wrap.classList.add('invalid');
      const box = wrap.querySelector('[data-field-error]');
      box.textContent = `${f.name} is required.`;
      box.classList.remove('hidden');
      if (!first) {
        first = `${f.name} is required.`;
        input.focus();
      }
    });
    return first;
  }

  function clearFieldErrors() {
    inputs.forEach(({ wrap }) => {
      wrap.classList.remove('invalid');
      wrap.querySelector('[data-field-error]').classList.add('hidden');
    });
  }

  /**
   * Highlights the field a server message names, so "Pincode must be 6 digits"
   * points at the pincode box rather than only sitting at the top.
   */
  function markField(message) {
    const text = String(message);
    let focused = false;
    inputs.forEach(({ wrap, input, spec: f }) => {
      if (text.indexOf(f.name) === -1) return;
      wrap.classList.add('invalid');
      if (!focused) { input.focus(); focused = true; }
    });
  }

  function isDirty() {
    let dirty = false;
    inputs.forEach(({ input, locked }, name) => {
      if (locked) return;
      if (String(input.value) !== initial.get(name)) dirty = true;
    });
    return dirty;
  }

  return { node, values, validate, clearFieldErrors, markField, isDirty };
}

export const renderItems     = makeMasterView('items');
export const renderVendors   = makeMasterView('vendors');
export const renderCustomers = makeMasterView('customers');
