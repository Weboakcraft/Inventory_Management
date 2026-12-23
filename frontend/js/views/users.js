/**
 * users.js — M9: who may sign in, what they may do, and which stock they may do it to.
 *
 * Two questions, kept visibly apart on this screen because they are apart in
 * the backend:
 *
 *   ROLE    — what KIND of action: read, buy, sell, adjust stock, record money.
 *   MODULES — WHICH stock those actions may touch. One line per department:
 *             Raw Material, Finished Goods, Imported Finished Goods.
 *
 * The Store clerk, the Production clerk and whoever handles imported stock
 * hold the same role and different modules. That is the whole point of the
 * pair. The list is never hard-coded here: it comes from the server, so a new
 * department shows up on this screen on its own.
 *
 * Nothing on this screen is protection. Every button here asks the server,
 * which checks the caller's own role before it changes anything, and refuses
 * an operator outright — so an operator who edits this JavaScript to show the
 * screen still cannot read a single user out of it.
 */

import { api } from '../api.js';
import {
  el, esc, emptyState, fmtDateTime, modal, confirmDialog, toast, withBusy, skeletonRows
} from '../ui.js';

const ROLE_BLURB = {
  'Admin':              'Everything, both departments, and this screen.',
  'Manager':            'Buy, sell, return, pay, adjust stock and edit masters.',
  'Purchase Operator':  'Enter purchases and purchase returns; edit vendors.',
  'Sales Operator':     'Enter sales and sales returns; edit customers.',
  'Inventory Operator': 'Adjust stock and edit items. No buying, selling or money.',
  'Read Only':          'Read and print. Changes nothing.'
};

const statusPill = (status) =>
  `<span class="pill ${status === 'Active' ? 'pill-success' : ''}">${esc(status)}</span>`;

/** The modules a user holds, as pills, or a warning when they hold none. */
function modulePills(user) {
  if (user.isAdmin) {
    return '<span class="pill pill-primary">All stock (admin)</span>';
  }
  if (!user.moduleLabels.length) {
    return '<span class="pill pill-danger">No stock access</span>';
  }
  return user.moduleLabels
    .map((l) => `<span class="pill pill-accent">${esc(l)}</span>`)
    .join(' ');
}

/* ================= the screen ================= */

