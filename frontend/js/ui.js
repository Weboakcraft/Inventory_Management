/**
 * ui.js — shared building blocks: DOM helpers, toasts, dialogs, formatting.
 * No module builds its own toast or its own confirm box.
 */

/* ---------------- DOM ---------------- */

/** Creates an element from an HTML string. */
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/** Escapes text before it is put into HTML. Used on every value from the sheet. */
export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export const $  = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ---------------- formatting ---------------- */

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const inrMoney = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2
});

export const fmtNum   = (v) => (v === '' || v === null || v === undefined ? '—' : inr.format(Number(v) || 0));
export const fmtMoney = (v) => (v === '' || v === null || v === undefined ? '—' : inrMoney.format(Number(v) || 0));

/** 'yyyy-MM-dd' to '08 Dec 2026'. Returns the input unchanged if unreadable. */
export function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(String(value).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(String(value).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

export function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2)
    .map((w) => w[0]).join('').toUpperCase() || '?';
}

/* ---------------- toasts ---------------- */

function toastHost() {
  let host = $('.toasts');
  if (!host) {
    host = el('<div class="toasts" role="status" aria-live="polite"></div>');
    document.body.appendChild(host);
  }
  return host;
}

/**
 * @param {string} message
 * @param {'good'|'bad'|'warn'|'info'} kind
 */
export function toast(message, kind = 'info', ms = 4200) {
  const node = el(`
    <div class="toast toast-${kind}">
      <div style="flex:1;min-width:0">${esc(message)}</div>
      <button class="btn btn-ghost btn-sm btn-icon" aria-label="Dismiss">&times;</button>
    </div>
  `);
  const close = () => { node.style.opacity = '0'; setTimeout(() => node.remove(), 180); };
  node.querySelector('button').onclick = close;
  toastHost().appendChild(node);
  // Errors stay until dismissed; the user may need to read them twice.
  if (kind !== 'bad') setTimeout(close, ms);
  return close;
}

/* ---------------- dialogs ---------------- */

/**
 * Modal with custom content. Resolves with whatever close(value) is given.
 *
 * `beforeClose` is asked first whenever the user dismisses the modal — the ×,
 * Escape, or a click outside. Returning false keeps it open. This is how a
 * half-filled form avoids being thrown away by a stray click; code that calls
 * close(value) itself has already decided, so it is not asked.
 */
export function modal({ title, body, footer, wide = false, beforeClose }) {
  return new Promise((resolve) => {
    const backdrop = el(`
      <div class="modal-backdrop" role="dialog" aria-modal="true">
        <div class="modal ${wide ? 'modal-wide' : ''}">
          <div class="card-head">
            <h3>${esc(title || '')}</h3>
            <button class="btn btn-ghost btn-sm btn-icon" data-close aria-label="Close">&times;</button>
          </div>
          <div class="card-body" data-body></div>
          <div class="modal-foot" data-foot></div>
        </div>
      </div>
    `);

    const bodyEl = backdrop.querySelector('[data-body]');
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else if (body) bodyEl.appendChild(body );

    const footEl = backdrop.querySelector('[data-foot]');
    if (typeof footer === 'string') footEl.innerHTML = footer;
    else if (footer) footEl.appendChild(footer);
    else footEl.remove();

    const close = (value) => {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    };
    /** A dismissal the user triggered, which beforeClose may refuse. */
    const dismiss = async () => {
      if (beforeClose && (await beforeClose()) === false) return;
      close(undefined);
    };
    const onKey = (e) => { if (e.key === 'Escape') dismiss(); };

    backdrop.querySelector('[data-close]').onclick = dismiss;
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dismiss(); });
    document.addEventListener('keydown', onKey);

    document.body.appendChild(backdrop);
    backdrop.querySelector('input, select, textarea, button')?.focus();
    backdrop.close = close;
    bodyEl.closeModal = close;
  });
}

/**
 * Confirmation. Used before anything the user cannot easily undo.
 * `danger: true` makes the confirm button red.
 */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const foot = el('<div style="display:flex;gap:8px;justify-content:flex-end"></div>');
    const cancel = el(`<button class="btn">${esc(cancelLabel)}</button>`);
    const confirm = el(`<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(confirmLabel)}</button>`);
    foot.append(cancel, confirm);

    const p = modal({ title, body: `<p style="margin:0">${esc(message)}</p>`, footer: foot });
    const backdrop = $('.modal-backdrop:last-of-type');

    cancel.onclick  = () => { backdrop.close(false); resolve(false); };
    confirm.onclick = () => { backdrop.close(true); resolve(true); };
    p.then((v) => { if (v === undefined) resolve(false); });
    confirm.focus();
  });
}

/* ---------------- button busy state ---------------- */

/**
 * Runs an async task while the button shows a spinner and cannot be pressed
 * again. This is what stops a double-click creating two records.
 */
export async function withBusy(button, task) {
  if (button.dataset.busy === 'true') return undefined;
  const label = button.textContent;
  button.dataset.busy = 'true';
  button.disabled = true;
  try {
    return await task();
  } finally {
    button.dataset.busy = 'false';
    button.disabled = false;
    button.textContent = label;
  }
}

/* ---------------- states ---------------- */

export function emptyState({ icon = '📫', title = 'Nothing here yet', message = '', action } = {}) {
  const node = el(`
    <div class="empty">
      <div class="empty-icon">${esc(icon)}</div>
      <div class="empty-title">${esc(title)}</div>
      ${message ? `<div class="small">${esc(message)}</div>` : ''}
    </div>
  `);
  if (action) node.appendChild(action);
  return node;
}

export function skeletonRows(count = 5) {
  const box = el('<div style="padding:8px 0"></div>');
  for (let i = 0; i < count; i += 1) {
    const w = 55 + Math.random() * 40;
    box.appendChild(el(`<div class="skeleton skeleton-row" style="width:${w}%"></div>`));
  }
  return box;
}

/* ---------------- theme ---------------- */

const THEME_KEY = 'oc_ims_theme';

/** 'light' | 'dark' | 'system' */
export function setTheme(mode) {
  const root = document.documentElement;
  if (mode === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
  // Keep the phone's status bar in step with the app.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.content = getComputedStyle(root).getPropertyValue('--sidebar').trim() || '#ffffff';
  }
}

export function loadTheme() {
  let mode = 'system';
  try { mode = localStorage.getItem(THEME_KEY) || 'system'; } catch { /* ignore */ }
  setTheme(mode);
  return mode;
}

export function currentTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr) return attr;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}
