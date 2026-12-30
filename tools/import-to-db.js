#!/usr/bin/env node
'use strict';
/**
 * import-to-db.js - builds a complete database file from the invoice workbooks.
 *
 *   node tools/import-to-db.js --out /downloads/import.db <file.xlsx>...
 *
 * One command produces a file the program can open: the business, the owner
 * user, the cash account, the main warehouse, the categories, the items, the
 * invoices with their lines, the import records and the number counters.
 *
 * It writes through src/import/importIntoDatabase.js - the same functions the
 * import screen calls - so the two paths cannot drift apart.
 *
 * The file is written directly (no window), so there is no WAL to leave behind:
 * the .db is the whole database. A run ends with a self-check and exits
 * non-zero if the result does not add up.
 */
const fs = require('fs');
const path = require('path');
const driver = require('../src/db/sqliteDriver');
const { createSchema, setSchemaVersion } = require('../src/db/database');
const { byName } = require('../src/db/tables');
const { readFiles, writeDocuments } = require('../src/import/importIntoDatabase');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const outFile = flag('--out', '/tmp/visiontv-import.db');
const businessName = flag('--business', 'النشاط الرئيسي');
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--business');

if (!files.length) {
  console.error('لا ملفات. الاستخدام: node tools/import-to-db.js --out file.db *.xlsx');
  process.exit(2);
}

const now = new Date().toISOString();

function insert(db, tableName, obj) {
  const def = byName[tableName];
  const jsonCols = def.json || [];
  const keys = def.columns.map(c => c[0]).filter(c => obj[c] !== undefined);
  const values = keys.map(k => {
    const value = obj[k];
    if (value === undefined) return null;
    if (jsonCols.indexOf(k) !== -1 && value !== null && typeof value !== 'string') return JSON.stringify(value);
    if (value !== null && typeof value === 'object') return JSON.stringify(value);
    return value;
  });
  const sql = `INSERT INTO "${tableName}" (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  return Number(driver.run(db, sql, values).lastInsertRowid);
}

// ---------------------------------------------------------------- read files
const read = readFiles(files);

// ------------------------------------------------------------ build the file
if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
['-wal', '-shm'].forEach(suffix => { if (fs.existsSync(outFile + suffix)) fs.unlinkSync(outFile + suffix); });

const db = driver.open(outFile);
driver.exec(db, 'PRAGMA journal_mode = DELETE');
createSchema(db);
setSchemaVersion(db, 5);

let summary;
driver.transaction(db, () => {
  const businessId = insert(db, 'businesses', {
    name: businessName, type: 'general', currency: 'EGP', phone: '', address: '', active: 1, created_at: now
  });

  // the owner and what belongs to the business, so the program opens on a
  // complete shop rather than a half-built one
  const userId = insert(db, 'users', {
    user_name: 'owner', full_name: '', role: 'Administrator', active: 1, must_set_password: 1, created_at: now
  });
  insert(db, 'user_business', { user_id: userId, business_id: businessId, role: 'Administrator' });
  insert(db, 'business_accounts', { business_id: businessId, name: 'الصندوق الرئيسي', kind: 'cash', opening_balance: 0, created_at: now });
  const warehouseId = insert(db, 'warehouses', { business_id: businessId, name: 'المخزن الرئيسي', active: 1, created_at: now });
  insert(db, 'settings', { key: 'activeBusinessId', value: String(businessId) });
  insert(db, 'settings', { key: 'allowDemoSeed', value: 'false' });

  summary = writeDocuments(db, businessId, read.invoices, read.files, now);

  // every imported document belongs to the main warehouse
  driver.run(db, 'UPDATE invoices SET warehouse_id = ? WHERE warehouse_id IS NULL', [warehouseId]);
  driver.run(db, 'UPDATE purchase_invoices SET warehouse_id = ? WHERE warehouse_id IS NULL', [warehouseId]);
});

// ------------------------------------------------------------------ self-check
const one = sql => driver.get(db, sql);
const sales = one('SELECT COUNT(*) c FROM invoices').c;
const purchases = one('SELECT COUNT(*) c FROM purchase_invoices').c;
const lines = one('SELECT COUNT(*) c FROM invoice_lines').c;
const products = one('SELECT COUNT(*) c FROM inventory').c;
const categories = one('SELECT COUNT(*) c FROM categories').c;
const orphans = one(`SELECT COUNT(*) c FROM invoice_lines l
  WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = l.invoice_id)`).c;
const badTotals = driver.all(db, 'SELECT invoice_number FROM invoices').length
  ? driver.all(db, `SELECT i.invoice_number FROM invoices i
      WHERE ABS(i.total - (SELECT ROUND(SUM(l.total), 2) FROM invoice_lines l WHERE l.invoice_id = i.id)) > 0.05`).length
  : 0;
const counters = driver.all(db, 'SELECT doc_type, last_number FROM counters');
const noCounter = ['sales', 'purchase'].filter(t => !counters.some(c => c.doc_type === t && Number(c.last_number) > 0));

driver.exec(db, 'PRAGMA wal_checkpoint(TRUNCATE)');
try { db.close(); } catch (e) { /* closing anyway */ }

console.log('الملف: ' + outFile + '  (' + Math.round(fs.statSync(outFile).size / 1024) + ' KB)');
console.log('فواتير بيع: ' + sales + '  شراء: ' + purchases + '  بنود: ' + lines + '  أصناف: ' + products + '  تصنيفات: ' + categories);
console.log('مستورد: ' + summary.imported.length + '  متخطّى: ' + summary.skipped.length);
console.log('عدّادات: ' + counters.map(c => c.doc_type + '=' + c.last_number).join(', '));

const problems = [];
if (!sales) problems.push('لا توجد فواتير بيع');
if (orphans) problems.push(orphans + ' بند بلا فاتورة');
if (badTotals) problems.push(badTotals + ' فاتورة إجماليها لا يساوي بنودها');
if (noCounter.length) problems.push('عدّاد ناقص: ' + noCounter.join(', '));
if (problems.length) {
  console.error('\nفشل الفحص: ' + problems.join(' | '));
  process.exit(1);
}
console.log('\nالفحص الذاتي: سليم (لا بنود يتيمة، كل إجمالي يساوي بنوده، العدّادات مضبوطة).');