export async function renderUsers(state) {
  const [options, first] = await Promise.all([
    api.usersOptions(),
    api.usersList({ page: 1 })
  ]);

  const page = el(`
    <div class="col" style="gap:16px">
      <div data-notice></div>

      <div class="card">
        <div class="card-body">
          <div class="row wrap" style="gap:12px;align-items:flex-end">
            <div class="field" style="flex:1;min-width:200px">
              <label for="u-search">Search</label>
              <input class="input" id="u-search" type="search"
                     placeholder="Name, email, role…" data-search />
            </div>
            <div class="field" style="min-width:170px">
              <label for="u-module">Module</label>
              <select class="select" id="u-module" data-module>
                <option value="all">Any module</option>
                ${options.modules.map((m) =>
                  `<option value="${esc(m.code)}">${esc(m.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:170px">
              <label for="u-role">Role</label>
              <select class="select" id="u-role" data-role>
                <option value="all">Any role</option>
                ${options.roles.map((r) =>
                  `<option value="${esc(r.role)}">${esc(r.role)}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="min-width:150px">
              <label for="u-status">Status</label>
              <select class="select" id="u-status" data-status>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="all">All</option>
              </select>
            </div>
            <button class="btn btn-primary" data-new>New user</button>
          </div>
        </div>
      </div>

      <div class="grid grid-kpi" data-kpi></div>

      <div class="card">
        <div class="card-head">
          <h3>Users</h3>
          <span class="small muted" data-count></span>
        </div>
        <div data-list></div>
        <div class="modal-foot" data-pager style="display:none">
          <button class="btn btn-sm" data-prev>← Previous</button>
          <span class="small muted" data-pageinfo></span>
          <button class="btn btn-sm" data-next>Next →</button>
        </div>
      </div>

      <div class="card">
        <div class="card-body">
          <h3 style="margin:0 0 8px;font-size:var(--fs-base)">How access is decided</h3>
          <p class="small muted" style="margin:0 0 10px">
            A <b>role</b> says what kind of action a person may take. A
            <b>module</b> says which stock those actions may touch. Both are
            checked on the server for every single request, so hiding a button
            is only tidiness — the data is refused regardless.
          </p>
          <ul class="small muted" style="margin:0;padding-left:18px;line-height:1.9">
            ${options.modules.map((m) => `<li><b>${esc(m.label)}</b> (${esc(m.department)} department)
              — items whose type is “${esc(m.itemType)}”. ${esc(m.blurb)}</li>`).join('')}
            <li>An <b>Admin</b> holds every module through the role itself, and is the
              only role that can reach this screen.</li>
            <li>Payments, receipts, the period summary, GST and ageing cover the whole
              company, so they are open only to an account that holds every module.</li>
          </ul>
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

  const view = { page: 1, search: '', module: 'all', role: 'all', status: 'active' };

  const kpi = (label, value, note) => el(`
    <div class="card"><div class="card-body">
      <div class="small muted">${esc(label)}</div>
      <div style="font-size:24px;font-weight:700">${esc(value)}</div>
      ${note ? `<div class="small muted">${esc(note)}</div>` : ''}
    </div></div>
  `);

  function paint(data) {
    /* The counts first, because "4 users" and "1 of them can see nothing"
       are the two facts an administrator opens this screen for. */
    const c = data.counts;
    const tiles = [
      kpi('Active users', String(c.active), `${c.all} in total`),
      kpi('Administrators', String(c.admins), 'hold every module')
    ];
    options.modules.forEach((m) => {
      tiles.push(kpi(m.label, String(c.byModule[m.code] ?? 0), `${m.department} department`));
    });
    kpiBox.replaceChildren(...tiles);

    noticeBox.replaceChildren();
    if (c.noModule) {
      noticeBox.appendChild(el(`
        <div class="card" style="border-color:var(--danger)">
          <div class="card-body">
            <b>${c.noModule} active user${c.noModule === 1 ? '' : 's'} with no module.</b>
            <div class="small muted">They can sign in and will see no stock at all,
              which looks like a fault rather than a permission. Grant a module, or
              deactivate the account.</div>
          </div>
        </div>
      `));
    }

    countBox.textContent = data.total
      ? `${data.total} user${data.total === 1 ? '' : 's'}`
      : '';

    if (!data.rows.length) {
      listBox.replaceChildren(emptyState({
        icon: '👤',
        title: view.search ? 'Nothing matches that search' : 'No users to show',
        message: view.search
          ? 'Try part of a name or an email address.'
          : 'Change the status filter, or add a user.'
      }));
      pager.style.display = 'none';
      return;
    }

    const table = el(`
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>Name</th><th>Email</th><th>Role</th><th>Module access</th>
            <th>Status</th><th>Added</th><th></th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
    `);
    const tbody = table.querySelector('tbody');

    data.rows.forEach((u) => {
      const tr = el(`
        <tr>
          <td><b>${esc(u.name)}</b></td>
          <td class="mono small">${esc(u.email)}</td>
          <td>
            ${esc(u.role)}
            <div class="small muted">${esc(ROLE_BLURB[u.role] || '')}</div>
          </td>
          <td>${modulePills(u)}</td>
          <td>${statusPill(u.status)}</td>
          <td class="small muted">${esc(fmtDateTime(u.createdAt))}</td>
          <td style="text-align:right;white-space:nowrap"></td>
        </tr>
      `);

      const actions = tr.querySelector('td:last-child');

      const edit = el('<button class="btn btn-sm">Edit</button>');
      edit.onclick = () => openForm(u.id);
      actions.appendChild(edit);

      /* Granting a module is the change made most often, so it is one click
         rather than a trip through the whole form. An Admin holds them all
         through the role, so there is nothing to grant them. */
      if (!u.isAdmin) {
        const mods = el('<button class="btn btn-sm" style="margin-left:6px">Modules</button>');
        mods.onclick = () => openModules(u);
        actions.appendChild(mods);
      }

      const toggle = el(`<button class="btn btn-sm ${u.status === 'Active' ? 'btn-danger' : ''}"
                                 style="margin-left:6px">${u.status === 'Active' ? 'Deactivate' : 'Activate'}</button>`);
      toggle.onclick = () => setStatus(u, toggle);
      actions.appendChild(toggle);

      tbody.appendChild(tr);
    });

    listBox.replaceChildren(table);

    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    pager.style.display = pages > 1 ? '' : 'none';
    pageInfo.textContent = `Page ${data.page} of ${pages}`;
    page.querySelector('[data-prev]').disabled = data.page <= 1;
    page.querySelector('[data-next]').disabled = data.page >= pages;
  }

  async function load() {
    listBox.replaceChildren(skeletonRows(4));
    try {
      paint(await api.usersList({ ...view }));
    } catch (err) {
      listBox.replaceChildren(emptyState({
        icon: '⚠', title: 'Could not load the users', message: err.message
      }));
    }
  }

  /* ---------------- the form ---------------- */

  async function openForm(id) {
    const record = id ? await api.usersGet(id) : null;
    const isCreate = !id;

    const body = el(`
      <div class="col" style="gap:18px">
        <div>
          <div class="grid grid-form">
            <div class="field req">
              <label for="u-name">Name</label>
              <input class="input" id="u-name" data-f="Name" value="${esc(record?.name || '')}" />
            </div>
            <div class="field req">
              <label for="u-email">Email</label>
              <input class="input" id="u-email" type="email" data-f="Email"
                     value="${esc(record?.email || '')}" />
              <div class="small muted">This is how they sign in. There is no password:
                a numeric code is emailed to this address.</div>
            </div>
            <div class="field">
              <label for="u-phone">Phone</label>
              <input class="input" id="u-phone" type="tel" data-f="Phone"
                     value="${esc(record?.phone || '')}" />
            </div>
            <div class="field req">
              <label for="u-rolesel">Role</label>
              <select class="select" id="u-rolesel" data-f="Role">
                ${options.roles.map((r) =>
                  `<option value="${esc(r.role)}">${esc(r.role)}</option>`).join('')}
              </select>
              <div class="small muted" data-rolehelp></div>
            </div>
            <div class="field">
              <label for="u-statussel">Status</label>
              <select class="select" id="u-statussel" data-f="Status">
                ${options.statuses.map((s) =>
                  `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
              </select>
            </div>
          </div>
        </div>

        <div>
          <div class="row" style="gap:8px;align-items:baseline;margin-bottom:8px">
            <h3 style="margin:0;font-size:var(--fs-base)">Module access</h3>
            <span class="pill xs">required</span>
          </div>
          <p class="small muted" style="margin:0 0 12px">
            Which stock this person may see and move. Everything item-shaped is
            filtered by it: the item master, live stock, the ledger, adjustments,
            and the lines of every purchase, sale and return.
          </p>
          <div class="col" style="gap:10px" data-modules></div>
          <div class="small muted" style="margin-top:10px" data-modulenote></div>
        </div>

        <div class="field-error hidden" data-error></div>
      </div>
    `);

    const roleSel = body.querySelector('[data-f="Role"]');
    roleSel.value = record?.role || 'Read Only';
    body.querySelector('[data-f="Status"]').value = record?.status || 'Active';

    /* ---- the module checkboxes ---- */
    const modBox = body.querySelector('[data-modules]');
    const boxes = new Map();
    options.modules.forEach((m) => {
      const held = record ? record.modulesStored.includes(m.code) : false;
      const row = el(`
        <label class="row" style="gap:10px;align-items:flex-start;cursor:pointer">
          <input type="checkbox" style="margin-top:3px" ${held ? 'checked' : ''} />
          <span>
            <b>${esc(m.label)}</b>
            <span class="small muted"> — ${esc(m.department)} department</span>
            <div class="small muted">Items whose type is “${esc(m.itemType)}”. ${esc(m.blurb)}</div>
          </span>
        </label>
      `);
      boxes.set(m.code, row.querySelector('input'));
      modBox.appendChild(row);
    });

    const note = body.querySelector('[data-modulenote]');
    const roleHelp = body.querySelector('[data-rolehelp]');

    /* An Admin holds every module through the role. Saying so, and disabling
       the boxes, is clearer than letting somebody untick one and wonder why it
       made no difference.

       What was ticked before Admin was chosen is put back if the role is
       changed away again. Without that, picking Admin and then changing your
       mind leaves both boxes ticked and silently grants the new user both
       departments - the one mistake on this form nobody would notice. */
    let beforeAdmin = null;

    const syncRole = () => {
      const chosen = options.roles.find((r) => r.role === roleSel.value);
      roleHelp.textContent = ROLE_BLURB[roleSel.value] || '';
      const admin = !!chosen?.grantsAllModules;

      if (admin) {
        if (!beforeAdmin) {
          beforeAdmin = new Map();
          boxes.forEach((box, code) => beforeAdmin.set(code, box.checked));
        }
        boxes.forEach((box) => { box.checked = true; box.disabled = true; });
      } else {
        if (beforeAdmin) {
          boxes.forEach((box, code) => { box.checked = !!beforeAdmin.get(code); });
          beforeAdmin = null;
        }
        boxes.forEach((box) => { box.disabled = false; });
      }

      note.textContent = admin
        ? 'An administrator holds every module through the role itself, so these cannot be narrowed. Change the role first if that is what you want.'
        : 'Pick at least one. A user with none can sign in and will see no stock at all.';
    };
    roleSel.onchange = syncRole;
    syncRole();

    const errBox = body.querySelector('[data-error]');
    const foot = el('<div style="display:flex;gap:8px;justify-content:flex-end"></div>');
    const cancel = el('<button class="btn">Cancel</button>');
    const save = el(`<button class="btn btn-primary">${isCreate ? 'Create user' : 'Save changes'}</button>`);
    foot.append(cancel, save);

    const dialog = modal({
      title: isCreate ? 'New user' : `Edit ${record.name}`,
      body, footer: foot, wide: true
    });
    const backdrop = document.querySelector('.modal-backdrop:last-of-type');
    cancel.onclick = () => backdrop.close(undefined);

    save.onclick = () => withBusy(save, async () => {
      errBox.classList.add('hidden');

      const values = {};
      body.querySelectorAll('[data-f]').forEach((input) => {
        values[input.dataset.f] = input.value.trim();
      });
      values.Modules = Array.from(boxes.entries())
        .filter(([, box]) => box.checked)
        .map(([code]) => code);

      try {
        const out = await api.usersSave(id || '', values);
        backdrop.close(out);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    const out = await dialog;
    if (!out) return;

    if (out.unchanged) toast('Nothing was changed.', 'info');
    else toast(out.created ? `${out.record.name} added.` : `${out.record.name} saved.`, 'good');
    if (out.note) toast(out.note, 'info', 7000);

    await load();
  }

  /* ---------------- modules only ---------------- */

  async function openModules(user) {
    const body = el(`
      <div class="col" style="gap:14px">
        <p class="small muted" style="margin:0">
          ${esc(user.name)} — ${esc(user.role)}. A change here takes effect on
          their very next request; they do not have to sign in again.
        </p>
        <div class="col" style="gap:10px" data-modules></div>
        <div class="field-error hidden" data-error></div>
      </div>
    `);

    const modBox = body.querySelector('[data-modules]');
    const boxes = new Map();
    options.modules.forEach((m) => {
      const row = el(`
        <label class="row" style="gap:10px;align-items:flex-start;cursor:pointer">
          <input type="checkbox" style="margin-top:3px"
                 ${user.modulesStored.includes(m.code) ? 'checked' : ''} />
          <span>
            <b>${esc(m.label)}</b>
            <span class="small muted"> — ${esc(m.department)} department</span>
          </span>
        </label>
      `);
      boxes.set(m.code, row.querySelector('input'));
      modBox.appendChild(row);
    });

    const errBox = body.querySelector('[data-error]');
    const foot = el('<div style="display:flex;gap:8px;justify-content:flex-end"></div>');
    const cancel = el('<button class="btn">Cancel</button>');
    const save = el('<button class="btn btn-primary">Save access</button>');
    foot.append(cancel, save);

    const dialog = modal({ title: 'Module access', body, footer: foot });
    const backdrop = document.querySelector('.modal-backdrop:last-of-type');
    cancel.onclick = () => backdrop.close(undefined);

    save.onclick = () => withBusy(save, async () => {
      errBox.classList.add('hidden');
      const chosen = Array.from(boxes.entries())
        .filter(([, box]) => box.checked)
        .map(([code]) => code);
      try {
        backdrop.close(await api.usersSetModules(user.id, chosen));
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    const out = await dialog;
    if (!out) return;

    if (!out.changed) toast('Access was already set that way.', 'info');
    else {
      toast(`${out.name}: ${out.moduleLabels.join(' + ')}.`, 'good');
      if (out.note) toast(out.note, 'info', 6000);
    }
    await load();
  }

  /* ---------------- activate / deactivate ---------------- */

  async function setStatus(user, button) {
    const turningOff = user.status === 'Active';

    const yes = await confirmDialog({
      title: turningOff ? `Deactivate ${user.name}?` : `Activate ${user.name}?`,
      message: turningOff
        ? `${user.name} will be signed out on their next request and can no longer ask for a sign-in code. Everything they entered stays exactly as it is.`
        : `${user.name} will be able to ask for a sign-in code again, with ${user.isAdmin ? 'full' : (user.moduleLabels.join(' and ') || 'no')} stock access.`,
      confirmLabel: turningOff ? 'Deactivate' : 'Activate',
      danger: turningOff
    });
    if (!yes) return;

    await withBusy(button, async () => {
      try {
        const out = await api.usersSetStatus(user.id, turningOff ? 'Inactive' : 'Active');
        if (out.changed) {
          toast(`${out.name} is now ${out.status.toLowerCase()}.`, 'good');
          if (out.note) toast(out.note, 'info', 6000);
        }
        await load();
      } catch (err) {
        toast(err.message, 'bad', 7000);
      }
    });
  }

  /* ---------------- wiring ---------------- */

  const search = page.querySelector('[data-search]');
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { view.search = search.value.trim(); view.page = 1; load(); }, 220);
  });

  page.querySelector('[data-module]').onchange = (e) => { view.module = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-role]').onchange   = (e) => { view.role   = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-status]').onchange = (e) => { view.status = e.target.value; view.page = 1; load(); };
  page.querySelector('[data-new]').onclick     = () => openForm('');
  page.querySelector('[data-prev]').onclick    = () => { view.page -= 1; load(); };
  page.querySelector('[data-next]').onclick    = () => { view.page += 1; load(); };

  paint(first);
  return page;
}
