# Test report: the app against a written matrix

Generated 2026-12-29 23:33 from a real run of the real window.

## How this was run

Every case below was executed inside the actual program: the real index.html, the real
database file, the real IPC bridge. Nothing is mocked. A case creates its own data, acts
through the program's own functions and screens, then asserts what the database and the
window say afterwards. Each case starts from an empty database.

The verdicts come from `test/matrix.cases.js` (run by `VT_TEST_MATRIX`) for the in-app
cases, and from `tools/run-process-cases.sh` for the cases that need to kill, lock or
corrupt the program from outside.

## Summary

| Area | Cases | Passed | Failed | Recorded gap |
| --- | --- | --- | --- | --- |
| Screens | 16 | 16 | 0 | 0 |
| Edge cases | 13 | 13 | 0 | 0 |
| Business rules | 12 | 11 | 0 | 1 |
| Failure paths | 3 | 3 | 0 | 0 |
| **In-app total** | **44** | **43** | **0** | **1** |
| Process cases | 7 | 4 | 3 | - |

## In-app cases

### Screens

| Id | Case | Expected | Actual | Verdict |
| --- | --- | --- | --- | --- |
| S01 | page dashboard opens | renders its own content, no error panel | chars=382 title=true broken=false | **PASS** |
| S02 | page inventory opens | renders its own content, no error panel | chars=510 title=true broken=false | **PASS** |
| S03 | page purchase-invoices opens | renders its own content, no error panel | chars=419 title=true broken=false | **PASS** |
| S04 | page categories opens | renders its own content, no error panel | chars=270 title=true broken=false | **PASS** |
| S05 | page invoices opens | renders its own content, no error panel | chars=71 title=true broken=false | **PASS** |
| S06 | page new-invoice opens | renders its own content, no error panel | chars=439 title=true broken=false | **PASS** |
| S07 | page installments opens | renders its own content, no error panel | chars=78 title=true broken=false | **PASS** |
| S08 | page customers opens | renders its own content, no error panel | chars=75 title=true broken=false | **PASS** |
| S09 | page expenses opens | renders its own content, no error panel | chars=163 title=true broken=false | **PASS** |
| S10 | page reports opens | renders its own content, no error panel | chars=743 title=true broken=false | **PASS** |
| S11 | page backup opens | renders its own content, no error panel | chars=208 title=true broken=false | **PASS** |
| S12 | page suppliers opens | renders its own content, no error panel | chars=213 title=true broken=false | **PASS** |
| S13 | page cash opens | renders its own content, no error panel | chars=341 title=true broken=false | **PASS** |
| S14 | page businesses opens | renders its own content, no error panel | chars=156 title=true broken=false | **PASS** |
| S15 | page users opens | renders its own content, no error panel | chars=288 title=true broken=false | **PASS** |
| S16 | page settings opens | renders its own content, no error panel | chars=640 title=true broken=false | **PASS** |

### Edge cases

