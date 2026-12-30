/**
 * importIntoDatabase.js - writes the documents read from the workbooks into the
 * live database, in one transaction, and records each file's hash.
 *
 * The program calls this from the import screen; tools/import-to-db.js calls the
 * same functions to build a file offline, so both paths write the same rows.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const XLSX = require('../../assets/libs/xlsx.full.min.js');
const driver = require('../db/sqliteDriver');
const { byName } = require('../db/tables');
const { readWorkbook, mergePages, applyReferences, REVIEW_CATEGORY } = require('./invoiceImporter');

const key = name => String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
const money = n => Math.round((Number(n) || 0) * 100) / 100;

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

/** Reads the files and returns what they hold, without touching the database. */
function readFiles(filePaths) {
  const documents = [];
  const references = [];
  const files = [];
  const seen = new Map();
  for (const filePath of filePaths) {
    const buffer = fs.readFileSync(filePath);
    const name = path.basename(filePath);
    const result = readWorkbook(XLSX, buffer, name);
    if (seen.has(result.fileHash)) {
      files.push({ file: name, hash: result.fileHash, duplicateOf: seen.get(result.fileHash), documents: 0, references: 0 });
      continue;
    }
    seen.set(result.fileHash, name);
    result.documents.forEach(d => documents.push(d));
    (result.references || []).forEach(r => references.push(r));
    files.push({ file: name, hash: result.fileHash, documents: result.documents.length, references: (result.references || []).length });
  }
  const invoices = mergePages(documents);
  const refReport = applyReferences(invoices, references);
  return { files, invoices, references, refReport };
}

/**
 * Writes the invoices. Refuses a file whose hash is already recorded, so the
 * same workbook cannot land twice. One transaction: all or nothing.
 */
