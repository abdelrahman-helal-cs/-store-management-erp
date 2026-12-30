/**
 * The migration has to be proved before it touches the shop's only copy.
 * These tests run the real code against a database built from a backup shaped
 * exactly like the one the current program exports.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { openDatabase, counts, schemaVersion, SCHEMA_VERSION } = require('../src/db/database');
const { storeOf } = require('../src/db/storeAdapter');
const { migrateToV5 } = require('../src/data/migrateCore');
const driver = require('../src/db/sqliteDriver');
const backup = require('../src/db/backupManager');

function legacyBackup() {
  return {
    version: '3.0',
    exportDate: '2026-12-29 20:00:00',
    settings: [
      { key: 'storeName', value: 'معرض الشاشات' },
      { key: 'storePhone', value: '0112345678' },
      { key: '_seedLoaded', value: true }
    ],
    categories: [{ id: 1, name: 'شاشات' }, { id: 2, name: 'أجهزة' }],
    inventory: [
      { id: 1, code: 'P-1001', name: 'شاشة 55', brand: 'Samsung', category: 'شاشات',
        stockQuantity: 4, costPrice: 9000, sellingPrice: 12000, warehouse: 'المعرض', unit: 'قطعة',
        legacyOnlyField: 'must survive' },
      { id: 2, code: 'P-1002', name: 'مكواة شعر', brand: 'VGR', category: 'أجهزة',
        stockQuantity: 10, costPrice: 300, sellingPrice: 500, warehouse: 'المخزن', unit: 'قطعة' }
    ],
    customers: [{ id: 1, name: 'عميل تجريبي', phone: '01000000000' }],
    invoices: [{ id: 1, invoiceNumber: 'INV-0001', customerId: 1, date: '2026-12-20',
                 status: 'paid', total: 12000,
                 items: [{ name: 'شاشة 55', qty: 1, unitPrice: 12000, total: 12000 }] }],
    installments: [{ id: 1, customerId: 1, invoiceId: 1, status: 'active',
                     items: [{ dueDate: '2027-01-20', amount: 1000, paid: 0 }] }],
    expenses: [{ id: 1, category: 'إيجار', amount: 3000, date: '2026-12-01' }],
    stock_movements: [{ id: 1, productId: 1, type: 'in', qty: 4, date: '2026-12-01' }],
    purchase_invoices: [
      { id: 1, invoiceNumber: 'PUR-20261201-0001', supplierName: 'مورد تجريبي',
        supplierPhone: '0100', date: '2026-12-01', total: 36000,
        items: [{ name: 'شاشة 55', qty: 4, unitPrice: 9000, total: 36000 }] },
      { id: 2, invoiceNumber: 'PUR-20261202-0002', supplierName: 'مورد تجريبي',
        date: '2026-12-02', total: 3000,
        items: [{ name: 'مكواة', qty: 10, unitPrice: 300, total: 3000 }] }
    ]
  };
}

test('imports a v4 backup and builds the v5 model', async () => {
  const opened = await openDatabase({ filePath: ':memory:', legacyJson: legacyBackup() });
  const db = opened.db;
  const c = counts(db);

  assert.strictEqual(opened.version, SCHEMA_VERSION);
  assert.strictEqual(c.businesses, 1);
  assert.strictEqual(c.warehouses, 3, 'main warehouse plus the two the products named');
  assert.strictEqual(c.stock_balances, 2);
  assert.strictEqual(c.suppliers, 1, 'two invoices from one supplier make one record');
  assert.strictEqual(c.purchase_lines, 2);
  assert.strictEqual(c.invoice_lines, 1);
  assert.strictEqual(c.users, 1);
  assert.strictEqual(c.user_business, 1);
  assert.strictEqual(c.audit_entries, 1);
  assert.strictEqual(c.inventory, 2);
  assert.strictEqual(c.invoices, 1);
  assert.strictEqual(c.purchase_invoices, 2);
  assert.strictEqual(c.customers, 1);
  assert.strictEqual(c.installments, 1);
  assert.strictEqual(c.expenses, 1);
  assert.strictEqual(c.stock_movements, 2, 'the one movement plus the adjustment for the product without one');
  const adjustment = db.prepare("SELECT product_id, type, qty, reason FROM stock_movements WHERE source_type = 'migration'").all();
  assert.strictEqual(adjustment.length, 1);
  assert.strictEqual(adjustment[0].product_id, 2, 'product 2 has a stock figure and no movement, so it gets one');
  assert.strictEqual(adjustment[0].qty, 10);

  const business = db.prepare('SELECT name, phone FROM businesses WHERE id = 1').get();
  assert.strictEqual(business.name, 'معرض الشاشات', 'the business takes the store name from settings');
  assert.strictEqual(business.phone, '0112345678');

  const product = db.prepare('SELECT business_id, category_id, warehouse_id FROM inventory WHERE id = 1').get();
  assert.strictEqual(product.business_id, 1);
  assert.strictEqual(product.category_id, 1);
  assert.notStrictEqual(product.warehouse_id, null);

  const balance = db.prepare('SELECT quantity FROM stock_balances WHERE product_id = 1').get();
  assert.strictEqual(balance.quantity, 4);

  const counters = db.prepare('SELECT doc_type, last_number FROM counters ORDER BY doc_type').all();
  assert.deepStrictEqual(counters.map(r => [r.doc_type, r.last_number]), [['purchase', 2], ['sales', 1]]);

  assert.strictEqual(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('keeps a field the new schema does not model', async () => {
  const opened = await openDatabase({ filePath: ':memory:', legacyJson: legacyBackup() });
  const product = await storeOf(opened.db).table('inventory').get(1);
  assert.strictEqual(product.legacyOnlyField, 'must survive');
});

test('running the migration twice does not duplicate anything', async () => {
  const opened = await openDatabase({ filePath: ':memory:', legacyJson: legacyBackup() });
  const db = opened.db;
  const before = counts(db);
  const again = await migrateToV5(storeOf(db));
  const after = counts(db);
  assert.strictEqual(after.businesses, before.businesses);
  assert.strictEqual(after.warehouses, before.warehouses);
  assert.strictEqual(after.suppliers, before.suppliers);
  assert.strictEqual(after.purchase_lines, before.purchase_lines);
  assert.strictEqual(after.invoice_lines, before.invoice_lines);
  assert.strictEqual(again.created.business, undefined);
});

test('a fresh install with no backup still produces a usable database', async () => {
  const opened = await openDatabase({ filePath: ':memory:' });
  const c = counts(opened.db);
  assert.strictEqual(c.businesses, 1);
  assert.strictEqual(c.users, 1);
  assert.strictEqual(c.warehouses, 1);
  assert.strictEqual(c.inventory, 0);
});

test('two invoices with the same number are reported, not merged', async () => {
  const data = legacyBackup();
  data.invoices.push({ id: 2, invoiceNumber: 'INV-0001', date: '2026-12-21', status: 'paid', total: 100 });
  const opened = await openDatabase({ filePath: ':memory:', legacyJson: data });
  assert.strictEqual(counts(opened.db).invoices, 2);
  assert.ok(opened.report.warnings.some(w => w.indexOf('duplicate sales invoice number INV-0001') === 0));
});

test('the daily backup runs once a day, keeps 30, and a restore keeps a safety copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-backup-'));
  const p = backup.layout(dir);
  backup.ensureDirs(p);
  const opened = await openDatabase({ filePath: p.dbFile, legacyJson: legacyBackup() });
  const db = opened.db;

  const first = backup.dailyBackup(db, p);
  assert.strictEqual(first.skipped, false);
  const second = backup.dailyBackup(db, p);
  assert.strictEqual(second.skipped, true, 'a second run on the same day does nothing');

  // 35 older daily files must be pruned back to 30
  for (let i = 0; i < 35; i++) {
    const name = 'visiontv-2026-01-' + String((i % 28) + 1).padStart(2, '0') + '_0101' + String(i % 10) + '00-daily.db';
    fs.copyFileSync(first.file.path, path.join(p.backups, name));
  }
  backup.dailyBackup(db, p, new Date());
  const dailies = backup.list(p).filter(b => b.reason === 'daily');
  assert.ok(dailies.length <= backup.DAILY_KEEP + 1, 'daily files are pruned to the retention limit');

  const before = db.prepare('SELECT COUNT(*) AS c FROM inventory').get().c;
  // a manual snapshot is kept whatever the daily retention does
  const manual = backup.snapshot(db, p, 'manual');
  const restored = backup.restore(p, manual.name, { db, currentVersion: SCHEMA_VERSION });
  assert.ok(restored.safetyCopy, 'a safety copy is written before the file is replaced');
  db.close();

  const reopened = driver.open(p.dbFile);
  assert.strictEqual(reopened.prepare('SELECT COUNT(*) AS c FROM inventory').get().c, before);
  assert.strictEqual(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  reopened.close();
});

test('a corrupted file is quarantined and the newest good backup takes its place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-corrupt-'));
  const p = backup.layout(dir);
  backup.ensureDirs(p);
  const opened = await openDatabase({ filePath: p.dbFile, legacyJson: legacyBackup() });
  backup.snapshot(opened.db, p, 'daily');
  opened.db.close();

  fs.writeFileSync(p.dbFile, 'this is not a database');
  const check = backup.integrityCheck(p.dbFile);
  assert.strictEqual(check.ok, false);

  const { bootstrap } = require('../src/db/bootstrap');
  const result = await bootstrap({ userDataDir: dir });
  assert.ok(result.recovered, 'the corruption was detected');
  assert.ok(fs.existsSync(result.recovered.quarantined), 'the bad file is kept, not deleted');
  assert.strictEqual(counts(result.db).inventory, 2);
  result.db.close();
});
