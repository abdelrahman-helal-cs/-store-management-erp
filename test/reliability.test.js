/**
 * Reliability: a write either lands whole or not at all, the stock balance
 * follows its product, and the consistency checker notices a database that
 * disagrees with itself.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { openDatabase } = require('../src/db/database');
const { createDbService } = require('../src/ipc/dbService');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-rel-'));
}

async function freshDb() {
  const opened = await openDatabase({ filePath: ':memory:' });
  const service = createDbService(opened.db, { businessId: 1 });
  return { db: opened.db, service };
}

test('a failure inside a transaction leaves nothing behind', async () => {
  const { db, service } = await freshDb();
  const before = db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c;

  await service.handle({ op: 'txBegin' });
  await service.handle({
    op: 'add', table: 'invoices',
    value: { invoiceNumber: 'TV-TEST-0001', total: 100, paidAmount: 100, remainingBalance: 0, items: [] }
  });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c, before + 1,
    'the row exists inside the open transaction');
  await service.handle({ op: 'txEnd', mode: 'rollback' });

  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c, before,
    'a rollback removes the row the transaction wrote');
});

test('a committed transaction writes every table it touched', async () => {
  const { db, service } = await freshDb();

  await service.handle({ op: 'txBegin' });
  const invoice = await service.handle({
    op: 'add', table: 'invoices',
    value: { invoiceNumber: 'TV-TEST-0002', total: 300, paidAmount: 300, remainingBalance: 0, items: [] }
  });
  await service.handle({
    op: 'add', table: 'stock_movements',
    value: { productId: 1, type: 'out', qty: 2, sourceType: 'invoice', sourceId: invoice.id, date: '2026-12-29' }
  });
  await service.handle({ op: 'txEnd', mode: 'commit' });

  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE invoice_number = 'TV-TEST-0002'").get().c, 1);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM stock_movements WHERE source_type = 'invoice'").get().c, 1);
});

test('the warehouse balance is one row per product, updated in place', async () => {
  const { db, service } = await freshDb();
  await service.handle({ op: 'put', table: 'inventory', value: { id: 1, code: 'P-1', name: 'صنف', stockQuantity: 5 } });

  await service.handle({ op: 'put', table: 'stock_balances', value: { productId: 1, warehouseId: 1, quantity: 5 } });
  await service.handle({ op: 'put', table: 'stock_balances', value: { productId: 1, warehouseId: 1, quantity: 9 } });

  const rows = db.prepare('SELECT quantity FROM stock_balances WHERE product_id = 1 AND warehouse_id = 1').all();
  assert.strictEqual(rows.length, 1, 'the composite key upserts instead of adding a second row');
  assert.strictEqual(rows[0].quantity, 9);
});

test('the consistency checker passes a database that agrees with itself', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'clean.db');
  const opened = await openDatabase({ filePath: file });
  const service = createDbService(opened.db, { businessId: 1 });

  await service.handle({ op: 'put', table: 'inventory', value: { id: 1, code: 'P-1', name: 'صنف', stockQuantity: 4, costPrice: 100 } });
  await service.handle({ op: 'put', table: 'stock_balances', value: { productId: 1, warehouseId: 1, quantity: 4 } });
  await service.handle({ op: 'add', table: 'stock_movements', value: { productId: 1, type: 'in', qty: 4, date: '2026-12-01' } });
  await service.handle({
    op: 'add', table: 'invoices',
    value: {
      invoiceNumber: 'INV-1', date: '2026-12-02', total: 380, discount: 20,
      paidAmount: 380, remainingBalance: 0,
      items: [{ name: 'صنف', qty: 2, unitPrice: 200, total: 400 }]
    }
  });
  // the counter is written by the same transaction that writes the document
  await service.handle({ op: 'put', table: 'counters', value: { businessId: 1, docType: 'sales', lastNumber: 1, lastDate: '2026-12-02' } });
  opened.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  opened.db.close();

  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'check-consistency.js'), file], { encoding: 'utf8' });
  assert.match(out, /no disagreements/);
});

test('the consistency checker fails a database whose total disagrees with its lines', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'broken.db');
  const opened = await openDatabase({ filePath: file });
  const service = createDbService(opened.db, { businessId: 1 });

  await service.handle({
    op: 'add', table: 'invoices',
    value: {
      invoiceNumber: 'INV-2', date: '2026-12-02', total: 999, discount: 0,
      paidAmount: 999, remainingBalance: 0,
      items: [{ name: 'صنف', qty: 1, unitPrice: 100, total: 100 }]
    }
  });
  opened.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  opened.db.close();

  let failed = false;
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'check-consistency.js'), file], { encoding: 'utf8' });
  } catch (err) {
    failed = true;
    assert.strictEqual(err.status, 1, 'the checker exits 1 when something disagrees');
    assert.match(String(err.stdout), /sales-total/);
  }
  assert.ok(failed, 'the checker has to reject the broken database');
});
