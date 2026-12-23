/**
 * app.js — the shell. Boots the app, draws the sidebar and topbar, and routes.
 *
 * Modules register themselves in ROUTES as they are built, so this file does
 * not grow as the system does.
 */

import { CONFIG, isConfigured } from './config.js';
import { api, getToken, clearToken, onSyncChange } from './api.js';
import {
  el, esc, $, toast, initials, loadTheme, toggleTheme, currentTheme, skeletonRows
} from './ui.js';
import { renderLogin } from './views/login.js';
import { renderDashboard } from './views/dashboard.js';
import { renderItems, renderVendors, renderCustomers } from './views/masters.js';
import { renderPurchase } from './views/purchase.js';
import { renderSales } from './views/sales.js';
import { renderReturns } from './views/returns.js';
import { renderPayments } from './views/payments.js';
import { renderStock, renderLedger, renderAdjustments } from './views/stock.js';
import { renderReports } from './views/reports.js';
import { renderDocuments } from './views/documents.js';
import { renderUsers } from './views/users.js';

/** Application state. One object, so nothing reads stale data from elsewhere. */
export const state = {
  user: null,
  company: null,
  config: null,
  lists: null,
  route: 'dashboard',
  search: '',
  serverTime: null
};

/**
 * Navigation.
 *
 * `perm` hides an entry the role cannot use. `allModules` hides one that
 * covers the whole company rather than a department, so a user limited to Raw
 * Material or Finished Goods is not offered a screen the server will refuse.
 *
 * Hiding is for tidiness only; the backend refuses the action regardless.
 */
const NAV = [
  { group: 'Overview' },
  { id: 'dashboard', label: 'Dashboard', icon: '▦', perm: 'READ' },

  { group: 'Transactions' },
  { id: 'purchase',  label: 'Purchase',       icon: '⬇', perm: 'READ' },
  { id: 'sales',     label: 'Sales',          icon: '⬆', perm: 'READ' },
  { id: 'returns',   label: 'Returns',        icon: '↩', perm: 'READ' },

  { group: 'Inventory' },
  { id: 'stock',     label: 'Live Stock',     icon: '▤', perm: 'READ' },
  { id: 'ledger',    label: 'Stock Ledger',   icon: '≡', perm: 'READ' },
  { id: 'adjust',    label: 'Adjustments',    icon: '⚖', perm: 'READ' },

  { group: 'Masters' },
  { id: 'items',     label: 'Items',     icon: '◇', perm: 'READ' },
  { id: 'vendors',   label: 'Vendors',   icon: '◈', perm: 'READ' },
  { id: 'customers', label: 'Customers', icon: '◉', perm: 'READ' },

  { group: 'Finance', allModules: true },
  { id: 'payments',  label: 'Payments & Receipts', icon: '₹', perm: 'READ', allModules: true },

  { group: 'Analysis' },
  { id: 'reports',   label: 'Reports',   icon: '◰', perm: 'REPORT' },
  { id: 'documents', label: 'Documents', icon: '🖨', perm: 'DOCUMENT' },

  { group: 'Administration', needsModules: true },
  { id: 'users',     label: 'Users & Access', icon: '👤', perm: 'USER', needsModules: true },
  { id: 'settings',  label: 'Settings', icon: '⚙', perm: 'READ',   soon: true }
];

/** route id -> render function. Modules are added here as they ship. */
const ROUTES = {
  dashboard: renderDashboard,
  purchase:  renderPurchase,
  sales:     renderSales,
  returns:   renderReturns,
  payments:  renderPayments,
  reports:   renderReports,
  documents: renderDocuments,
  users:     renderUsers,
  stock:     renderStock,
  ledger:    renderLedger,
  adjust:    renderAdjustments,
  items:     renderItems,
  vendors:   renderVendors,
  customers: renderCustomers
};

const can = (perm) => {
  const list = state.user?.permissions || [];
  return list.includes('*') || list.includes(perm);
};

