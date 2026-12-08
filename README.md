# Oakcraft — Inventory Management System

Purchase, sales, stock and finance for Oakcraft Furniture.
A static web app on GitHub Pages, a Google Apps Script API, and Google Sheets
as the database.

**Live:** https://weboakcraft.github.io/Inventory_Management/

> **Status: M0 — foundation.**
> The database, sign-in, stock engine and application shell are built, and the
> backend is deployed against the live spreadsheet. Purchase, sales, returns,
> finance and reports are not written yet. Sections that are not built say so
> on screen; there are no buttons that look real and do nothing.

---

## How it fits together

```
Browser / Android app
        │   JSON over HTTPS, session token on every request
        ▼
Apps Script Web App  (backend/)      ← all validation and permissions live here
        │
        ├── Google Sheets   — the database
        └── Google Drive    — invoices and documents
```

The frontend is served from GitHub Pages, so anybody can open the HTML. All
security is therefore enforced on the server. Hiding a button in the UI is
convenience, never protection.

---

## Repository layout

```
backend/     Google Apps Script. Paste these files into the Script editor.
  Schema.gs    every tab and column — the single source of truth
  Setup.gs     builds the database; run once
  Config.gs    build constants (nothing secret)
  Util.gs      ids, dates, money, locking
  Db.gs        read/write by header name, paging, audit, idempotency
  Auth.gs      email OTP sign-in, signed sessions, role permissions
  Stock.gs     the stock ledger engine
  Api.gs       the single HTTP entry point

frontend/    Static site. Deployed to GitHub Pages.
  index.html
  css/         tokens.css holds every colour; nothing else hard-codes one
  js/
    config.js  the only file that changes per deployment
    api.js     the only file that talks to the backend
    ui.js      toasts, dialogs, formatting, theme
    app.js     shell, sidebar, routing
    views/     one file per screen

docs/        Audit, architecture, schema, API and setup guide

.github/workflows/
  pages.yml    copies frontend/ onto the gh-pages branch on every push to main
```

---

## Setting it up

Full steps: [`docs/05-setup-guide.md`](docs/05-setup-guide.md). The short
version:

1. Create a blank Google Spreadsheet.
2. **Extensions → Apps Script**. Paste every file from `backend/`.
3. Run `setupDatabase()`. It creates all 24 tabs with their headers.
4. Fill in your name and email inside `addFirstAdmin()`, run it, then blank them again.
5. **Deploy → New deployment → Web app**, execute as **Me**, access **Anyone**.
6. Copy the `/exec` URL into `API_URL` in `frontend/js/config.js`.
7. Commit, then set **Settings → Pages → Deploy from a branch → `gh-pages` /
   (root)**.

`setupDatabase()` only adds what is missing. It never clears a row or
overwrites a header, so it is safe to re-run after an upgrade. It writes
headers only — no sample or dummy data is ever inserted. The one thing it does
remove is the default `Sheet1`, and only while that tab is still completely
empty.

---

## Design rules this code follows

- **One source of truth for stock.** Everything is derived from `Stock_Ledger`.
  `Stock_Snapshot` is a cache that can be deleted and rebuilt at any time.
- **Ids, never row numbers.** Every record carries its own id.
- **Columns by name.** Moving a column in the sheet breaks nothing.
- **Nothing is deleted.** Financial and stock records are reversed, not removed.
- **No silent success.** A save is reported only after the server confirms it.
- **Retries cannot duplicate.** Each submission carries an idempotency key, so
  pressing Submit twice, or retrying after a dropped connection, produces one
  record and not two.
- **No secrets in this repository.** The signing key is generated at runtime and
  kept in Script Properties.

### A limit worth stating plainly

Google Sheets is not a transactional database. Batches are protected with a
lock, a batch id and an idempotency key, which covers the realistic failure
modes. That is strong, but it is not the same as a guaranteed atomic
transaction, and this project does not claim otherwise.

---

## Theme

Both the website and the Android app read `frontend/css/tokens.css`.

| Token | Light | Dark |
|---|---|---|
| Background | `#f6f9fe` | `#0b1220` |
| Text | `#07152f` | `#eef2f8` |
| Card | `#ffffff` | `#111a2b` |
| Primary | `#155eef` | `#1570ef` |
| Accent | `#0e9fcb` | `#20c5f5` |
| Muted | `#667085` | `#98a2b3` |
| Border | `#d5dde8` | `rgba(148,163,184,.16)` |
| Sidebar | `#ffffff` | `#0d1526` |
| Success / Warning / Danger | `#15803d` / `#b45309` / `#c62828` | `#17b26a` / `#f79009` / `#f04438` |

Change a value there and it changes everywhere.

---

## Roadmap

| | Module | State |
|---|---|---|
| M0 | Database, sign-in, stock engine, app shell | **Done** |
| M1 | Item, Vendor and Customer masters | Next |
| M2 | Purchase — unlimited vendor sections in one session | |
| M3 | Live stock, item ledger, negative-stock block | |
| M4 | Sales — unlimited customer sections | |
| M5 | Purchase and sales returns | |
| M6 | Payments, receipts, outstanding | |
| M7 | Dashboard KPIs and charts | |
| M8 | Reports and exports | |
| M9 | Android APK | |

Each module is finished and tested before the next one starts.

---

## Privacy

This repository is public. It holds code only. Vendor names, customer details,
rates, stock figures and documents live in Google Sheets and Google Drive and
are never committed here. The spreadsheet id is not in this repository either.