function writeDocuments(db, businessId, invoices, files, now) {
  const imported = [];
  const skipped = [];
  for (const file of files) {
    const known = driver.get(db, 'SELECT id FROM import_batches WHERE file_hash = ? AND status = ?', [file.hash, 'imported']);
    if (known) skipped.push(file.file);
  }
  const skipNames = new Set(skipped);
  const allowed = invoices.filter(doc => !skipNames.has(doc.sourceFile));
  if (!allowed.length) return { imported, skipped, refused: true };

  const categoryByName = new Map();
  const ensureCategory = name => {
    if (!name) return null;
    const k = key(name);
    if (categoryByName.has(k)) return categoryByName.get(k);
    const existing = driver.get(db, 'SELECT id, name FROM categories WHERE business_id = ? AND name = ?', [businessId, name]);
    if (existing) { categoryByName.set(k, existing); return existing; }
    const id = insert(db, 'categories', { business_id: businessId, name, description: 'من استيراد الفواتير', created_at: now });
    const value = { id, name };
    categoryByName.set(k, value);
    return value;
  };

  const supplierByName = new Map();
  const customerByName = new Map();
  const ensureParty = party => {
    if (!party || !party.name) return { id: null, name: null };
    const name = String(party.name).replace(/\s*\(.*\)\s*$/, '').trim();
    if (!name) return { id: null, name: null };
    const isSupplier = party.kind === 'supplier';
    const cache = isSupplier ? supplierByName : customerByName;
    const table = isSupplier ? 'suppliers' : 'customers';
    const k = key(name);
    if (cache.has(k)) return cache.get(k);
    const existing = driver.get(db, `SELECT id, name FROM ${table} WHERE business_id = ? AND name = ?`, [businessId, name]);
    if (existing) { cache.set(k, existing); return existing; }
    const id = insert(db, table, isSupplier
      ? { business_id: businessId, name, created_at: now }
      : { business_id: businessId, name, phone: party.phone || null, created_at: now });
    const value = { id, name };
    cache.set(k, value);
    return value;
  };

  const productByName = new Map();
  let productSeq = 0;
  const ensureProduct = (line, isPurchase) => {
    const k = key(line.name);
    if (!k) return null;
    if (productByName.has(k)) return productByName.get(k);
    const existing = driver.get(db, 'SELECT id, name FROM inventory WHERE business_id = ? AND name = ?', [businessId, line.name]);
    if (existing) { productByName.set(k, existing); return existing; }
    // a supplier price is a cost, a shop price is a selling price: they must not
    // be written into the same column
    productSeq += 1;
    const category = ensureCategory(line.category);
    const id = insert(db, 'inventory', {
      business_id: businessId,
      code: 'IMP-' + String(productSeq).padStart(4, '0') + '-' + String(Date.now()).slice(-4),
      name: line.name,
      category: category ? category.name : REVIEW_CATEGORY,
      category_id: category ? category.id : null,
      unit: line.unit || line.packageType || 'قطعة',
      stock_quantity: 0,
      min_stock_alert: 0,
      cost_price: isPurchase && line.unitPrice !== null && line.unitPrice !== undefined ? money(line.unitPrice) : null,
      selling_price: !isPurchase && line.unitPrice !== null && line.unitPrice !== undefined ? money(line.unitPrice) : null,
      selling_price_unset: isPurchase || line.unitPrice === null || line.unitPrice === undefined ? 1 : 0,
      active: 1,
      created_at: now,
      updated_at: now
    });
    const value = { id, name: line.name };
    productByName.set(k, value);
    return value;
  };

  let seq = 0;
  const placeholder = { sales: 0, purchase: 0 };
  for (const doc of allowed) {
    seq += 1;
    const isPurchase = doc.party && doc.party.kind === 'supplier';
    const party = ensureParty(doc.party);
    const number = doc.invoiceNumber || ('IMP-' + String(seq).padStart(3, '0'));
    if (!doc.invoiceNumber) placeholder[isPurchase ? 'purchase' : 'sales'] = Math.max(placeholder[isPurchase ? 'purchase' : 'sales'] || 0, seq);
    const items = doc.lines.map(line => {
      const product = ensureProduct(line, isPurchase);
      return {
        lineNo: line.lineNo, productId: product ? product.id : null, name: line.name,
        description: line.description || '', unit: line.unit || '', packageType: line.packageType || '',
        qty: line.qty, unitPrice: line.unitPrice, total: line.lineTotal, category: line.category
      };
    });
    const categoryNames = Array.from(new Set(items.map(i => i.category).filter(Boolean)));
    const mainCategory = categoryNames.find(c => c !== REVIEW_CATEGORY) || REVIEW_CATEGORY;

    const base = {
      business_id: businessId,
      invoice_number: number,
      date: doc.date,
      status: 'imported',
      subtotal: money(doc.computedTotal),
      discount: money(doc.discount || 0),
      total: money(doc.expectedTotal),
      typed_total: doc.typedTotal === null || doc.typedTotal === undefined ? null : money(doc.typedTotal),
      page_no: 1,
      pages_total: doc.pages || 1,
      source_file: doc.sourceFile + ' / ' + doc.sourceSheet,
      notes: doc.warnings.join(' | ') || null,
      items: items,
      created_at: now,
      updated_at: now
    };

    let documentId;
    let lineTable;
    if (isPurchase) {
      const cat = ensureCategory(mainCategory);
      documentId = insert(db, 'purchase_invoices', Object.assign({}, base, {
        supplier_id: party.id, supplier_name: party.name, supplier_phone: doc.party.phone || null,
        category_name: cat ? cat.name : null, category_id: cat ? cat.id : null,
        paid_amount: 0, remaining_balance: money(doc.expectedTotal)
      }));
      lineTable = 'purchase_lines';
    } else {
      // payment is only recorded when the file itself says the invoice was paid;
      // otherwise the amount is left open rather than claimed as received
      const text = ((doc.blockTitle || '') + ' ' + (doc.sourceSheet || '') + ' ' + (doc.sourceFile || ''));
      const saysPaid = /مسدد|مدفوع|سدد/.test(text);
      const paid = saysPaid ? money(doc.expectedTotal) : 0;
      base.notes = [base.notes, saysPaid ? 'مسدد حسب الملف' : 'المدفوع غير مسجل — راجع الفاتورة']
        .filter(Boolean).join(' | ');
      documentId = insert(db, 'invoices', Object.assign({}, base, {
        customer_id: party.id, customer_name: party.name, payment_method: saysPaid ? 'نقدي' : null,
        paid_amount: paid, remaining_balance: money(doc.expectedTotal - paid)
      }));
      lineTable = 'invoice_lines';
    }
    items.forEach(item => insert(db, lineTable, {
      invoice_id: documentId, business_id: businessId, line_no: item.lineNo, product_id: item.productId,
      name: item.name, description: item.description, unit: item.unit, package_type: item.packageType,
      qty: item.qty, unit_price: item.unitPrice, total: item.total
    }));
    insert(db, 'import_batches', {
      business_id: businessId, file_name: doc.sourceFile, file_hash: doc.fileHash,
      document_id: documentId, document_type: isPurchase ? 'purchase_invoice' : 'invoice',
      status: 'imported', imported_at: now,
      report: { invoiceNumber: number, lines: items.length, computedTotal: doc.computedTotal, typedTotal: doc.typedTotal, warnings: doc.warnings, pages: doc.pages || 1 }
    });
    imported.push({ file: doc.sourceFile, invoiceNumber: number, id: documentId, lines: items.length, total: money(doc.expectedTotal), type: isPurchase ? 'شراء' : 'بيع' });
  }
  // the number counter must know about the numbers that just arrived, or the
  // next invoice the shop types would reuse one of them
  [['sales', 'invoices'], ['purchase', 'purchase_invoices']].forEach(([docType, table]) => {
    const row = driver.get(db, `SELECT MAX(CAST(invoice_number AS INTEGER)) AS highest FROM ${table} WHERE business_id = ?`, [businessId]);
    const highest = Math.max(row && row.highest ? Number(row.highest) : 0, placeholder[docType] || 0);
    const current = driver.get(db, 'SELECT last_number FROM counters WHERE business_id = ? AND doc_type = ?', [businessId, docType]);
    if (!current) {
      if (highest > 0) insert(db, 'counters', { business_id: businessId, doc_type: docType, last_number: highest, updated_at: now });
    } else if (Number(current.last_number || 0) < highest) {
      driver.run(db, 'UPDATE counters SET last_number = ?, updated_at = ? WHERE business_id = ? AND doc_type = ?', [highest, now, businessId, docType]);
    }
  });

  return { imported, skipped, refused: false };
}

module.exports = { readFiles, writeDocuments, insert };