/**
 * Which stock this person may work on, in words.
 *
 * Shown in the topbar on every screen, because a filtered list and an empty
 * one look identical: somebody who sees four items needs to know whether that
 * is all there is or all they are allowed.
 */
function scopeLabel() {
  const labels = state.user?.moduleLabels || [];
  if (!labels.length) return 'No stock access';
  if (state.user?.allModules) return 'All stock';
  return labels.join(' + ');
}

/** True when this person sees only part of the catalogue. */
export function isScoped() {
  return !!state.user && !state.user.allModules;
}

/** The item types this person may file an item under. */
export function myItemTypes() {
  const mods = state.lists?.modules || [];
  return mods.filter((m) => m.mine).map((m) => m.itemType);
}

/* ---------------- boot ---------------- */

const root = document.getElementById('root');

async function boot() {
  loadTheme();

  if (!isConfigured()) {
    root.replaceChildren(setupNeededScreen());
    return;
  }

  if (!getToken()) {
    showLogin();
    return;
  }

  root.replaceChildren(el('<div style="padding:40px;max-width:520px;margin:0 auto"></div>'));
  root.firstElementChild.appendChild(skeletonRows(4));

  try {
    const data = await api.bootstrap();
    applyBootstrap(data);
    renderShell();
  } catch (err) {
    if (err.code === 'UNAUTHENTICATED' || err.code === 'DEPLOY_ACCESS') {
      clearToken();
      showLogin();
      if (err.code === 'DEPLOY_ACCESS') toast(err.message, 'bad');
      return;
    }
    root.replaceChildren(errorScreen(err.message, boot));
  }
}

function applyBootstrap(data) {
  state.user = data.user;

  /* GitHub Pages redeploys the moment this is pushed; the Apps Script backend
     is updated by hand afterwards, so for a while this build talks to a
     backend that has never heard of modules. Such a backend applies no module
     filtering at all, so the honest reading of "no modules field" is full
     access — telling the user they are restricted, and hiding screens that do
     still work, would be the lie. `modulesUnknown` also hides Users & Access,
     which that backend cannot serve. */
  if (state.user && !Array.isArray(state.user.modules)) {
    state.user.modules = [];
    state.user.moduleLabels = [];
    state.user.allModules = true;
    state.user.modulesUnknown = true;
  }
  state.company = data.company;
  state.config = data.config;
  state.lists = data.lists;
  state.serverTime = data.serverTime || null;

  if (data.apiVersion && data.apiVersion !== CONFIG.API_VERSION) {
    console.warn(`API version mismatch: backend ${data.apiVersion}, frontend ${CONFIG.API_VERSION}`);
  }
  document.title = CONFIG.APP_NAME;
}

function showLogin() {
  root.replaceChildren(renderLogin(async () => { await boot(); }));
}

/* ---------------- shell ---------------- */

function renderShell() {
  const collapsed = localStorage.getItem(CONFIG.STORAGE.sidebar) === 'true';

  const app = el(`
    <div class="app" data-collapsed="${collapsed}" data-drawer="closed">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">${esc(initials(CONFIG.APP_NAME))}</div>
          <div class="brand-text">
            <div class="brand-name truncate">${esc(CONFIG.APP_NAME)}</div>
            <div class="brand-sub truncate">${esc(state.company?.name || '')}</div>
          </div>
        </div>
        <nav class="nav" data-nav></nav>
        <div class="sidebar-foot">
          <div class="sync" data-sync data-state="synced">
            <span class="sync-dot"></span><span data-sync-text>Synced</span>
          </div>
        </div>
      </aside>

      <header class="topbar">
        <button class="btn btn-ghost btn-icon" data-toggle-sidebar aria-label="Toggle menu">☰</button>
        <div class="page-title" data-page-title>Dashboard</div>
        <div class="search">
          <input class="input" type="search" placeholder="Search…" aria-label="Search" data-search />
        </div>
        <span class="spacer"></span>
        <button class="btn btn-ghost btn-icon" data-theme-toggle aria-label="Switch theme"></button>
        ${state.user?.modulesUnknown ? '' : `<span class="pill pill-primary scope-pill" data-scope
              title="The stock your account has access to">${esc(scopeLabel())}</span>`}
        <button class="btn btn-ghost" data-user style="gap:8px">
          <span class="avatar">${esc(initials(state.user?.name))}</span>
          <span class="small truncate" style="max-width:120px">${esc(state.user?.name || '')}</span>
        </button>
      </header>

      <main class="main"><div class="page" data-page></div></main>
    </div>
  `);

  root.replaceChildren(app);
  buildNav(app.querySelector('[data-nav]'), app);
  wireTopbar(app);
  wireSync(app);
  navigate(state.route);
}

