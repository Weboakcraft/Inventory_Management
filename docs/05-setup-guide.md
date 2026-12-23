# 05 — Setup Guide

From nothing to a working sign-in. About twenty minutes.

Nothing here touches the existing production system. A new spreadsheet, a new
script, a separate site.

---

## 1. Create the spreadsheet

Open [sheets.new](https://sheets.new). Name it something like
**Oakcraft IMS — Database**.

Leave it empty. The script builds every tab.

Keep it in a Drive folder the right people can reach. Whoever can open this
file can read all the business data in it, so share it narrowly — the
application's own user list is what controls access to the *app*, not to the
spreadsheet.

---

## 2. Paste the backend

In the spreadsheet: **Extensions → Apps Script**.

Delete the sample `myFunction` in `Code.gs`. Then, for each file in
`backend/`, use the **+** beside *Files* → **Script**, name it exactly as the
file is named without the extension, and paste the contents:

| Create a script named | Paste from |
|---|---|
| `Schema` | `backend/Schema.gs` |
| `Config` | `backend/Config.gs` |
| `Util` | `backend/Util.gs` |
| `Db` | `backend/Db.gs` |
| `Auth` | `backend/Auth.gs` |
| `Users` | `backend/Users.gs` |
| `Stock` | `backend/Stock.gs` |
| `Setup` | `backend/Setup.gs` |
| `Masters` | `backend/Masters.gs` |
| `Purchase` | `backend/Purchase.gs` |
| `Sales` | `backend/Sales.gs` |
| `Returns` | `backend/Returns.gs` |
| `Payments` | `backend/Payments.gs` |
| `Reports` | `backend/Reports.gs` |
| `Documents` | `backend/Documents.gs` |
| `StockApi` | `backend/StockApi.gs` |
| `Api` | `backend/Api.gs` |
| `Import` | `backend/Import.gs` |

One file also works: paste all eighteen, in that order, into `Code.gs`. Apps
Script loads everything before it runs anything, so the split is for your
reading comfort, not for the runtime.

Then the manifest: the gear icon (**Project Settings**) → tick **Show
`appsscript.json` manifest file in editor**. Go back to the editor, open
`appsscript.json`, and replace all of it with `backend/appsscript.json`.

Save (**Ctrl+S**).

---

## 3. Build the database

In the editor, choose **Setup.gs**, pick `setupDatabase` from the function
dropdown, and press **Run**.

Google may ask for permission the first time:

1. **Review permissions** → choose your account
2. "Google hasn't verified this app" → **Advanced** → **Go to … (unsafe)**

This warning appears because the script is yours and unpublished, not because
anything is wrong. Grant it.

What it asks for, and why:

| Permission | Why |
|---|---|
| this spreadsheet | it is the database |
| send email as you | the sign-in codes |
| files it creates in Drive | invoice uploads |
| run as a web app | the API |

Check the execution log. It should list every tab it created and then end with
`Execution completed`:

```
Created: Settings, User_Master, OTP_Log, Locations, Item_Master, Vendor_Master,
Customer_Master, Purchase_Header, Purchase_Details, Sales_Header, Sales_Details,
Purchase_Return_Header, Purchase_Return_Details, Sales_Return_Header,
Sales_Return_Details, Stock_Ledger, Stock_Snapshot, Stock_Adjustments,
Stock_Transfers, Payments, Receipts, Documents, Audit_Log, Idempotency_Keys

Columns added: none
Already correct: 0 tabs
```

Go back to the spreadsheet. 24 tabs, each with a dark header row, frozen, and
**no data rows**. `Settings` and `Locations` are the only exceptions — they
hold configuration, not business data.

The default `Sheet1` is removed, but only if it is still completely empty and
at least one other tab exists. Nothing else is ever deleted.

> Safe to re-run. `setupDatabase()` adds what is missing and never deletes a
> tab with anything in it, clears a row or rewrites a header. Run it again
> after any upgrade that adds a column.

---

## 4. Add yourself as the first admin

Nobody can sign in yet, because `User_Master` is empty — and that is on
purpose: the app creates no default account and no default password.

Open `Setup.gs` and edit the two constants near the bottom:

```js
function addFirstAdmin() {
  var NAME  = 'Your Name';
  var EMAIL = 'you@oakcraft.in';
```

Save, select `addFirstAdmin`, **Run**. The log confirms the row.

Now **blank those two values again and save**. They are not secret, but there
is no reason to leave a live email address sitting in the script.

Everyone else is added from inside the app once you are signed in.

---

## 5. Fill in your company details

Open the `Settings` tab and fill the `Value` column:

| Key | Example |
|---|---|
| `COMPANY_NAME` | Oakcraft Furniture |
| `COMPANY_ADDRESS` | your full address |
| `COMPANY_GSTIN` | your GSTIN |
| `COMPANY_STATE` | your state |
| `COMPANY_STATE_CODE` | the numeric code — this decides CGST+SGST versus IGST |
| `VALUATION_METHOD` | `WEIGHTED_AVERAGE` or `FIFO` |
| `ALLOW_NEGATIVE_STOCK` | `FALSE` — recommended |

Leave the rest at their defaults. Two of them decide how signing in feels:

| Key | Default | What it does |
|---|---|---|
| `OTP_DIGITS` | `4` | digits in the emailed code, 4 to 8 |
| `SESSION_HOURS` | `48` | how long a sign-in lasts before the code is needed again |

A 4 digit code is 10,000 possibilities, not a million. What keeps it safe is
`OTP_MAX_ATTEMPTS` (5 wrong tries and the code is burnt) and
`OTP_VALIDITY_MINUTES` (10). Raise `OTP_DIGITS` if you ever loosen either.

---

## 6. Deploy the API

**Deploy → New deployment** → gear icon → **Web app**.

| Field | Value |
|---|---|
| Description | `IMS API v0.1.0` |
| Execute as | **Me** |
| Who has access | **Anyone** |

**Deploy**, then copy the **Web app URL**. It ends in `/exec`.

### "Anyone" — is that safe?

Yes, and it is required. "Anyone" means anyone may *call* the URL. It does not
mean anyone may *use* the system. Every action except `ping`,
`auth.requestOtp` and `auth.verifyOtp` needs a valid signed session token
belonging to an active user in `User_Master`.

The alternative, "Anyone with a Google Account", makes Apps Script answer with
an HTML sign-in page instead of JSON, which breaks every request from the site.

**Execute as Me** is what lets the script reach your spreadsheet. Users never
get access to the sheet itself.

Check it quickly: open the `/exec` URL in a browser. You should see JSON with
`"ready": true` inside `data.database`. If you see an HTML page, the access
setting is wrong.

---

## 7. Point the frontend at it

In this repository, edit one line in `frontend/js/config.js`:

```js
API_URL: 'https://script.google.com/macros/s/AKfy…/exec',
```

This is the only file that changes per deployment. Commit it.

The `/exec` URL is not a secret — it is in the public JavaScript by necessity,
which is exactly why every permission is checked on the server.

---

## 8. Publish the site

In the repository on GitHub: **Settings → Pages** → **Source: Deploy from a
branch** → branch **`gh-pages`**, folder **`/ (root)`** → **Save**.

That is the only setting to change. `.github/workflows/pages.yml` does the rest:
on every push to `main` that touches `frontend/`, it copies that folder onto the
`gh-pages` branch, and Pages serves it.

The `gh-pages` branch is written by the workflow. Never edit it by hand — the
next deployment overwrites it completely.

> **Why a separate branch?** A branch source can only serve the repository root
> or `/docs`; there is no `/frontend` option, and serving the root would publish
> `backend/` and `docs/` as well. The obvious alternative,
> `actions/deploy-pages`, fails on this repository — it still queries the older
> artifact API and reports *"No artifacts named github-pages were found"* even
> though the upload succeeded. Pushing a branch has no such moving part.

The first run takes a minute or two. The URL appears on the same page, and
under **Actions** you can watch the run.

Open it. You should get the sign-in screen, enter your email, receive a code by
email, and land on the dashboard. How many digits the code has is whatever
`OTP_DIGITS` says, and the screen draws exactly that many boxes because the
backend tells it the number.

---

## When something goes wrong

| What you see | Cause | Fix |
|---|---|---|
| "Backend not connected" | `API_URL` still empty | step 7 |
| "Redeploy the Web App with access set to Anyone" | Apps Script returned its sign-in page | step 6, access setting |
| "Database is not set up" / `tabsMissing` not empty | `setupDatabase()` not run, or run on the wrong spreadsheet | step 3 |
| Code never arrives | `addFirstAdmin()` not run, or the address differs; check spam | step 4 |
| "Your session has ended" straight after signing in | `Status` in `User_Master` is not `Active` | fix the cell |
| Everything worked, now nothing does | backend redeployed, browser holding old JavaScript | hard reload; the app warns on a version mismatch |
| Nothing loads on one network only | that network's DNS cannot resolve `script.googleusercontent.com`, where Apps Script serves its responses | try another network, or set the device's DNS to `8.8.8.8` |

Script errors with full traces: **Executions** in the Apps Script editor.

---

## After a code change

**Backend** — paste the changed file, save, then **Deploy → Manage
deployments → edit → Version: New version → Deploy**. Saving alone does not
update the live URL; this is the single most common mistake.

Keep the same deployment so the `/exec` URL never changes.

**Frontend** — commit to `main`. The Pages workflow redeploys on its own.

**A new column** — add it in `backend/Schema.gs`, deploy, then run
`setupDatabase()` once more.

---

## What is never committed

Not in this repository, by design:

- the spreadsheet id, and the spreadsheet
- the `AUTH_SECRET` signing key — generated at runtime, kept in Script
  Properties
- vendor names, customer details, rates, stock figures
- uploaded invoices

The repository is public. It holds code and documentation only.
