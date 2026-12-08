# 04 — API Reference

One URL, one entry point. Everything is a `POST` to the Web App's `/exec`
address.

```
POST https://script.google.com/macros/s/…/exec
Content-Type: text/plain          ← deliberate; see below

{ "action": "auth.me", "token": "…", "payload": {} }
```

### Why `text/plain`

`application/json` makes the browser send a CORS preflight `OPTIONS` request,
and an Apps Script Web App cannot answer one. Sending the same JSON string as
`text/plain` skips the preflight. The server parses the body as JSON either
way. This is handled inside `frontend/js/api.js`; no screen needs to know.

---

## Reply envelope

Always one of these two shapes, including on failure.

```json
{ "ok": true,  "data": { … } }
{ "ok": false, "error": "Readable sentence.", "code": "ERROR_CODE" }
```

HTTP status is `200` even for a business error — Apps Script gives no useful
control over the status line, so `ok` is the field to check, never the status.

### Codes

| Code | Meaning | What the frontend does |
|---|---|---|
| `BAD_REQUEST` | Body or a field is malformed | shows the message |
| `UNKNOWN_ACTION` | No such action | shows the message; usually a version mismatch |
| `UNAUTHENTICATED` | No session, expired, or the user is now inactive | clears the token, returns to sign-in |
| `FORBIDDEN` | Signed in, but the role does not allow it | shows the message |
| `NOT_FOUND` | No record with that id | shows the message |
| `VALIDATION` | Business rule failed, e.g. not enough stock | shows the message, keeps the form filled |
| `BUSY` | Another write holds the lock | retries automatically |
| `ERROR` | Anything unexpected | shows the message; the trace is in the script log |

`NETWORK`, `TIMEOUT` and `RATE_LIMIT` are produced by the client, not the
server. Those four — plus `BUSY` — are the only codes `api.js` retries.

---

## Authentication

A session token is a signed string, `payload.signature`, both base64url. The
payload holds email, role and expiry; the signature is HMAC-SHA256 with a key
generated at runtime and stored in Script Properties.

Send it as the `token` field on every call except the three public actions.

Tokens are **not** trusted on their own. Every request re-reads `User_Master`,
so deactivating a user takes effect on their next click, not when their token
expires.

### `ping` — public

Confirms the deployment is reachable and bound to a database.

```json
{ "action": "ping" }
```

```json
{ "ok": true, "data": {
  "service": "Oakcraft IMS API",
  "version": "0.1.0",
  "serverTime": "2026-12-08 18:40:12",
  "financialYear": "2026-27",
  "database": { "spreadsheetId": "…", "tabsExpected": 21, "tabsMissing": [], "ready": true }
} }
```

`tabsMissing` is how the app knows `setupDatabase()` has not been run. `doGet`
returns the same thing, so the URL can be opened in a browser to check it.

### `auth.requestOtp` — public

```json
{ "action": "auth.requestOtp", "payload": { "email": "someone@oakcraft.in" } }
```

```json
{ "ok": true, "data": { "sent": true, "expiresInMinutes": 10 } }
```

**The reply is identical whether or not the address is registered.** An
unregistered address simply gets no email. This is deliberate: the endpoint
cannot be used to find out who has an account.

The code itself is never written to the spreadsheet — `OTP_Log` holds a salted
HMAC of it.

### `auth.verifyOtp` — public

```json
{ "action": "auth.verifyOtp", "payload": { "email": "someone@oakcraft.in", "code": "418306" } }
```

```json
{ "ok": true, "data": {
  "token": "eyJ…",
  "expiresAt": "2026-12-15 18:40:12",
  "user": { "id": "USR-2026-27-000001", "name": "…", "email": "…", "role": "Admin", "permissions": ["…"] }
} }
```

Five wrong attempts burn the code. A used code cannot be used again.

### `auth.me` · `auth.logout`

`auth.me` returns the current user, re-read from the sheet. `auth.logout`
marks the session ended server-side; the client also forgets the token.

---

## `meta.bootstrap`

One call on load, instead of six. Returns the user, the company's details, the
configuration the screens need, and the small lists they populate dropdowns
from.

```json
{ "ok": true, "data": {
  "apiVersion": "0.1.0",
  "user":   { "id": "…", "name": "…", "role": "Admin", "permissions": ["…"] },
  "company":{ "name": "…", "gstin": "…", "state": "…", "stateCode": "…" },
  "config": { "financialYear": "2026-27", "valuationMethod": "WEIGHTED_AVERAGE",
              "allowNegativeStock": false, "defaultLocation": "MAIN", "pageSize": 50 },
  "lists":  { "movementTypes": [ { "code": "PURCHASE", "label": "Purchase", "direction": "IN" } ],
              "roles": ["Admin", "…"],
              "locations": [ { "id": "MAIN", "name": "Main Store" } ] },
  "serverTime": "2026-12-08 18:40:12"
} }
```

The frontend compares `apiVersion` with its own and warns on a mismatch, which
is the usual symptom of a stale browser cache after a backend deployment.

---

## Permissions

| Permission | Covers |
|---|---|
| `READ` | every list and view screen |
| `PURCHASE` | create and amend purchases |
| `SALES` | create and amend sales |
| `RETURNS` | purchase and sales returns |
| `PAYMENTS` | payments and receipts |
| `STOCK` | adjustments, transfers, snapshot rebuild |
| `MASTERS` | item, vendor, customer, location masters |
| `REPORTS` | reports and exports |
| `ADMIN` | users, settings, everything |

Checked on the server, in `handleAction_`, before the handler runs. The
frontend also hides what a role cannot use, which is courtesy, not security.

---

## Idempotency

Any action that writes may carry a key:

```json
{ "action": "purchase.create", "token": "…",
  "payload": { "idempotencyKey": "7f3c…", "…": "…" } }
```

`api.js` generates one per submission and reuses it across retries.

| Second call arrives | Result |
|---|---|
| while the first is still running | `BUSY`, retried |
| after the first succeeded | the **original** result, not a new record |
| after the first failed | runs again |

So Submit pressed twice, or a retry after the connection dropped, produces one
purchase and not two.

---

## Paging

List actions take `{ page, pageSize, search, sort }` and return:

```json
{ "rows": [ … ], "page": 1, "pageSize": 50, "total": 184, "pages": 4 }
```

Filtering and slicing happen on the server. A table never downloads the whole
tab to show fifty rows.

---

## Dates and money

- Dates in and out: `yyyy-MM-dd`. Anything else is normalised on write, and an
  unparseable date is rejected rather than guessed.
- Timestamps: `yyyy-MM-dd HH:mm:ss`, Asia/Kolkata.
- Money and quantities: plain numbers, never formatted strings. Formatting for
  display is the frontend's job (`ui.js`).

---

## Actions not yet registered

`ROUTES` in `backend/Api.gs` currently holds the six actions above. Masters,
purchase, sales, stock, returns, finance and reports are added there as each
module is built and tested. An unregistered action returns `UNKNOWN_ACTION`
rather than failing silently, so a half-deployed backend is obvious
immediately.
