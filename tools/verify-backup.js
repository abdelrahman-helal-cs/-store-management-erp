#!/usr/bin/env node
/**
 * verify-backup.js - proves that nothing in a JSON backup was dropped.
 *
 *   node tools/verify-backup.js <backup.json> <database.db>
 *
 * For every row of every legacy table, every field must be either a column of
 * its table or present in that row's extra_json. It also reports the rows that
 * reference an id that does not exist, and the totals that disagree with the
 * sum of their own lines.
 */
'use strict';
const fs = require('fs');
const driver = require('../src/db/sqliteDriver');
const { byName, columnMap } = require('../src/db/tables');

const [backupPath, dbPath] = process.argv.slice(2);
if (!backupPath || !dbPath) {
  console.error('usage: node tools/verify-backup.js <backup.json> <database.db>');
  process.exit(2);
}
const data = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
const db = driver.open(dbPath);
const legacy = ['customers', 'invoices', 'installments', 'expenses', 'inventory',
                'stock_movements', 'settings', 'categories', 'purchase_invoices'];

const out = { tables: {}, droppedFields: [], orphans: [], totals: [], notes: [] };

legacy.forEach(name => {
  const rows = Array.isArray(data[name]) ? data[name] : [];
  const def = byName[name];
  const map = columnMap(def);
  let found = 0;
  rows.forEach(src => {
    const row = driver.get(db, `SELECT * FROM "${name}" WHERE ${def.pk === 'key' ? '"key"' : '"id"'} = ?`,
      [def.pk === 'key' ? src.key : src.id]);
    if (!row) return;
    found += 1;
    const extra = row.extra_json ? JSON.parse(row.extra_json) : {};
    Object.keys(src).forEach(key => {
      if (key === 'id' || key === def.pk) return;
      if (map[key]) return;                       // a real column
      if (extra[key] !== undefined) return;       // kept verbatim
      out.droppedFields.push(name + '#' + (src.id || src.key) + '.' + key);
    });
  });
  out.tables[name] = { inBackup: rows.length, inDatabase: found };
});

const exists = (table, id) => !!driver.get(db, `SELECT 1 AS x FROM "${table}" WHERE id = ?`, [id]);

(data.invoices || []).forEach(inv => {
  if (inv.customerId && !exists('customers', inv.customerId)) {
    out.orphans.push('invoice ' + inv.invoiceNumber + ' points at customer ' + inv.customerId + ' which does not exist');
  }
  const sum = (inv.items || []).reduce((s, it) => s + (Number(it.total) || Number(it.qty) * Number(it.price || it.unitPrice) || 0), 0);
  if (Math.abs(sum - Number(inv.total || 0)) > 0.01) {
    out.totals.push('invoice ' + inv.invoiceNumber + ': lines ' + sum + ' vs total ' + inv.total);
  }
  const paid = Number(inv.paidAmount || 0);
  const remaining = Number(inv.remainingBalance || 0);
  if (Math.abs((paid + remaining) - Number(inv.total || 0)) > 0.01) {
    out.totals.push('invoice ' + inv.invoiceNumber + ': paid ' + paid + ' + remaining ' + remaining + ' vs total ' + inv.total);
  }
});

(data.purchase_invoices || []).forEach(inv => {
  const sum = (inv.items || []).reduce((s, it) => s + (Number(it.total) || Number(it.qty) * Number(it.unitPrice) || 0), 0);
  const expected = sum - Number(inv.discount || 0);
  if (Math.abs(expected - Number(inv.total || 0)) > 0.01) {
    out.totals.push('purchase ' + inv.invoiceNumber + ': lines ' + sum + ' - discount ' + (inv.discount || 0) + ' = ' + expected + ' vs total ' + inv.total);
  }
  if (Math.abs((Number(inv.paidAmount || 0) + Number(inv.remainingBalance || 0)) - Number(inv.total || 0)) > 0.01) {
    out.totals.push('purchase ' + inv.invoiceNumber + ': paid + remaining does not equal total');
  }
});

(data.stock_movements || []).forEach(m => {
  if (m.productId && !exists('inventory', m.productId)) {
    out.orphans.push('movement ' + m.id + ' points at product ' + m.productId + ' which does not exist');
  }
});

(data.installments || []).forEach(i => {
  if (i.invoiceId && !exists('invoices', i.invoiceId)) {
    out.orphans.push('installment ' + i.id + ' points at invoice ' + i.invoiceId + ' which does not exist');
  }
});

// numbers: duplicates and gaps
const numbers = {};
(data.invoices || []).forEach(i => { numbers[i.invoiceNumber] = (numbers[i.invoiceNumber] || 0) + 1; });
Object.keys(numbers).forEach(n => { if (numbers[n] > 1) out.notes.push('duplicate sales invoice number ' + n + ' x' + numbers[n]); });
const ids = (data.invoices || []).map(i => i.id).sort((a, b) => a - b);
if (ids.length) {
  const missing = [];
  for (let i = ids[0]; i <= ids[ids.length - 1]; i++) if (ids.indexOf(i) === -1) missing.push(i);
  if (missing.length) out.notes.push('sales invoice ids missing between ' + ids[0] + ' and ' + ids[ids.length - 1] + ': ' + missing.length + ' (deleted invoices)');
}
const prefixes = new Set((data.invoices || []).map(i => String(i.invoiceNumber || '').split('-')[0]));
if (prefixes.size > 1) out.notes.push('sales invoice prefixes in use: ' + Array.from(prefixes).join(', '));

out.integrity = driver.get(db, 'PRAGMA integrity_check');
console.log(JSON.stringify(out, null, 2));
db.close();
