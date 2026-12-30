# The audit checked against the real source

The audit he pasted was treated as a description of the program, not as instructions. These are the
differences found after reading `index.html` (4,384 lines), `main.js`, `preload.js` and `package.json`.

## Confirmed as described

| Id | What the code actually does |
|----|------------------------------|
| A3 | `initPurchaseInvoiceCounter()` sets the counter from `purchase_invoices.length`, so deleting the newest invoice reuses its number. The number also carries the date (`PUR-YYYYMMDD-NNNN`), so a count of all invoices can never be the right sequence for a day. |
| A4 | `savePurchaseInvoice()` writes only to `purchase_invoices`. No inventory write, no `stock_movements` row, no cost update, no report effect. |
| A10 | The payment select offers `cash` and `installment` only. The `partial` branch in `saveInvoice`, `readInvoiceDownPaymentInput` and `onPaymentMethodChange` can never run. |
| A11 | `savePurchaseInvoice` clamps with `Math.max(0, total - paidAmount)` and shows no message, so an over-payment silently becomes a zero balance. |
| B3 | `pptxgenjs` is a dependency and appears nowhere in the 4,384 lines. |
| B5 | `printProductBarcodeTag(id)` exists and no button calls it. |
| B6 | `handleExcelImportFile` exists with no visible input and only lists the sheet names in a modal. |
| B7 | `initInventoryEvents()` and `updateBackupInfo()` are empty functions. |
| B8 | `default-data.json` is never read; the seed lives in `loadSeedData()`. |
| B9 | The report builds a `<script id="chart-data" type="application/json">` string and reads it back. |
| A14 | `escapeHtml` exists (SEC-002) but is applied unevenly; product names, customer names and notes are inserted raw in several renderers. |
| A15 | `hideGlobalSearch()` exists but nothing binds it to a click outside the list. |

## Worse than the audit says

**A2 — deleting a middle row of a purchase invoice.** `removePurchaseInvoiceRow(idx)` removes the row
and renumbers only the visible cell text. `calcPurchaseInvoiceTotals()` and
`collectPurchaseInvoiceItems()` then walk the remaining rows by **DOM position** and read inputs by
**id built from that position** (`pi-item-qty-<idx>`). Delete the second of three rows and:

- the loop reads `pi-item-qty-0` (gone) and `pi-item-qty-1` (the row that is now in position 0),
  so the last row is silently dropped from the total and from the saved items;
- adding a row afterwards computes `idx = rows.length`, which reuses an id that already exists, so two
  rows share the same input ids and `getElementById` always returns the first.

The audit described this as values being lost in the totals. The saved invoice can lose a whole line.

## Not what the audit says

**A5 — duplicate sheet names in the purchase export.** `main.js` already sanitises sheet names
(`sanitizeExcelSheetName`) and makes them unique before `book_append_sheet`. The remaining problem is
narrower: the renderer's own purchase export calls `XLSX.utils.book_append_sheet(wb, ws, sheetName)`
with a raw name and then `XLSX.writeFile(..., { cellStyles: true })`, and the free build ignores
`cellStyles`. So it is a formatting loss and a *possible* name clash inside one workbook, not the
system-wide duplicate the audit describes.

**A12 — "undefined" in the search.** The search is not the cause. `saveProduct()` never writes
`screenSize` at all, while the inventory row, the search row and the export all print
`p.screenSize` ("المقاس: … بوصة"). Every product created through the form shows `undefined` there, in
the inventory, in the search and in the export alike. Fixing the search would have hidden the cause.

**B1 — "seven IPC channels exposed and never called".** `preload.js` exposes nine channels and
`main.js` implements them. The renderer calls one of them (`exportExcelWorkbook`). So the channels are
not dead code in the main process: the backup page simply never calls them, which is a wiring gap, not
unused code. The new build keeps them wired to real actions.

## Things the audit did not mention, found in the code

1. **`screenSize` was dropped from the v4 index list** while the UI still reads the field. Data that
   predates the change still has it; new products never get it.
2. **`repairInvoiceBalances()` runs at every start** and rewrites installment balances, which means the
   program already patches its own data on boot without telling anyone.
3. **`importAllData()` clears nine tables before it writes**, and `restore-backup-from-disk` returns the
   JSON for that path. A restore that fails halfway leaves the shop with empty tables and no rollback.
4. **`_seedLoaded`** guards the seed, and `importAllData` sets it, so the two paths already interfere.
5. **The window title and the package name disagree**: `package.json` says `vision-tv-erp` 2.6.0, the
   window says "نظام إدارة الأعمال والمشتريات | ERP", and the backup metadata says "Furniture ERP
   Auto-Backup".
6. **`db.version(4)` is declared twice in effect** (the store list is repeated from v3), so every
   upgrade rewrites the whole schema declaration by hand. Any mismatch silently drops an index.

## What this changed in the plan

- The purchase row handling is not "fix the index": rows get stable ids, and reading and totalling walk
  the DOM nodes, never a position-derived id.
- The duplicate-name fix is "one export path", not "sanitise names in two places".
- The screen size becomes a real column with a form field, not a display fix.
- The restore path gets the snapshot-and-verify rule described in the plan, because the current one
  clears before it writes.