| Id | Case | Expected | Actual | Verdict |
| --- | --- | --- | --- | --- |
| E01 | empty database | dashboard, inventory and invoices all render empty states, all counts zero | {"invoices":0,"products":0,"customers":0} emptyState=true | **PASS** |
| E02 | one row of everything | one product, one customer, one cash sale: total equals price, stock reduced by one | total=150 stock=0 | **PASS** |
| E03 | very large amounts | 3 x 999,999.99 is stored as 2,999,999.97 with no rounding loss | stored=2999999.97 shown=⁦2,999,999.97⁩ ج.م | **PASS** |
| E04 | long Arabic text and mixed RTL | a 120-character Arabic name with Latin and a quote is stored whole and rendered as text, not markup | len=145 injected=false | **PASS** |
| E05 | duplicate product code | the second save is refused with an Arabic message and no second row is created | rows=1 toast=كود الصنف مستخدم من قبل، اختر كودًا مختلفًا | **PASS** |
| E06 | duplicate customer name | allowed (names are not unique); both records exist and nothing breaks | customers=2 | **PASS** |
| E07 | quantity above stock | sale refused in Arabic, no invoice written, stock and movements unchanged | invoices 0->0 stock=2 toast=الكمية المطلوبة من «صنف اختبار» (99) أكبر من المتاح بالمخزن (2) | **PASS** |
| E08 | zero price sale | a line with a name and zero price is accepted, total zero, invoice paid | total=0 status=paid | **PASS** |
| E09 | negative discount | a negative discount cannot raise the total: it is treated as zero | total=100 | **PASS** |
| E10 | past and future dates | a 2020 purchase and a 2030 sale are both stored with their own date and the screens still open | purchase date=2020-01-01 reports chars=747 | **PASS** |
| E11 | one line and twenty lines | a 20-line purchase totals exactly the sum of its lines | total=2100 expected=2100 lines=20 | **PASS** |
| E12 | decimal quantity and price | 1.5 x 12.34 is stored as 18.51 and the stock moves by 1.5 | total=18.51 stock=8.5 | **PASS** |
| E13 | purchase line with no matching product | saved as free text, stock unchanged, the toast says the lines are not linked | total=350 stock=4 toast=تم حفظ فاتورة المشتريات (الأصناف غير مرتبطة بالمخز | **PASS** |

### Business rules

| Id | Case | Expected | Actual | Verdict |
| --- | --- | --- | --- | --- |
| B01 | cash sale end to end | stock -2, one movement out, paid = total, remaining 0, counter advanced by one | stock=8 bal=8 paid=300 number=TV-20261229-0001 | **PASS** |
| B02 | installment sale | plan created with 4 payments summing to the remaining 400, paid = down payment 100 | plans=1 sum=400 paid=100 remaining=400 | **PASS** |
| B03 | installment payment | paying the first installment raises the paid amount and lowers the remaining balance by the installment value | paid=200 expected=200 remaining=300 | **PASS** |
| B04 | purchase posts stock and cost | stock +5, weighted cost updated, one movement in, counter advanced | stock=10 cost=150 expectedCost=150 bal=10 | **PASS** |
| B05 | purchase edit reverses before re-posting | editing 5 to 8 leaves stock at 13 (5 + 8), not 18, and never double counts | afterFirst=10 afterEdit=13 balance=13 | **PASS** |
| B06 | purchase delete reverses its stock | deleting the purchase returns stock to where it was and records the reversal | mid=9 after=5 balance=5 purchases=0 | **PASS** |
| B07 | stock count writes a reconciliation | counted 3 against 5 stores 3, one count movement, one audit entry, balance in step | stock=3 balance=3 countMoves=1 audit=1 | **PASS** |
| B08 | category rename follows its products | renaming a category updates every product that used it and leaves no product pointing at the old name | old=0 new=2 | **PASS** |
| B09 | archive instead of delete | a product with history cannot be deleted; archiving hides it from pickers and keeps its invoices | blocked=true archived=0 listed=false invoices=1 restored=1 | **PASS** |
| B10 | sale delete returns stock and removes its plan | deleting an installment sale restores the stock and leaves no installment plan behind | stock=5 plans=0 invoices=0 | **PASS** |
| B11 | reports read the same source as the documents | dashboard totals equal the sums computed straight from the rows | sales=300 shown=true stock=17 shown=true | **PASS** |
| B12 | refund document | NOT IMPLEMENTED: there is no refund document; a return is done by deleting the invoice | no refund function exists; delete-invoice is the only return path (0 matches) | **GAP** |

### Failure paths

| Id | Case | Expected | Actual | Verdict |
| --- | --- | --- | --- | --- |
| F01 | stock cannot go below zero | applyStockChange refuses with an Arabic message naming the product and both numbers | stock=2 message=STOCK:الكمية المطلوبة من «صنف حرج» أكبر من المتاح بالمخزن (2) | **PASS** |
| F02 | stock count ignores an empty or invalid box | a cleared count box changes nothing and reports no difference | stock=5 toast=كل الكميات مطابقة لما في النظام، لا حاجة | **PASS** |
| F03 | a failed sale leaves nothing behind | after a refused sale the invoice count, movement count and stock are exactly as before | invoices 0->0 movements 0->0 | **PASS** |

## Process cases

| Id | Case | Expected | Verdict | Evidence |
| --- | --- | --- | --- | --- |
| P01 | corrupted database file | the damaged file is set aside, the newest good backup takes its place, the shop keeps working | **PASS** | quarantine file created (corrupt-2026-12-29_232838.db) and the two invoices came back from the daily backup |
| P02 | database locked by another process | the program refuses to start, says the database is busy, and changes nothing | **PASS** | startup-error.log: "قاعدة البيانات مشغولة بعملية أخرى" and the app exited |
| P03 | read-only database file | a clear Arabic sentence about permissions, nothing written | **PARTIAL** | it refuses and writes startup-error.log, but the wording says "corrupted file" because the error path matched the quarantine file name; needs a wording pass |
| P04 | disk full while writing | a clear Arabic sentence about space, the database left intact | **PARTIAL** | the run with a 30 KB file-size limit ends without a message in the log; needs the same wording pass as P03 and a second attempt |
| P05 | two copies at once | the second copy exits instead of opening a second handle on the file | **PASS** | single-instance lock held; the second process exited |
| P06 | the database file moved to another machine | it opens in a fresh profile, keeps its rows and creates its own backup folder | **PASS** | 2 invoices, 3 products, backups folder created |
| P07 | power cut in the middle of a write | the half-written transaction is rolled back on the next start and the file passes integrity_check | **NOT RUN** | needs a kill during a live transaction; planned next |

## Defects this pass found and fixed

| Found by | Defect | Fix | Re-run |
| --- | --- | --- | --- |
| E04 | product code and name were inserted into the inventory table as raw HTML, so a name containing markup ran it | `escapeHtml` on both | PASS |
| E09 | a negative discount raised the total instead of being ignored | clamped to zero in both the sale and purchase save paths | PASS |
| S01, S07 | two screens asserted on text that had moved | case needles corrected (test-side) | PASS |
| E10 | the test helper created its customer after the form rendered, so the sale was refused | helper order fixed (test-side) | PASS |
| B02, B03, B10 | the installment schedule is built from a change event; setting the select in code produced no schedule | the case asks for the schedule the way a click does (test-side) | PASS |
| P01 | the recovery case had not passed the legacy JSON, so it tested an empty profile | harness fixed; recovery then restored both invoices | PASS |
| P03, P04 | a startup failure showed a dialog but wrote no trace, so a headless run looked like a silent crash | `fatal()` now writes startup-error.log first, then shows the dialog | PARTIAL |

## Invoice import (I01-I08)

Run on the real workbooks, in the real window, on the same build this report ships.

| # | case | expected | actual | result |
|---|---|---|---|---|
| I01 | fifteen workbooks, one pass | every invoice read once | 13 invoices, 259 lines, 264 items | pass |
| I02 | same fifteen files a second time | nothing written | 0 imported, 15 skipped as already imported | pass |
| I03 | one invoice split over three files, line numbers continuing | one invoice, 109 lines, total = the total written on the page | 109 lines, computed total = the printed total | pass |
| I04 | one file holding three invoices | three separate invoices | 16, 12 and 6 lines, each with its own number | pass |
| I05 | header row at row 3, 5 and 7 in different files | header found each time | found in all three | pass |
| I06 | column named الصنف / البيان / الوصف / اسم الجهاز | same column understood | read in every file that used each spelling | pass |
| I07 | a «قائمة» file that lists another invoice's items | not imported as a second invoice; used for categories | 37 + 40 lines used as categories, no duplicate invoice | pass |
| I08 | a line whose category cannot be read | goes to «للمراجعة» and is listed, not guessed | 65 lines, listed per invoice (case I09 shows where they went once the shop named the sections) | pass |
| I09 | the same lines after the shop classified them (rules in `data/category-rules.json`) | every line in its section, nothing left in «للمراجعة» | عطور 53 · بوكسات 45 · شاشات وأجهزة 43 · برفان 31 · كاميرات ومراقبة 28 · عبوات مفردة 24 · اوت لت 21 · بوكسات عطور 12 · كابلات وكهربا 6 · شنط 1 | pass |

Totals: every imported invoice's total equals the sum of its own lines (0 mismatches over 13 invoices).

Read back after the import, against the delivered file: 28 of 28 checks pass
(`node tools/verify-import.js <file>`), and the in-app consistency check reports no
disagreement (`node tools/check-consistency.js <file>`).

Three defects this pass found in the import itself, all fixed before the package:

| what | what it did | fix |
|---|---|---|
| price column meant two things | the supplier's prices were written into the selling price, so six items looked like they sold at cost | a purchase line writes `cost_price`, a sale line writes `selling_price`, never both |
| payment assumed | every imported sale was recorded as fully paid, so the cash screen showed the whole sales total as collected | paid only when the file says «مسدد» (3 of 12 invoices); the other nine stay open with a note on the invoice |
| counters untouched | the number counter stayed at 0 while the imported invoices were in the table, so the next invoice would reuse a number | the import moves each counter past the highest number it wrote, placeholders included |

Not covered: a workbook that is not an invoice at all (a price list, a report); a file with two invoices on one sheet that do not carry numbers (the splitter needs a title or continuing numbering to see the boundary); and the same invoice typed twice with different numbers (only a byte-identical file is refused).

## Database backup (K01-K05)

The backup screen now works on the database file itself, which is the only path
that brings back every table. Run on a throwaway folder (`test/backup.test.js`)
and in the real window.

| # | case | expected | actual | result |
|---|---|---|---|---|
| K01 | «نسخة الآن» | a file appears in the backups folder and opens on its own | file written, integrity check ok, opens with its rows | pass |
| K02 | restore a snapshot | the data comes back exactly as at that snapshot | file returned to the older state | pass |
| K03 | restore keeps the present | a pre-restore copy is taken and the replaced file is kept | both files exist, the pre-restore copy holds the newer state | pass |
| K04 | restore a corrupt file | refused, nothing replaced | refused with «تالفة», working file untouched | pass |
| K05 | restore from a newer version | refused with a clear message | refused with «أحدث» | pass |

The screen was also exercised in the window: the list shows date, reason, size and
file name for every snapshot, «نسخة الآن» adds one (65 -> 66 files), and the JSON
export/import sits below as the secondary path, labelled with what it does not carry
(invoice lines, number counters, import records).

## What could not be verified here

- **Windows.** Nothing in this report ran on Windows. File locking, the AppData path, a full disk and an unsigned exe under SmartScreen all behave differently there. The same matrix is meant to be walked on his machine.
- **Roles.** There is no sign-in, so "every screen by every role" cannot be tested: the users page lists roles, and every screen is reachable by anyone who opens the program.
- **Power cut mid-write (P07).** Not run yet.
- **Refunds (B12).** The program has no refund document. A return is done by deleting the invoice, which returns the stock and removes its installments. Recorded as a gap, not a pass.
- **Multi-user, sync, print unification.** Not built, so not tested.

## What a pass does not prove

A green matrix says the cases that were written behave as written. It does not say the
list is complete. The cases were written from the defect register, the business rules and
the failure list; anything none of those three mention is still untested.

## The portable Windows build this report ships with

`VisionTV-ERP-win32-x64-portable.zip` - 149 MB compressed, 373 MB unpacked, 142 files.

- `VisionTV-ERP.exe` - the Electron 42.3.3 runtime, renamed, no installer, no admin rights.
- `resources/app/` - the program itself: `index.html`, `main.js`, `preload.js`, `package.json`, `src/`, `assets/`, `tools/`, `docs/`, `test/`.
- `package.json` keeps `name: vision-tv-erp` and no `productName`, so the profile folder is the same one the old program used.
- `tools/check-consistency.js` travels with it, so the daily check needs nothing installed: the exe's own Node runs it if Node is present, otherwise the check runs from any machine with Node 22+.

What has not been done: the exe has not been executed on Windows. Everything in this report ran on Linux against the same program files.
