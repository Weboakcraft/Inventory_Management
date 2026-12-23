# 03 — Database Schema

24 tabs in one Google Spreadsheet. `backend/Schema.gs` is the authoritative
definition; this page explains the thinking behind it.

`setupDatabase()` creates every tab with its header row and **nothing else**.
No sample rows, no example vendors, no demo items.

---

## Rules

1. **Every record has its own id.** Row numbers are never identifiers. A row can
   move, be sorted or be copied and the record keeps its identity.
2. **Columns are read by header name.** Rearranging columns in the sheet breaks
   nothing.
3. **Headers are separate from details.** One purchase header, many detail
   lines.
4. **`Stock_Ledger` is the only truth for stock.** No screen computes a quantity
   on its own.
5. **`Stock_Snapshot` is a cache.** Delete it and rebuild it; nothing is lost.
6. **Nothing is deleted.** A mistake is corrected with a reversal, so history
   stays intact.
7. **Every quantity is traceable.** Each ledger row names the document that
   caused it.

### Id format

`PREFIX-FY-NNNNNN` — for example `PUR-2026-27-000041`.

Counters live in Script Properties and are incremented inside a lock, so two
simultaneous submissions can never be given the same number.

---

## Tabs

### System and masters

| Tab | Key | Holds |
|---|---|---|
| `Settings` | Key | Company details, valuation method, limits |
| `User_Master` | User ID | Who may sign in, their role, and the inventory modules they hold (`Modules`: `RAW`, `FG`, or both) |
| `OTP_Log` | OTP ID | Sign-in codes. The code itself is **never stored**, only a salted hash |
| `Locations` | Location ID | Stores and godowns |
| `Item_Master` | Item ID | Item code, SKU, `Item Type` (which department owns it), category, UOM, HSN, GST rate, min/max/reorder, opening stock |
| `Vendor_Master` | Vendor ID | Contact, address, GSTIN, state code, opening balance, terms |
| `Customer_Master` | Customer ID | As vendors, plus credit limit and shipping address |

### Transactions

| Tab | Key | Holds |
|---|---|---|
| `Purchase_Header` | Purchase ID | One per vendor invoice: type, totals, tax, payment status, invoice file |
| `Purchase_Details` | Line ID | One per item line |
| `Sales_Header` | Sales ID | One per customer invoice |
| `Sales_Details` | Line ID | One per item line |
| `Purchase_Return_Header` / `_Details` | Return ID / Line ID | Debit notes |
| `Sales_Return_Header` / `_Details` | Return ID / Line ID | Credit notes. Each line carries a **Condition**, so damaged goods are not put back into usable stock |

A multi-vendor submission writes several headers that all share one
**`Batch ID`**, so the whole session can be found, reviewed or reversed together.

### Stock

| Tab | Key | Holds |
|---|---|---|
| `Stock_Ledger` | Ledger ID | Every movement, once, with its source document |
| `Stock_Snapshot` | Item ID | Derived totals, for fast screens |
| `Stock_Adjustments` | Adjustment ID | Damage, loss, found, correction |
| `Stock_Transfers` | Transfer ID | Movement between locations |

### Finance

| Tab | Key | Holds |
|---|---|---|
| `Payments` | Payment ID | Money paid to vendors |
| `Receipts` | Receipt ID | Money received from customers |

Transaction value and money actually moved are kept apart. An unpaid invoice is
not a payment.

### Logs

| Tab | Key | Holds |
|---|---|---|
| `Documents` | Doc ID | Drive file id and URL for every attachment, by financial year |
| `Audit_Log` | Log ID | Who did what, with before and after |
| `Idempotency_Keys` | Key | Guards against the same submission being saved twice |

---

## Stock_Ledger in detail

The most important tab in the system.

| Column | Why it exists |
|---|---|
| `Ledger ID` | Identity |
| `Txn Date` | The business date, as `yyyy-MM-dd` so it sorts correctly |
| `Entry Time` | When it was actually recorded. These two differ, and both matter |
| `Item ID` + `Item Code` + `Item Name` | Id is the join. The other two are a readable snapshot at the time of entry |
| `Movement Type` | Purchase, Sales, Issue to Production, Adjustment, and so on |
| `Direction` | IN or OUT, derived from the type and never set by hand |
| `Quantity`, `Rate`, `Value` | Rate is captured on **every** movement, including issues, so consumption can be valued |
| `Location ID` | Which store |
| `Party Type` / `Party ID` / `Party Name` | Vendor or customer |
| `Issued To` | The person, for issues to production |
| `Source Doc Type` / `Source Doc ID` / `Source Line ID` | The trail back to the document |
| `Batch ID` | The submission this belonged to |
| `Status` / `Reversal Of` | Active or Reversed, and what it reverses |
| `Created By` / `Created At` | Accountability |

### Movement types

| Type | Direction |
|---|---|
| Opening | IN |
| Purchase | IN |
| Sales Return | IN |
| Production Receipt | IN |
| Adjustment In | IN |
| Transfer In | IN |
| Sales | OUT |
| Purchase Return | OUT |
| Issue to Production | OUT |
| Adjustment Out | OUT |
| Transfer Out | OUT |
| Damage | OUT |

Both *Issue to Production* and *Sales* exist. The current system only has the
first; the new one carries both, so today's workflow keeps working while sales
is added alongside it.

### The formula

```
Closing Stock = Opening + Stock In − Stock Out + Adjustments
```

Cancelled and reversed rows are excluded. `Available = Current − Reserved`.

---

## Fixes this schema makes to the old one

| Old problem | Fix |
|---|---|
| Item name as the key | `Item ID`, generated and immutable |
| No item code, UOM, HSN, GST | Columns in `Item_Master` |
| Vendor list is one column | Full `Vendor_Master` with GSTIN and state code |
| Dates as `dd/MM/yyyy` text | `yyyy-MM-dd` everywhere, normalised on write |
| Issue rows priced at 0 | Rate captured on every movement |
| No audit | `Audit_Log`, plus Created/Modified By and At |
| No roles | `Role` in `User_Master`, enforced server-side |
| One pile of stock for three departments | `Item Type` in `Item_Master` plus `Modules` in `User_Master`: every item-shaped read and write is filtered by the module the caller holds |
| Whole ledger read every time | `Stock_Snapshot` cache and server-side paging |
| Double submission possible | `Idempotency_Keys` |
| One vendor per session | `Batch ID` across many headers |

---

## Changing the schema later

Add the column to `backend/Schema.gs`, then run `setupDatabase()` again. It
appends the new column and leaves every existing column and row untouched. It
never deletes anything, so a removed column has to be dropped by hand — on
purpose.
