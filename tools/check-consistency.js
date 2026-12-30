#!/usr/bin/env node
'use strict';
/**
 * check-consistency.js - reads the database and reports every place where a
 * stored number disagrees with the rows behind it.
 *
 * Read only. It opens the file with PRAGMA query_only, so it cannot change a
 * shop's data even by accident.
 *
 *   node tools/check-consistency.js <path-to-visiontv.db> [--json]
 *
 * What it checks
 *   1. sales invoice total  = sum(lines) - discount
 *   2. sales invoice        = paid + remaining, and remaining is not negative
 *   3. installment payments + down payment = paid amount on the invoice
 *   4. purchase invoice total = sum(lines) - discount
 *   5. purchase invoice     = paid + remaining
 *   6. product stock        = sum(stock_balances), and = the movement ledger
 *   7. no orphan lines, balances or movements pointing at a missing document
 *   8. no duplicate document numbers inside one business
 *   9. counters are at least as high as the numbers already in use
 *
 * Exit code 1 when anything fails, 0 when the database agrees with itself.
 */

const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const file = process.argv[2];
const asJson = process.argv.includes('--json');
if (!file) {
  console.error('usage: node tools/check-consistency.js <visiontv.db> [--json]');
  process.exit(2);
}
if (!fs.existsSync(file)) {
  console.error('no such file: ' + file);
  process.exit(2);
}

const db = new DatabaseSync(file, { readOnly: true });
db.exec('PRAGMA query_only = 1');
const all = (sql, params) => db.prepare(sql).all(...(params || []));
const get = (sql, params) => db.prepare(sql).get(...(params || []));

const TOL = 0.05;
const round = n => Math.round((Number(n) || 0) * 100) / 100;
const money = n => round(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function parseJson(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return null; // tells the caller the cell is not readable
  }
}

const lineTotal = line => {
  if (line.total !== undefined && line.total !== null && line.total !== '') return round(line.total);
  return round((Number(line.qty) || 0) * (Number(line.unitPrice ?? line.price) || 0));
};

const findings = [];
const add = (check, message, sample) => findings.push({ check, message, sample: sample || null });

// ---------------------------------------------------------------- 1 + 2
for (const inv of all('SELECT * FROM invoices ORDER BY id')) {
  const items = parseJson(inv.items);
  if (items === null) {
    add('sales-total', `invoice ${inv.invoice_number || inv.id}: items column is not readable JSON`);
    continue;
  }
  const lines = all('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no, id', [inv.id]);
  const fromItems = round(items.reduce((s, it) => s + lineTotal(it), 0));
  const fromLines = round(lines.reduce((s, it) => s + (Number(it.total) || 0), 0));
  const expected = round((lines.length ? fromLines : fromItems) - (Number(inv.discount) || 0));
  if (Math.abs(expected - round(inv.total)) > TOL) {
    add('sales-total',
      `invoice ${inv.invoice_number || inv.id}: stored total ${money(inv.total)} but lines say ${money(expected)}`,
      { id: inv.id, stored: round(inv.total), lines: expected });
  }
  const paid = round(inv.paid_amount);
  const remaining = round(inv.remaining_balance);
  if (Math.abs(round(paid + remaining) - round(inv.total)) > TOL) {
    add('sales-paid', `invoice ${inv.invoice_number || inv.id}: paid ${money(paid)} + remaining ${money(remaining)} != total ${money(inv.total)}`,
      { id: inv.id });
  }
  if (remaining < -TOL) {
    add('sales-paid', `invoice ${inv.invoice_number || inv.id}: remaining balance is negative (${money(remaining)})`, { id: inv.id });
  }
}

// -------------------------------------------------------------------- 3
for (const inst of all('SELECT * FROM installments ORDER BY id')) {
  const payments = parseJson(inst.items);
  if (payments === null) {
    add('installments', `installment plan ${inst.id}: payments column is not readable JSON`);
    continue;
  }
  const inv = get('SELECT * FROM invoices WHERE id = ?', [inst.invoice_id]);
  if (!inv) {
    add('installments', `installment plan ${inst.id}: points at invoice ${inst.invoice_id} which does not exist`, { id: inst.id });
    continue;
  }
  const paidPayments = round(payments.filter(p => p && p.paid).reduce((s, p) => s + (Number(p.amount) || 0), 0));
  const down = round(inv.down_payment);
  if (Math.abs(round(down + paidPayments) - round(inv.paid_amount)) > TOL) {
    add('installments',
      `invoice ${inv.invoice_number || inv.id}: paid amount ${money(inv.paid_amount)} but down payment + paid installments = ${money(down + paidPayments)}`,
      { invoice: inv.id, installment: inst.id });
  }
}

// ---------------------------------------------------------------- 4 + 5
for (const pur of all('SELECT * FROM purchase_invoices ORDER BY id')) {
  const items = parseJson(pur.items);
  if (items === null) {
    add('purchase-total', `purchase ${pur.invoice_number || pur.id}: items column is not readable JSON`);
    continue;
  }
  const lines = all('SELECT * FROM purchase_lines WHERE invoice_id = ? ORDER BY line_no, id', [pur.id]);
  const fromItems = round(items.reduce((s, it) => s + lineTotal(it), 0));
  const fromLines = round(lines.reduce((s, it) => s + (Number(it.total) || 0), 0));
  const expected = round((lines.length ? fromLines : fromItems) - (Number(pur.discount) || 0));
  if (Math.abs(expected - round(pur.total)) > TOL) {
    add('purchase-total',
      `purchase ${pur.invoice_number || pur.id}: stored total ${money(pur.total)} but lines say ${money(expected)}`,
      { id: pur.id, stored: round(pur.total), lines: expected });
  }
  const paid = round(pur.paid_amount);
  const remaining = round(pur.remaining_balance);
  if (Math.abs(round(paid + remaining) - round(pur.total)) > TOL) {
    add('purchase-paid', `purchase ${pur.invoice_number || pur.id}: paid ${money(paid)} + remaining ${money(remaining)} != total ${money(pur.total)}`,
      { id: pur.id });
  }
}