function buildNav(nav, app) {
  const allModules = !!state.user?.allModules;

  NAV.forEach((entry) => {
    if (entry.group) {
      // A heading with every entry hidden under it would be a heading over
      // nothing, so the heading carries the same conditions.
      if (entry.allModules && !allModules) return;
      if (entry.needsModules && state.user?.modulesUnknown) return;
      nav.appendChild(el(`<div class="nav-group">${esc(entry.group)}</div>`));
      return;
    }
    if (entry.perm && !can(entry.perm)) return;
    if (entry.allModules && !allModules) return;
    if (entry.needsModules && state.user?.modulesUnknown) return;

    const item = el(`
      <button class="nav-item" data-route="${esc(entry.id)}" title="${esc(entry.label)}">
        <span class="nav-icon" aria-hidden="true">${entry.icon}</span>
        <span class="nav-label">${esc(entry.label)}</span>
        ${entry.soon ? '<span class="pill xs" style="height:18px">soon</span>' : ''}
      </button>
    `);
    item.onclick = () => {
      navigate(entry.id);
      app.dataset.drawer = 'closed';
    };
    nav.appendChild(item);
  });
}

function wireTopbar(app) {
  const themeBtn = app.querySelector('[data-theme-toggle]');
  const paint = () => { themeBtn.textContent = currentTheme() === 'dark' ? '☀' : '☾'; };
  themeBtn.onclick = () => { toggleTheme(); paint(); };
  paint();

  app.querySelector('[data-toggle-sidebar]').onclick = () => {
    if (matchMedia('(max-width: 760px)').matches) {
      app.dataset.drawer = app.dataset.drawer === 'open' ? 'closed' : 'open';
    } else {
      const next = app.dataset.collapsed !== 'true';
      app.dataset.collapsed = String(next);
      localStorage.setItem(CONFIG.STORAGE.sidebar, String(next));
    }
  };

  // Close the drawer when the dimmed area behind it is tapped.
  app.addEventListener('click', (e) => {
    if (app.dataset.drawer === 'open' && !e.target.closest('.sidebar') && !e.target.closest('[data-toggle-sidebar]')) {
      app.dataset.drawer = 'closed';
    }
  });

  const search = app.querySelector('[data-search]');
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.search = search.value.trim();
      window.dispatchEvent(new CustomEvent('ims:search', { detail: state.search }));
    }, 220);
  });

  app.querySelector('[data-user]').onclick = async () => {
    const { confirmDialog } = await import('./ui.js');
    const out = await confirmDialog({
      title: 'Sign out',
      message: `Signed in as ${state.user.email} — ${state.user.role}, ${scopeLabel().toLowerCase()}. Sign out now?`,
      confirmLabel: 'Sign out'
    });
    if (!out) return;
    try { await api.logout(); } catch { /* signing out locally is enough */ }
    clearToken();
    state.user = null;
    showLogin();
  };
}

