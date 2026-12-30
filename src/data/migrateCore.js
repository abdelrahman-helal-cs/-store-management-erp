/**
 * migrateCore.js - the v4 to v5 data migration, as a pure function.
 *
 * It receives a "store" object and knows nothing about SQLite, the DOM or
 * Electron, so the same code runs inside the real database transaction and
 * inside a test. The store interface is:
 *   table(name) -> { toArray, get, put, bulkPut, count }
 *
 * The migration only adds. It never deletes a record and never rewrites a value
 * the old program stored, so the running UI keeps reading what it read before.
 */
'use strict';

function nowISO() {
  return new Date().toISOString();
}
function text(v) {
  return (v === null || v === undefined) ? '' : String(v).trim();
}
function num(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}
function trailingNumber(value) {
  const m = String(value || '').match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

async function migrateToV5(store, opts) {
  opts = opts || {};
  const businessId = opts.businessId || 1;
  const stamp = opts.now || nowISO();
  const T = name => store.table(name);

  const report = { version: 5, businessId, created: {}, updated: {}, warnings: [] };

  // ------------------------------------------------------------- 1. business
  const settings = await T('settings').toArray();
  const invoicesRaw = await T('invoices').toArray();
  const setting = (key, fallback) => {
    const row = settings.filter(s => s && s.key === key)[0];
    return row && row.value !== undefined && row.value !== null && row.value !== '' ? row.value : fallback;
  };

  const businesses = await T('businesses').toArray();
  let business = businesses.filter(b => b && b.id === businessId)[0];
  if (!business) {
    business = {
      id: businessId,
      name: text(setting('storeName', 'النشاط الرئيسي')),
      type: 'general',
      currency: 'EGP',
      phone: text(setting('storePhone', '')),
      address: text(setting('storeAddress', '')),
      active: true,
      createdAt: stamp
    };
    await T('businesses').put(business);
    report.created.business = 1;
  }
  if (!settings.some(s => s && s.key === 'activeBusinessId')) {
    await T('settings').put({ key: 'activeBusinessId', value: String(businessId) });
    report.created.activeBusinessSetting = 1;
  }

  // ------------------------------------------------------------- 2. accounts
  const accounts = await T('business_accounts').toArray();
  if (!accounts.some(a => a && a.businessId === businessId)) {
    await T('business_accounts').put({
      businessId, name: 'الصندوق الرئيسي', kind: 'cash', openingBalance: 0, createdAt: stamp
    });
    report.created.accounts = 1;
  }

  // ---------------------------------------------------------------- 3. users
  const users = await T('users').toArray();
  let owner = users.filter(u => u && u.role === 'Administrator')[0];
  if (!owner) {
    owner = {
      userName: 'owner', fullName: '', role: 'Administrator', active: true,
      passwordHash: null, mustSetPassword: true, createdAt: stamp
    };
    await T('users').put(owner);
    report.created.ownerUser = 1;
    report.warnings.push('owner user created without a password: it has to be set on first run');
  }
  const links = await T('user_business').toArray();
  if (!links.some(l => l && l.userId === owner.id && l.businessId === businessId)) {
    await T('user_business').put({ userId: owner.id, businessId, role: 'Administrator' });
    report.created.userBusiness = 1;
  }

  // ----------------------------------------------------------- 4. warehouses
  const warehouses = await T('warehouses').toArray();
  const warehouseByName = {};
  warehouses.forEach(w => { if (w && w.businessId === businessId) warehouseByName[text(w.name)] = w.id; });
  const ensureWarehouse = async name => {
    const key = text(name) || 'المخزن الرئيسي';
    if (warehouseByName[key]) return warehouseByName[key];
    const row = { businessId, name: key, active: true, createdAt: stamp };
    await T('warehouses').put(row);
    warehouseByName[key] = row.id;
    report.created.warehouses = (report.created.warehouses || 0) + 1;
    return row.id;
  };
  await ensureWarehouse('المخزن الرئيسي');

  // ----------------------------------------------------------- 5. categories
  const categories = await T('categories').toArray();
  const categoryByName = {};
  const categoryWrites = [];
  categories.forEach(c => {
    if (!c) return;
    if (c.businessId == null) { c.businessId = businessId; categoryWrites.push(c); }
    if (text(c.name)) categoryByName[text(c.name)] = c.id;
  });
  if (categoryWrites.length) {
    await T('categories').bulkPut(categoryWrites);
    report.updated.categories = categoryWrites.length;
  }

  // ------------------------------------------------------- 6. products, stock
  const products = await T('inventory').toArray();
  const productWrites = [];
  const balanceWrites = [];
  for (const prod of products) {
    if (!prod) continue;
    let touched = false;
    if (prod.businessId == null) { prod.businessId = businessId; touched = true; }
    const catName = text(prod.category);
    if (prod.categoryId == null && catName && categoryByName[catName]) {
      prod.categoryId = categoryByName[catName];
      touched = true;
    }
    const wid = await ensureWarehouse(prod.warehouse || 'المخزن الرئيسي');
    if (prod.warehouseId == null) { prod.warehouseId = wid; touched = true; }
    if (touched) productWrites.push(prod);
    balanceWrites.push({
      productId: prod.id, warehouseId: wid, businessId,
      quantity: num(prod.stockQuantity), updatedAt: stamp
    });
  }
  if (productWrites.length) {
    await T('inventory').bulkPut(productWrites);
    report.updated.products = productWrites.length;
  }
  const balances = await T('stock_balances').toArray();
  const balanceKeys = {};
  balances.forEach(b => { if (b) balanceKeys[b.productId + ':' + b.warehouseId] = true; });
  const newBalances = balanceWrites.filter(b => !balanceKeys[b.productId + ':' + b.warehouseId]);
  if (newBalances.length) {
    await T('stock_balances').bulkPut(newBalances);
    report.created.stockBalances = newBalances.length;
  }

  // ------------------------------- 6b. make the ledger explain every balance
  // The old program wrote movements for some sales and not others, so the
  // stock figure and the ledger can disagree. The figure is what the shop
  // counts, so it is kept, and the difference is written as one adjustment
  // movement with a reason. Nothing is guessed and nothing is silent.
  const movements = await T('stock_movements').toArray();
  const ledger = {};
  movements.forEach(m => {
    if (!m || m.productId === undefined) return;
    const qty = num(m.qty);
    const sign = text(m.type) === 'out' ? -1 : 1;
    ledger[m.productId] = (ledger[m.productId] || 0) + sign * qty;
  });
  const adjustments = [];
  for (const prod of products) {
    if (!prod) continue;
    const counted = num(prod.stockQuantity);
    const fromLedger = ledger[prod.id] || 0;
    const difference = Math.round((counted - fromLedger) * 1000) / 1000;
    if (Math.abs(difference) < 0.001) continue;
    adjustments.push({
      businessId,
      productId: prod.id,
      warehouseId: prod.warehouseId || null,
      type: difference > 0 ? 'in' : 'out',
      qty: Math.abs(difference),
      reason: 'تسوية ترحيل: الفرق بين الرصيد المسجل وحركات المخزون',
      sourceType: 'migration',
      sourceId: null,
      date: stamp.slice(0, 10),
      createdAt: stamp
    });
  }
  if (adjustments.length) {
    await T('stock_movements').bulkPut(adjustments);
    report.created.stockAdjustments = adjustments.length;
    report.warnings.push(adjustments.length + ' stock adjustment movement(s) written: the stored stock figure '
      + 'did not match the movement ledger for those products');
  }

  // ------------------------------------------------------------ 7. suppliers
  const purchases = await T('purchase_invoices').toArray();
  const suppliers = await T('suppliers').toArray();
  const supplierByName = {};
  suppliers.forEach(s => { if (s && s.businessId === businessId) supplierByName[text(s.name)] = s.id; });
  const purchaseWrites = [];
  for (const pinv of purchases) {
    if (!pinv) continue;
    const sname = text(pinv.supplierName);
    if (sname && !supplierByName[sname]) {
      const sup = {
        businessId, name: sname, phone: text(pinv.supplierPhone),
        address: '', notes: '', createdAt: stamp
      };
      await T('suppliers').put(sup);
      supplierByName[sname] = sup.id;
      report.created.suppliers = (report.created.suppliers || 0) + 1;
    }
    let changed = false;
    if (pinv.businessId == null) { pinv.businessId = businessId; changed = true; }
    if (pinv.supplierId == null && sname && supplierByName[sname]) {
      pinv.supplierId = supplierByName[sname];
      changed = true;
    }
    if (pinv.categoryId == null && text(pinv.categoryName) && categoryByName[text(pinv.categoryName)]) {
      pinv.categoryId = categoryByName[text(pinv.categoryName)];
      changed = true;
    }
    if (changed) purchaseWrites.push(pinv);
  }
  if (purchaseWrites.length) {
    await T('purchase_invoices').bulkPut(purchaseWrites);
    report.updated.purchaseInvoices = purchaseWrites.length;
  }

  // ------------------------------------- 8. purchase lines from the items array
  const existingLines = await T('purchase_lines').toArray();
  const linesByInvoice = {};
  existingLines.forEach(l => {
    if (l && l.invoiceId !== undefined) linesByInvoice[l.invoiceId] = (linesByInvoice[l.invoiceId] || 0) + 1;
  });
  const lineWrites = [];
  for (const doc of purchases) {
    if (!doc || !Array.isArray(doc.items) || !doc.items.length) continue;
    if (linesByInvoice[doc.id]) continue; // already exploded: keep it idempotent
    doc.items.forEach((it, k) => {
      it = it || {};
      lineWrites.push({
        invoiceId: doc.id, businessId, lineNo: k + 1, productId: null,
        name: text(it.name), description: text(it.description),
        unit: text(it.unit) || 'قطعة', packageType: text(it.packageType),
        qty: num(it.qty), unitPrice: num(it.unitPrice),
        total: num(it.total) || num(it.qty) * num(it.unitPrice),
        notes: text(it.notes)
      });
    });
  }
  if (lineWrites.length) {
    await T('purchase_lines').bulkPut(lineWrites);
    report.created.purchaseLines = lineWrites.length;
  }

  // ----------------------------- 8b. sales lines from the invoices items array
  const existingSalesLines = await T('invoice_lines').toArray();
  const salesLinesByInvoice = {};
  existingSalesLines.forEach(l => {
    if (l && l.invoiceId !== undefined) salesLinesByInvoice[l.invoiceId] = (salesLinesByInvoice[l.invoiceId] || 0) + 1;
  });
  const salesLineWrites = [];
  for (const doc of invoicesRaw) {
    if (!doc || !Array.isArray(doc.items) || !doc.items.length) continue;
    if (salesLinesByInvoice[doc.id]) continue;
    doc.items.forEach((it, k) => {
      it = it || {};
      salesLineWrites.push({
        invoiceId: doc.id, businessId, lineNo: k + 1, productId: it.productId || null,
        name: text(it.name), description: text(it.description),
        unit: text(it.unit) || 'قطعة', packageType: text(it.packageType),
        qty: num(it.qty), unitPrice: num(it.unitPrice || it.price),
        total: num(it.total) || num(it.qty) * num(it.unitPrice || it.price),
        notes: text(it.notes)
      });
    });
  }
  if (salesLineWrites.length) {
    await T('invoice_lines').bulkPut(salesLineWrites);
    report.created.invoiceLines = salesLineWrites.length;
  }

  // ------------------------------------------- 9. remaining business stamps
  for (const name of ['customers', 'invoices', 'installments', 'expenses', 'stock_movements']) {
    const rows = await T(name).toArray();
    const changedRows = rows.filter(r => r && r.businessId == null);
    changedRows.forEach(r => { r.businessId = businessId; });
    if (changedRows.length) {
      await T(name).bulkPut(changedRows);
      report.updated[name] = changedRows.length;
    }
  }

  // ------------------------------------------------------------ 10. counters
  const counters = await T('counters').toArray();
  const counterKeys = {};
  counters.forEach(c => { if (c) counterKeys[c.businessId + ':' + c.docType] = true; });
  const highest = { sales: 0, purchase: 0 };
  invoicesRaw.forEach(inv => { if (inv) highest.sales = Math.max(highest.sales, trailingNumber(inv.invoiceNumber)); });
  purchases.forEach(inv => { if (inv) highest.purchase = Math.max(highest.purchase, trailingNumber(inv.invoiceNumber)); });
  const counterWrites = Object.keys(highest)
    .filter(docType => !counterKeys[businessId + ':' + docType])
    .map(docType => ({
      businessId, docType, lastNumber: highest[docType], lastDate: null, updatedAt: stamp
    }));
  if (counterWrites.length) {
    await T('counters').bulkPut(counterWrites);
    report.created.counters = counterWrites.length;
  }

  // ------------------------------- 10b. does the ledger agree with the invoices?
  // The old program did not always write a movement when it saved a sale, so
  // the movement ledger can under-count what the invoices say was sold. This is
  // reported, never corrected: only the shop knows the real count.
  const soldByProduct = {};
  invoicesRaw.forEach(inv => {
    if (!inv || /cancel/i.test(text(inv.status))) return;
    (inv.items || []).forEach(it => {
      if (!it || it.productId === undefined || it.productId === null) return;
      soldByProduct[it.productId] = (soldByProduct[it.productId] || 0) + num(it.qty);
    });
  });
  const outByProduct = {};
  movements.forEach(m => {
    if (!m || m.productId === undefined) return;
    if (text(m.type) !== 'out') return;
    outByProduct[m.productId] = (outByProduct[m.productId] || 0) + num(m.qty);
  });
  Object.keys(soldByProduct).forEach(pid => {
    const sold = Math.round(soldByProduct[pid] * 1000) / 1000;
    const out = Math.round((outByProduct[pid] || 0) * 1000) / 1000;
    if (Math.abs(sold - out) > 0.001) {
      const product = products.filter(p => p && p.id === Number(pid))[0];
      report.warnings.push('product ' + pid + (product ? ' (' + text(product.name) + ')' : '') +
        ': the invoices account for ' + sold + ' unit(s) sold but the movement ledger records ' + out +
        ' unit(s) out; the stored stock figure was kept as it is, so the physical count needs checking');
    }
  });

  // --------------------------------------------------------- 11. duplicates
  const seen = {};
  invoicesRaw.forEach(inv => {
    if (!inv) return;
    const key = text(inv.invoiceNumber);
    if (!key) return;
    if (seen[key]) {
      report.warnings.push('duplicate sales invoice number ' + key + ' (ids ' + seen[key] + ' and ' + inv.id + ')');
    } else {
      seen[key] = inv.id;
    }
  });

  // -------------------------------------------------------------- 12. audit
  await T('audit_entries').put({
    businessId, entity: 'database', entityId: null, action: 'migrate',
    detail: 'schema 4 to 5', at: stamp
  });
  report.created.auditEntry = 1;

  return report;
}

module.exports = { migrateToV5, trailingNumber };