// -------------------------------------------------------------------- 6
const ledger = {};
for (const row of all(`SELECT product_id, SUM(CASE WHEN type = 'out' THEN -qty ELSE qty END) AS net
                       FROM stock_movements WHERE product_id IS NOT NULL GROUP BY product_id`)) {
  ledger[row.product_id] = round(row.net);
}
const balances = {};
for (const row of all('SELECT product_id, SUM(quantity) AS qty FROM stock_balances GROUP BY product_id')) {
  balances[row.product_id] = round(row.qty);
}
for (const prod of all('SELECT * FROM inventory ORDER BY id')) {
  const stored = round(prod.stock_quantity);
  if (balances[prod.id] !== undefined && Math.abs(balances[prod.id] - stored) > TOL) {
    add('stock-balance', `product ${prod.code || prod.id}: stock says ${stored} but the warehouse balances add to ${balances[prod.id]}`,
      { id: prod.id, stock: stored, balances: balances[prod.id] });
  }
  if (ledger[prod.id] !== undefined && Math.abs(ledger[prod.id] - stored) > TOL) {
    add('stock-ledger', `product ${prod.code || prod.id}: stock says ${stored} but its movements add to ${ledger[prod.id]}`,
      { id: prod.id, stock: stored, movements: ledger[prod.id] });
  }
}

// -------------------------------------------------------------------- 7
const orphans = [
  ['invoice_lines', 'invoice_id', 'invoices'],
  ['purchase_lines', 'invoice_id', 'purchase_invoices'],
  ['stock_balances', 'product_id', 'inventory'],
  ['stock_movements', 'product_id', 'inventory'],
  ['installments', 'invoice_id', 'invoices'],
  ['invoices', 'customer_id', 'customers']
];
for (const [child, column, parent] of orphans) {
  const rows = all(`SELECT c.${column} AS ref FROM ${child} c
                    LEFT JOIN ${parent} p ON p.id = c.${column}
                    WHERE c.${column} IS NOT NULL AND p.id IS NULL LIMIT 10`);
  if (rows.length) {
    add('orphan', `${child}: ${rows.length}${rows.length === 10 ? '+' : ''} row(s) point at a ${parent} row that does not exist`,
      rows.map(r => ({ ref: r.ref })));
  }
}

// -------------------------------------------------------------------- 8
for (const table of ['invoices', 'purchase_invoices']) {
  const dupes = all(`SELECT business_id, invoice_number, COUNT(*) AS n FROM ${table}
                     WHERE invoice_number IS NOT NULL AND invoice_number != ''
                     GROUP BY business_id, invoice_number HAVING COUNT(*) > 1`);
  if (dupes.length) {
    add('duplicate-number', `${table}: ${dupes.length} document number(s) used more than once in the same business`,
      dupes.map(d => ({ business: d.business_id, number: d.invoice_number, times: d.n })));
  }
}

// -------------------------------------------------------------------- 9
// the counter has to be at least as high as the highest number already printed
// in that business, otherwise the next document repeats a number in use
const numberSuffix = value => {
  const match = String(value || '').match(/(\d+)\s*$/);
  return match ? Number(match[1]) : 0;
};
for (const counter of all('SELECT * FROM counters')) {
  const docType = String(counter.doc_type || '').toLowerCase();
  const table = docType.indexOf('purchase') !== -1 ? 'purchase_invoices'
    : (docType.indexOf('sales') !== -1 || docType.indexOf('invoice') !== -1) ? 'invoices'
      : null;
  if (!table) continue;
  const numbers = all(`SELECT invoice_number FROM ${table} WHERE business_id = ? AND invoice_number IS NOT NULL AND invoice_number != ''`,
    [counter.business_id]);
  const highest = numbers.reduce((max, row) => Math.max(max, numberSuffix(row.invoice_number)), 0);
  const value = Number(counter.last_number) || 0;
  if (highest > value) {
    add('counter', `counter ${docType} of business ${counter.business_id} is at ${value} but ${table} already uses number ${highest}`,
      { docType, business: counter.business_id, value, highest });
  }
}

// ---------------------------------------------------------------- output
const counts = {};
for (const f of findings) counts[f.check] = (counts[f.check] || 0) + 1;

if (asJson) {
  console.log(JSON.stringify({ file, findings, counts, ok: findings.length === 0 }, null, 2));
} else {
  console.log('consistency check: ' + path.basename(file));
  console.log('tables read: ' + all("SELECT name FROM sqlite_master WHERE type='table'").length);
  if (!findings.length) {
    console.log('\nno disagreements: totals match their lines, stock matches its balances and its ledger,');
    console.log('no orphan rows, no duplicate document numbers, counters are ahead of the numbers in use.');
  } else {
    for (const f of findings) {
      console.log(`\n[${f.check}] ${f.message}`);
      if (f.sample) console.log('    ' + JSON.stringify(f.sample));
    }
    console.log('\n' + Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', '));
  }
}
process.exit(findings.length === 0 ? 0 : 1);
