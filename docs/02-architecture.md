# 02 — Architecture

## Shape

```
Browser  /  Android app (WebView)
        │
        │  POST, JSON body, session token on every request
        ▼
Apps Script Web App   — validation, permissions, business rules
        │
        ├── Google Sheets   — the database
        └── Google Drive    — invoices and documents
```

---

## Why Apps Script and not a Python service

Both were considered. The master brief asked for Python and FastAPI; Apps
Script was chosen for this phase, deliberately.

| | Apps Script | FastAPI on Cloud Run / Render |
|---|---|---|
| Hosting cost | none | a billing account, or a free tier that sleeps |
| Setup | paste, deploy, copy the URL | service-account key, cloud project, secret management, deploy pipeline |
| Secret exposure | nothing to leak | a Google service-account key to protect |
| Fits the company's stack | every other Oakcraft system runs on it | new |
| Speed | adequate for a 100-line batch | faster |
| Hard limits | 6 minutes per request, daily quota | none worth noting |
| OCR | needs an external service | straightforward |

Everything the brief asked for — unique ids, batch ids, idempotency,
server-side validation, audit logging, paging, locking — is achievable on Apps
Script and is implemented.

**The swap is kept cheap.** `frontend/js/api.js` is the only file in the
frontend that knows how the backend is reached. Moving to FastAPI later means
rewriting that one file and re-implementing the same action names. No screen
changes.

Reasons to revisit: invoice OCR, sustained heavy concurrent use, or batches
that outgrow the 6 minute limit.

---

## Request flow

```
screen  →  api.call('purchase.create', payload)
             attaches the session token
             retries NETWORK / TIMEOUT / BUSY with backoff
             sends the same idempotency key on every retry
        →  doPost  →  handleAction_
             parses, finds the route
             sessionFromToken  — re-checked against User_Master
             requirePermission_
             the handler, inside withLock for stock writes
        →  { ok: true, data }  or  { ok: false, error, code }
```

Reply shape never varies, so the frontend has one thing to handle.

---

## Security

The frontend is public. Anyone can read `index.html` and call the API URL
directly. So:

- **Every action is authorised on the server.** Hiding a nav item is tidiness.
- **Sessions are signed.** The token carries email, role and expiry, signed with
  a key generated at runtime and stored in Script Properties — never in this
  repository.
- **The live role wins.** `sessionFromToken` re-reads `User_Master`, so
  deactivating a user takes effect immediately, not when their token expires.
- **OTP codes are never stored.** Only a salted HMAC. Someone who can read the
  spreadsheet still cannot sign in as another user.
- **Enumeration is blocked.** `auth.requestOtp` answers identically whether or
  not the address is registered.
- **Attempts are capped.** Five wrong codes burn the OTP.

### Roles

| Role | May do |
|---|---|
| Admin | everything |
| Manager | read, purchase, sales, returns, payments, stock, masters, reports, documents |
| Purchase Operator | read, purchase, returns, vendor master, reports, documents |
| Sales Operator | read, sales, returns, customer master, reports, documents |
| Inventory Operator | read, stock, item master, reports, documents |
| Read Only | read, reports, documents |

---

## Consistency, honestly described

Google Sheets gives no multi-row transactions. The protections actually in
place:

- **`LockService`** serialises stock writes, so two submissions cannot
  interleave.
- **Validate first, write second.** Stock availability for a whole batch is
  checked before a single row is written, so a batch does not half-apply.
- **One batch, one id.** Every header and ledger row from a session shares a
  `Batch ID`, so the whole thing can be found and reversed.
- **Idempotency keys.** A retry after a dropped connection returns the original
  batch rather than creating a second one.
- **Bulk writes.** A batch is written with `setValues`, not row by row.

What this is **not**: a guaranteed atomic transaction. If the script is killed
mid-write, recovery is through the batch id and the idempotency record. That is
a real limitation of the platform and the project does not pretend otherwise.

---

## Performance

- One `getValues()` per tab per request, cached for the life of the request.
- `Stock_Snapshot` means the stock screen never reads the whole ledger.
- Paging is done on the server. A table requests page 3; it does not download
  7,000 rows and slice them in the browser.
- The frontend ships as plain ES modules — no build step, no bundler, nothing
  to go stale.

---

## Frontend structure

| File | Responsibility |
|---|---|
| `config.js` | the only file that changes per deployment |
| `api.js` | the only file that talks to the backend |
| `ui.js` | toasts, dialogs, formatting, theme. Nothing builds its own |
| `app.js` | shell, navigation, routing |
| `views/*.js` | one screen each |
| `css/tokens.css` | every colour. Nothing else hard-codes one |

### Honesty in the interface

- The sync indicator reflects real requests. Success is shown only after the
  server confirms it.
- A screen that is not built says so. There are no buttons that look real and
  do nothing.
- Errors are shown in words the operator can act on. An Apps Script sign-in page
  returned instead of JSON reports "redeploy with access set to Anyone", not
  "unexpected token <".

---

## The Android app

A WebView wrapper around the same site, built by GitHub Actions and published
to Releases. There is no second codebase: the app and the website share every
line of HTML, CSS and JavaScript, and `tokens.css` keeps them looking the same.

The site is also a PWA, so it can be installed from the browser without the
APK.
