# Windows pilot: one week in the shop

The pilot is a deliverable, not a smoke test. Its job is to prove the program on
the machine and the data it will actually live with, and to hand over a stock
figure that is true on day one.

## What the build is

- A portable Windows x64 folder (electron-packager, no installer, no admin
  rights needed). He unzips it beside the old program; the old folder is never
  written to.
- `package.json` keeps `name: vision-tv-erp` and no `productName`, so the profile
  folder is the same `%APPDATA%\vision-tv-erp` the old program used. The new
  program writes only `data\visiontv.db`, `data\backups\` and `data\imported\`
  inside it and never opens the old IndexedDB.
- If the program ever runs under a different profile name, it says so on start
  instead of opening an empty database silently.

## What is needed from his machine

1. **The profile folder name, verbatim.** Windows key → `%APPDATA%` → Enter →
   screenshot the folder list. I need the exact folder the old program uses so
   the new build points at the same one.
2. **A fresh JSON export from the old program, taken on that machine on the day
   of the pilot**, and a copy of it kept somewhere off the machine (email to
   himself, a USB stick, or a phone). The export from 19:35 tonight is a sample;
   the pilot needs the one taken at handover.
3. **Windows version and architecture** (10 or 11, x64), the screen resolution,
   and whether the shop PC is the machine he builds on.
4. **Antivirus and SmartScreen behaviour.** An unsigned portable exe can be
   blocked or quarantined on first run. I need to know what the machine does
   with it, and whether he can add an exclusion.
5. **Whether the old program keeps running during the week.** This is the one
   decision that changes the whole plan:
   - *real run* (recommended): the old program is frozen on day 0 and every
     document goes into the new one. One system of record, and the stock figure
     stays true.
   - *shadow run*: both programs run. Then the new one is a viewer, its stock
     drifts by design, and the week proves the interface but not the numbers.
6. **The printer**, if he prints invoices, and one sample printed invoice from
   the old program to compare against.
7. **Who uses it and when**, so the daily check lands before the shop closes.

## Day 0: setup, before the shop opens

1. Export the JSON from the old program. Copy it off the machine. Confirm the
   copy opens as a text file on another device.
2. Unzip the new build into its own folder, e.g. `D:\VisionTV-ERP-new`.
3. Start it once. It opens empty; the notice banner says the previous data has
   not been imported yet.
4. Restore the JSON from صفحة النسخ الاحتياطي. Confirm on the dashboard: two
   invoices, three products, the store name.
5. **Physical stock count** for every product, entered in جرد المخزون. The
   difference is written as a recorded reconciliation movement.
6. Print one invoice and one purchase invoice; compare with the old printout.
7. Run the consistency check (below) and keep the output as the day-0 baseline.

## Every day

**Before opening**

- Start the program. No red error, and the notice banner is empty or understood.
- Check `data\backups\` holds today's file (name carries the date).
- Run the consistency check on `data\visiontv.db`. It must print
  `no disagreements`. Any finding is a stop-and-record, not a retry.

**During the day**

- Every sale, purchase, customer, installment and expense goes into the new
  program as it happens. Paper first, then the program, same day.
- Anything that behaves oddly: screenshot, note the document number, keep the
  paper.

**At close**

- Run the consistency check again.
- Verify the backup: open the newest file in `data\backups\` with the
  verify tool, or restore it into a scratch folder and confirm the counts.
- Compare three documents against their paper: a sale, a purchase, an expense.
  Totals, customer, stock movement.
- Write one line in the log: date, documents entered, check result, anything odd.

## Pass criteria for the week

- Seven days with zero consistency findings.
- Zero documents entered twice or lost.
- Every backup opens and its counts match the live database.
- Stock matches a second physical count taken on day 7.
- Every screen he uses daily was exercised at least once: sale (cash and
  installment), purchase, customer, installment payment, expense, report, print.

Anything that fails: record it, fix it, and **restart the week from day 0** with
a fresh export and a fresh count. A week that passes after a fix is the evidence;
a week with a known defect is not.

## Commands for the daily check

```
node tools\check-consistency.js "%APPDATA%\vision-tv-erp\data\visiontv.db"
```

Exit code 0 and `no disagreements` is a pass. Anything else prints the check
that failed, the document, and the numbers that disagree.

## What the week does not prove

- Multi-user use: the program is single-window, one person at a time.
- Google Sheet sync: not built yet.
- Sign-in: not built yet; the owner password is still unset.
