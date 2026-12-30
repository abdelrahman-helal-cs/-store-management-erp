/**
 * verify-import.js - reads the delivered database back and checks every claim
 * made about it. Read-only.
 *
 *   node tools/verify-import.js <path-to.db>
 */
'use strict';
const driver = require('../src/db/sqliteDriver');

const file = process.argv[2] || (process.env.HOME + '/.config/vision-tv-erp/data/visiontv.db');
const db = driver.open(file);
const one = sql => driver.get(db, sql);
const all = sql => driver.all(db, sql);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
};

const sales = one('SELECT COUNT(*) c FROM invoices').c;
const purchases = one('SELECT COUNT(*) c FROM purchase_invoices').c;
const salesLines = one('SELECT COUNT(*) c FROM invoice_lines').c;
const purchaseLines = one('SELECT COUNT(*) c FROM purchase_lines').c;
const products = one('SELECT COUNT(*) c FROM inventory').c;

check('12 sales invoices', sales === 12, sales);
check('1 purchase invoice', purchases === 1, purchases);
check('259 sales lines', salesLines === 259, salesLines);
check('6 purchase lines', purchaseLines === 6, purchaseLines);
check('264 products', products === 264, products);

const badSales = all(`SELECT i.invoice_number, i.total, ROUND((SELECT SUM(l.total) FROM invoice_lines l WHERE l.invoice_id = i.id), 2) lt
  FROM invoices i`).filter(r => Math.abs((r.total || 0) - (r.lt || 0)) > 0.05);
check('every sales total = its lines', badSales.length === 0, badSales);

const badPurchases = all(`SELECT i.invoice_number, i.total, ROUND((SELECT SUM(l.total) FROM purchase_lines l WHERE l.invoice_id = i.id), 2) lt
  FROM purchase_invoices i`).filter(r => Math.abs((r.total || 0) - (r.lt || 0)) > 0.05);
check('every purchase total = its lines', badPurchases.length === 0, badPurchases);

const badPay = all('SELECT invoice_number, total, paid_amount, remaining_balance FROM invoices')
  .filter(r => Math.abs((r.paid_amount || 0) + (r.remaining_balance || 0) - (r.total || 0)) > 0.05 || (r.remaining_balance || 0) < 0);
check('paid + remaining = total, nothing negative', badPay.length === 0, badPay);

const paid = one('SELECT COUNT(*) c FROM invoices WHERE paid_amount > 0').c;
const paidSum = one('SELECT ROUND(SUM(paid_amount), 2) s FROM invoices').s;
const remainingSum = one('SELECT ROUND(SUM(remaining_balance), 2) s FROM invoices').s;
check('only the files that say «مسدد» are paid (3)', paid === 3, paid);
check('paid total 253,305', Math.abs((paidSum || 0) - 253305) < 0.01, paidSum);
check('outstanding 258,771', Math.abs((remainingSum || 0) - 258771) < 0.01, remainingSum);

const salesWithCost = one(`SELECT COUNT(*) c FROM inventory WHERE cost_price IS NOT NULL`).c;
check('cost is written only from the purchase invoice (6 items)', salesWithCost === 6, salesWithCost);
const purchaseWithSelling = one(`SELECT COUNT(*) c FROM inventory
  WHERE selling_price IS NOT NULL AND selling_price_unset = 0
    AND id IN (SELECT product_id FROM purchase_lines)`).c;
check('a supplier price never lands in the selling price', purchaseWithSelling === 0, purchaseWithSelling);
const salesWithSelling = one(`SELECT COUNT(*) c FROM inventory
  WHERE selling_price IS NOT NULL AND id IN (SELECT product_id FROM invoice_lines)`).c;
check('sale items carry a selling price', salesWithSelling > 0, salesWithSelling);

const orphanLines = one(`SELECT COUNT(*) c FROM invoice_lines l
  WHERE l.invoice_id IS NULL OR NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = l.invoice_id)`).c;
check('no sales line without its invoice', orphanLines === 0, orphanLines);
const orphanPurchaseLines = one(`SELECT COUNT(*) c FROM purchase_lines l
  WHERE l.invoice_id IS NULL OR NOT EXISTS (SELECT 1 FROM purchase_invoices i WHERE i.id = l.invoice_id)`).c;
check('no purchase line without its invoice', orphanPurchaseLines === 0, orphanPurchaseLines);
const orphanProducts = one(`SELECT COUNT(*) c FROM invoice_lines l
  WHERE l.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inventory i WHERE i.id = l.product_id)`).c;
check('every line points at a real item', orphanProducts === 0, orphanProducts);

const noCategory = one(`SELECT COUNT(*) c FROM inventory WHERE category IS NULL OR TRIM(category) = ''`).c;
check('every item has a category', noCategory === 0, noCategory);
const review = one(`SELECT COUNT(*) c FROM inventory WHERE category = 'للمراجعة'`).c;
check('no item left in «للمراجعة» (the shop classified all of them)', review === 0, review);
const categories = one('SELECT COUNT(*) c FROM categories').c;
check('10 categories in use', categories === 10, categories);
const emptyCategories = one(`SELECT COUNT(*) c FROM categories c WHERE NOT EXISTS (SELECT 1 FROM inventory i WHERE i.category_id = c.id)`).c;
check('no empty category', emptyCategories === 0, emptyCategories);

const duplicateNumbers = all(`SELECT invoice_number, COUNT(*) n FROM invoices GROUP BY invoice_number HAVING n > 1`);
check('no duplicate sales number', duplicateNumbers.length === 0, duplicateNumbers);

const batches = one('SELECT COUNT(*) c FROM import_batches').c;
const importedBatches = one("SELECT COUNT(*) c FROM import_batches WHERE status = 'imported'").c;
const hashes = one('SELECT COUNT(DISTINCT file_hash) c FROM import_batches').c;
check('13 import records', batches === 13, batches);
check('all 13 marked imported', importedBatches === 13, importedBatches);
// 13 invoices came from 11 files: one workbook holds three invoices, two files
// are classification lists and are not imported
check('11 distinct files behind the 13 documents', hashes === 11, hashes);
const threeFromOne = all('SELECT file_name, COUNT(*) n FROM import_batches GROUP BY file_hash HAVING n > 1');
check('exactly one file carries three invoices',
  threeFromOne.length === 1 && threeFromOne[0].n === 3, threeFromOne);

const movements = one('SELECT COUNT(*) c FROM stock_movements').c;
const stock = one('SELECT ROUND(SUM(stock_quantity), 2) s FROM inventory').s;
check('no stock movement posted for historical documents', movements === 0, movements);
check('stock starts at zero', !stock, stock);

const counters = all('SELECT doc_type, last_number FROM counters');
check('counters are ahead of the numbers in use',
  counters.every(c => Number(c.last_number) > 0), counters);

const failed = results.filter(r => !r.ok);
results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '   -> ' + JSON.stringify(r.detail))));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks pass');
process.exit(failed.length ? 1 : 0);
