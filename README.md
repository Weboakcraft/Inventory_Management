# Oakcraft — Inventory Management System

Purchase, sales, stock and finance for Oakcraft Furniture.
A static web app on GitHub Pages, a Google Apps Script API, and Google Sheets
as the database.

**Live:** https://weboakcraft.github.io/Inventory_Management/

> **Status: M9 — role and module based access.**
> Masters, purchase, sales, returns, stock, payments, reports and documents are
> built and deployed against the live spreadsheet. The newest addition is
> department access: three inventory modules - Raw Material, Finished Goods
> and Imported Finished Goods -
> with every item-shaped screen filtered on the server by the module the signed
> in user holds. Settings is the only section still unbuilt, and it says so on
> screen; there are no buttons that look real and do nothing.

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
  Config.gs    build constants (nothing secret)
  Util.gs      ids, dates, money, locking
  Db.gs        read/write by header name, paging, audit, idempotency
  Auth.gs      email OTP sign-in, signed sessions, modules, role permissions
  Users.gs     the Users & Access screen behind the API
  Stock.gs     the stock ledger engine
  Setup.gs     builds the database and the maintenance menu; run once
  Masters.gs   items, vendors, customers
  Purchase.gs  purchases and purchase returns
  Sales.gs     sales
  Returns.gs   sales and purchase returns
  Payments.gs  payments and receipts
  Reports.gs   every report, derived on request
  Documents.gs invoices and other printed documents
  StockApi.gs  the stock screens behind the API
  Api.gs       the single HTTP entry point
  Import.gs    one-off import of the old raw material register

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

---

## Who can see what

Two separate questions, deliberately not merged:

| | Answers | Where it lives |
|---|---|---|
| **Role** | What KIND of action: read, buy, sell, return, adjust stock, record money | `Role` on `User_Master`, resolved against `PERMISSIONS` in `Auth.gs` |
| **Module** | WHICH stock those actions may touch | `Modules` on `User_Master`, resolved against `MODULES` in `Auth.gs` |

The Store clerk and the Production clerk hold the **same role** and
**different modules**. That pair is the whole design.

### The three modules

| Code | Module | Department | An item joins it by |
|---|---|---|---|
| `RAW` | Raw Material | Store | `Item Type` = `Raw Material` |
| `FG` | Finished Goods | Production | `Item Type` = `Finished Goods` |
| `IMP` | Imported Finished Goods | Import | `Item Type` = `Imported Finished Goods` |

Finished Goods is what the workshop makes; Imported Finished Goods is
ready-made product bought in to sell as it is. They are counted apart because
they are bought, costed and answered for by different people.

An item belongs to exactly one module through its `Item Type`, and **everything
item-shaped is filtered by that one fact, on the server**: the item master,
live stock, the stock ledger, adjustments, the lines of every purchase, sale
and return, the invoices and notes those produce, and the stock reports.

- An **Admin** holds every module through the role itself and is never
  filtered. Admin is also the only role that can reach Users & Access.
- A user with **no** module can sign in and will see no stock at all. The Users
  screen says so in red, because it looks like a fault rather than a setting.
- A **mixed document** — one invoice carrying more than one department's
  stock — is visible only to somebody holding every department on it. Showing
  it with the other departments' lines dropped would misstate its totals, and
  showing it whole would leak them. A department user cannot create one,
  because every line is checked on the way in.
- **Company-wide money** — payments, receipts, the period summary, GST and
  ageing — is open only to an account holding every module. An invoice is
  settled whole, so there is no honest department share of it to show. Those
  screens are hidden rather than offered and then refused.

### Upgrading an existing database

1. Run `setupDatabase()`. It adds `Modules` to `User_Master` and `Item Type` to
   `Item_Master` and `Stock_Snapshot`, without touching a single existing value.
2. Run `backfillItemTypes()` once. Every item created before the column existed
   is set to `DEFAULT_ITEM_TYPE` from Settings, which ships as `Finished Goods`
   because that is what the whole catalogue was. It never overwrites a type
   that is already set, so it is safe to re-run.
3. Classify the rest: open **Items** and set `Item Type` to `Raw Material` on
   the raw material, and to `Imported Finished Goods` on anything bought in
   ready to sell.
4. Add the department users in **Users & Access** and grant each one its module.
5. `Rebuild stock snapshot`, so the cache carries the new column too.

`showAccess()` in the Apps Script editor prints who can reach what, one line
per user, so the answer can be read rather than worked out from two columns.

---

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
| M1 | Item, Vendor and Customer masters | **Done** |
| M2 | Purchase — unlimited vendor sections in one session | **Done** |
| M3 | Live stock, item ledger, negative-stock block | **Done** |
| M4 | Sales — unlimited customer sections | **Done** |
| M5 | Purchase and sales returns | **Done** |
| M6 | Payments, receipts, outstanding | **Done** |
| M7 | Dashboard KPIs | **Done** |
| M8 | Reports, exports and printable documents | **Done** |
| M9 | Users, roles and module based access | **Done** |
| M10 | Settings screen | Next |
| M11 | Android APK on the Play Store | |

Each module is finished and tested before the next one starts.

---

## Privacy

This repository is public. It holds code only. Vendor names, customer details,
rates, stock figures and documents live in Google Sheets and Google Drive and
are never committed here. The spreadsheet id is not in this repository either.
