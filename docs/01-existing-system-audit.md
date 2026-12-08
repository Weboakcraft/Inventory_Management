# 01 — Existing System Audit

Audit of the IMS that Oakcraft runs today, carried out on **8 December 2026**
before any of the new system was designed.

The existing application and its spreadsheet were opened and read. Nothing was
changed, and no test entry was submitted against production.

> This document describes **structure only**. Vendor names, item names, rates
> and stock figures are deliberately left out, because this repository is
> public.

---

## 1. What exists

**Application** — a Google Apps Script Web App, published on the `oakcraft.in`
domain, so only signed-in company accounts can open it.

**Database** — one Google Spreadsheet with seven tabs.

**Scale at the time of audit** — roughly 7,600 ledger rows, 244 distinct SKUs
and about 60 vendor names.

### Screens

| Screen | What it does |
|---|---|
| **Entry Form** | Session details (In/Out, Date, Type, Vendor, Material Received By) and a repeating SKU table with Quantity and Rate. One `Submit All Entries` button. |
| **Live Stock** | All SKUs with Total In, Total Out and Closing Stock, a coloured bar against max level, and a search box. |
| **Transactions** | Showed no records during the audit, although the ledger holds thousands of rows. Either a defect or it is scoped to the current session. Not confirmed, because that would have meant submitting a test entry into production. |

### Spreadsheet tabs

| Tab | Purpose | Columns |
|---|---|---|
| `Stock Ledger` | Every movement | SKU ID (Timestamp), SKU, In/Out, Date, Quantity, Price, Bill Number, Type, Vendor Name, Material Recv By, Given To, Entry Time |
| `IMS` | Aggregate per SKU | SKU, Total In, Total Out, Current Stock |
| `Item List` | Item settings | SKU Name, Item Name, Max Level, Min Level, Avg Daily Consumption, Lead Time, Safety Factor |
| `Vendor Sheet` | Vendor names | Vendor Names (one column) |
| `Login Users` | Access list | Name, Email, Active |
| `OTP Log` | Sign-in codes | Email, OTP, Expiry, Used |
| `item_ageing_details` | Ageing | Item Name, Available Stock, Last Purchase Date, Days |

---

## 2. How stock is calculated today

```
Current Stock = Total In − Total Out
```

grouped on the **item name as text**. There is no item id anywhere in the
system; every join is a string match.

---

## 3. The workflow today

- **IN** — material received from a vendor. Vendor, bill number and rate are
  captured.
- **OUT** — material issued to a fitter. The `Given To` column holds a person's
  name, `Price` is always 0 and `Vendor Name` is blank.

So the current system has **no sales**. "Out" means issuing stock to
production, not selling to a customer. This matters: the new system has to
carry both, as separate movement types, or the existing workflow breaks.

---

## 4. What must be kept

- Repeating multi-row SKU entry — operators are used to it and it is fast
- Email OTP sign-in
- Live stock with the coloured level indicator
- Item ageing
- Max and min level per item
- SKU search
- **Every one of the existing ledger rows**

---

## 5. Problems found

### Business gaps

1. **One vendor per session.** The headline requirement — several vendors in a
   single entry session — is not possible in the current design.
2. No sales module and no customer master.
3. No purchase return or sales return.
4. No payments, receipts, outstanding balances or party ledger.
5. No GST, discount or additional charges. The line total is quantity × rate.
6. No distinction between a cash purchase and an invoice purchase.
7. No invoice or document upload. Only a bill number is typed in.
8. No dashboard, no reports, no Excel or PDF export.

### Data quality

9. **The item name is the primary key.** One typo splits an item's stock in two,
   silently.
10. In `Item List`, SKU Name and Item Name hold the same value, so there is no
    real item code.
11. No category, unit of measurement, HSN code, GST rate or barcode.
12. The vendor list is a single column — no GSTIN, mobile or address. It also
    contains junk rows and entries that are not vendors at all.
13. Dates are stored as `dd/MM/yyyy` text, so date-range filtering is fragile.
14. OUT rows carry a rate of 0, so consumption value and cost of goods sold
    cannot be derived.

### Technical

15. `Avg Daily Consumption`, `Lead Time` and `Safety Factor` columns exist but
    are empty, so reorder logic cannot run.
16. No `Modified By`, `Modified At` or audit log. There is no way to find out
    who changed what.
17. No role-based access. `Login Users` has only Name, Email and Active.
18. The ledger is read in full. At 7,600 rows and growing, this gets slower
    every month.
19. No visible protection against a double submission.
20. The app is bound to the `oakcraft.in` domain path, so access is tied to the
    Google Workspace account rather than to the application's own user list.

---

## 6. What the audit could not establish

Stated plainly rather than guessed:

- Whether the Transactions screen is broken or simply session-scoped. Confirming
  it would have meant writing a test entry into production.
- Whether negative stock is blocked anywhere. No such check was visible from
  the screens, and it could not be tested safely.
- The Apps Script source of the current system was not read; the audit covers
  the user interface and the spreadsheet it writes to.

---

## 7. Conclusion

The current system is a solid single-purpose stock register. It is not a
purchase and sales system, and extending it in place would mean rebuilding
almost every part of it anyway.

The new system is therefore built on a **new spreadsheet**, alongside the
existing one. The old system keeps running untouched until the new one has been
accepted. Migration of the existing ledger is a separate, explicit step.