/** Keeps the indicator honest: it reflects real requests, nothing else. */
function wireSync(app) {
  const box = app.querySelector('[data-sync]');
  const text = app.querySelector('[data-sync-text]');
  const LABEL = {
    syncing: 'Saving…',
    synced:  'Synced',
    pending: 'Retrying…',
    failed:  'Not saved',
    offline: 'Offline'
  };
  onSyncChange((st) => {
    box.dataset.state = st;
    text.textContent = LABEL[st] || st;
  });
}

/* ---------------- routing ---------------- */

export function navigate(routeId) {
  const entry = NAV.find((n) => n.id === routeId);
  if (entry?.perm && !can(entry.perm)) {
    toast('You do not have access to that section.', 'warn');
    return;
  }
  if (entry?.needsModules && state.user?.modulesUnknown) {
    toast('That section needs the updated backend. Deploy backend/ in Apps Script first.', 'warn');
    return;
  }
  if (entry?.allModules && !state.user?.allModules) {
    toast(
      `${entry.label} covers the whole company. Your access is ${scopeLabel().toLowerCase()}.`,
      'warn'
    );
    return;
  }

  state.route = routeId;

  const app = $('.app');
  if (!app) return;

  app.querySelectorAll('.nav-item').forEach((b) => {
    if (b.dataset.route === routeId) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  app.querySelector('[data-page-title]').textContent = entry?.label || 'Dashboard';

  const page = app.querySelector('[data-page]');
  page.replaceChildren();

  const render = ROUTES[routeId];
  if (!render) {
    page.appendChild(comingSoon(entry?.label || routeId));
    return;
  }

  try {
    const node = render(state);
    if (node instanceof Promise) {
      page.appendChild(skeletonRows(5));
      node.then((n) => page.replaceChildren(n))
          .catch((err) => page.replaceChildren(errorScreen(err.message, () => navigate(routeId))));
    } else {
      page.appendChild(node);
    }
  } catch (err) {
    page.appendChild(errorScreen(err.message, () => navigate(routeId)));
  }
}

/* ---------------- fallback screens ---------------- */

function comingSoon(label) {
  return el(`
    <div class="card"><div class="card-body">
      <div class="empty">
        <div class="empty-icon">🧱</div>
        <div class="empty-title">${esc(label)} is not built yet</div>
        <div class="small">This module arrives in a later release. Nothing here is a placeholder button that does nothing.</div>
      </div>
    </div></div>
  `);
}

function errorScreen(message, retry) {
  const node = el(`
    <div class="card"><div class="card-body">
      <div class="empty">
        <div class="empty-icon">⚠</div>
        <div class="empty-title">Could not load this</div>
        <div class="small">${esc(message)}</div>
      </div>
    </div></div>
  `);
  if (retry) {
    const btn = el('<button class="btn btn-primary" style="margin-top:12px">Try again</button>');
    btn.onclick = retry;
    node.querySelector('.empty').appendChild(btn);
  }
  return node;
}

function setupNeededScreen() {
  return el(`
    <div class="login-screen"><div class="login-card">
      <div class="login-head">
        <div class="brand-mark">⚙</div>
        <h2>Backend not connected</h2>
      </div>
      <p class="small muted">To finish setting this up:</p>
      <ol class="small muted" style="line-height:2;padding-left:18px">
        <li>Create a blank Google Spreadsheet.</li>
        <li>Open <b>Extensions → Apps Script</b> and paste every file from <code>backend/</code>.</li>
        <li>Run <code>setupDatabase()</code>, then <code>addFirstAdmin()</code>.</li>
        <li>Deploy → New deployment → <b>Web app</b>, execute as <b>Me</b>, access <b>Anyone</b>.</li>
        <li>Paste the <code>/exec</code> URL into <code>frontend/js/config.js</code>.</li>
      </ol>
      <p class="small muted">Full steps are in <code>docs/05-setup-guide.md</code>.</p>
    </div></div>
  `);
}

boot();
