# Data rules the program now enforces

These are the rules the shop depends on. They are written down because they are
the difference between a program that looks right and one a client can rely on.

## A write lands whole or not at all

Every operation that touches more than one table runs inside one transaction:
a sale (invoice, stock, movement, warehouse balance, installments), a purchase
(invoice, stock, weighted cost, movement, balance), deleting either, renaming a
category across its products, adding a user with its business link, restoring a
backup. If any step fails, nothing is written and the previous data is intact.

A restore from a JSON backup takes a full copy of the database file first, then
clears and writes inside one transaction. A failure leaves the old data exactly
as it was.

## Stock has one path

Every change to a quantity goes through `applyStockChange`, which updates the
product card, the warehouse balance and the movement ledger together, and
refuses to take a quantity below zero. Sales, sale deletions, purchases,
purchase deletions, manual edits and opening balances all use it, so the three
places that hold a quantity can never disagree.

A purchase posts stock only for lines whose code or name matches a product;
free-text lines change nothing and the toast says so.

## Numbers come from the counter

Document numbers come from the `counters` table, per business and document type,
read and advanced inside the same transaction as the document. They are never
derived from a row id or a row count, which jump after a deletion and repeat
after a gap.

## Nothing that history points at is deleted

| Record | Rule |
| --- | --- |
| Product with invoices, purchases or stock movements | hard delete blocked; archive instead (leaves pickers and new documents, keeps history) |
| Product with no history | deleted after a confirmation |
| Category with products | delete blocked; move the products first |
| Customer with invoices or installment plans | delete blocked |
| Invoice | deleted together with its installments, and its stock is returned through the stock path |

Archived products still hold their quantity on the books, and the inventory page
shows them with a chip and a restore button behind a filter.

## Failures speak Arabic

Disk full, locked file, read-only file, corrupted file, duplicate code and a
schema mismatch each map to a plain Arabic sentence. Any unhandled failure
raises a toast instead of disappearing into the console.

## The checker

`node tools/check-consistency.js <database file>` reads any database and reports
where a number disagrees with the rows behind it. Exit code 0 means the file
agrees with itself. Run it before a demo and after any migration.
