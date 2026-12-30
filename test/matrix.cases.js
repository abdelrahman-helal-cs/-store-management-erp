/**
 * matrix.cases.js - the written test matrix, as executable cases.
 *
 * Each case runs inside the real window against the real database. A case
 * returns { ok, detail }; the runner records expected, actual and the verdict.
 *
 * The preamble defines window.__t, a small helper surface built only on the
 * app's own globals, so a case never reaches around the program.
 */
'use strict';

const PREAMBLE = `
window.__t = {
  sleep: function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); },
  reset: async function () {
    await importAllData({});
    await db.stock_balances.clear();
    await db.counters.clear();
    await db.audit_entries.clear();
    await __t.sleep(50);
  },
  product: async function (o) {
    var p = Object.assign({
      code: 'P-' + Math.floor(Math.random() * 900000 + 100000),
      name: 'صنف اختبار', stockQuantity: 10, costPrice: 100, sellingPrice: 150,
      minStockAlert: 3, unit: 'قطعة', warehouse: 'المخزن الرئيسي'
    }, o || {});
    var id = Number(await db.inventory.add(p));
    await db.stock_balances.put({ productId: id, warehouseId: 1, quantity: Number(p.stockQuantity) || 0 });
    return id;
  },
  customer: async function (o) {
    return Number(await db.customers.add(Object.assign({ name: 'عميل اختبار', phone: '01000000000', createdAt: now() }, o || {})));
  },
  stock: async function (id) { var p = await db.inventory.get(id); return p ? Number(p.stockQuantity) : null; },
  balance: async function (id) {
    var b = await db.stock_balances.where('productId').equals(id).toArray();
    return b.length ? Number(b[0].quantity) : null;
  },
  count: async function (t) { return (await db[t].toArray()).length; },
  toast: function () { return (document.getElementById('toast-container') || {}).innerText || ''; },
  clearToasts: function () { var c = document.getElementById('toast-container'); if (c) c.innerHTML = ''; },
  sell: async function (o) {
    // the customer has to exist before the form renders, or the select has no
    // option to hold the value and the sale is refused
    var custId = o.customerId;
    if (!custId) {
      var cs = await db.customers.toArray();
      custId = cs.length ? cs[0].id : await __t.customer({});
    }
    await navigateTo('new-invoice');
    await __t.sleep(450);
    document.getElementById('inv-customer').value = String(custId);
    document.getElementById('inv-payment').value = o.payment || 'cash';
    if (o.discount !== undefined) document.getElementById('inv-discount').value = String(o.discount);
    if (o.months) document.getElementById('inv-months').value = String(o.months);
    if (o.partialAmount !== undefined) {
      var pa = document.getElementById('inv-partial-amount');
      if (pa) pa.value = String(o.partialAmount);
    }
    invoiceItems.length = 0;
    (o.lines || []).forEach(function (l) { invoiceItems.push(l); });
    // the select builds the installment schedule from a change event; a test
    // has to ask for it the same way a person does
    if (typeof onPaymentMethodChange === 'function') onPaymentMethodChange();
    if (typeof calcInvoiceTotals === 'function') calcInvoiceTotals();
    await __t.sleep(120);
    await saveInvoice();
    await __t.sleep(450);
    var invs = await db.invoices.toArray();
    return invs.length ? invs[invs.length - 1] : null;
  },
  buy: async function (o) {
    await navigateTo('purchase-invoices');
    await __t.sleep(450);
    await showNewPurchaseInvoiceForm(o.editId || null);
    await __t.sleep(350);
    document.getElementById('pi-supplier-name').value = o.supplier || 'مورد اختبار';
    var lines = o.lines || [];
    for (var i = 1; i < lines.length; i++) { addPurchaseInvoiceRow(); await __t.sleep(40); }
    lines.forEach(function (l, i) {
      var n = document.getElementById('pi-item-name-' + i);
      var q = document.getElementById('pi-item-qty-' + i);
      var pr = document.getElementById('pi-item-price-' + i);
      if (n) n.value = l.name;
      if (q) q.value = String(l.qty);
      if (pr) pr.value = String(l.price);
    });
    if (o.paid !== undefined) document.getElementById('pi-paid').value = String(o.paid);
    if (o.discount !== undefined) document.getElementById('pi-discount').value = String(o.discount);
    await savePurchaseInvoice(o.editId || null);
    await __t.sleep(450);
    var rows = await db.purchase_invoices.toArray();
    return rows.length ? rows[rows.length - 1] : null;
  },
  addProductViaForm: async function (o) {
    await navigateTo('inventory');
    await __t.sleep(400);
    await showAddProductModal(o.editId || null);
    await __t.sleep(250);
    document.getElementById('prod-name').value = o.name || 'صنف';
    if (o.code) document.getElementById('prod-code').value = o.code;
    document.getElementById('prod-cost').value = String(o.cost !== undefined ? o.cost : 100);
    document.getElementById('prod-price').value = String(o.price !== undefined ? o.price : 150);
    document.getElementById('prod-qty').value = String(o.qty !== undefined ? o.qty : 5);
    if (o.minAlert !== undefined) document.getElementById('prod-min-alert').value = String(o.minAlert);
    await saveProduct(o.editId || null);
    await __t.sleep(400);
    var rows = await db.inventory.toArray();
    return rows[rows.length - 1];
  }
};
`;

const PAGES = [
  ['dashboard', 'ملخص'], ['inventory', 'الأصناف والمخزون'], ['purchase-invoices', 'فواتير المشتريات'],
  ['categories', 'الأقسام'], ['invoices', 'المبيعات'], ['new-invoice', 'فاتورة مبيعات'],
  ['installments', 'التقسيط'], ['customers', 'العملاء'], ['expenses', 'المصروفات'],
  ['reports', 'التقارير'], ['backup', 'النسخ الاحتياطي'], ['suppliers', 'الموردون'],
  ['cash', 'الخزينة'], ['businesses', 'المنشآت'], ['users', 'المستخدمون'], ['settings', 'الإعدادات']
];

const CASES = [];

PAGES.forEach(function (entry, i) {
  const page = entry[0];
  const needle = entry[1];
  CASES.push({
    id: 'S' + String(i + 1).padStart(2, '0'),
    area: 'screen',
    title: 'page ' + page + ' opens',
    expected: 'renders its own content, no error panel',
    body: `
      await __t.reset();
      await navigateTo(${JSON.stringify(page)});
      await __t.sleep(600);
      var el = document.getElementById('page-content');
      var text = el ? (el.innerText || '') : '';
      var broken = text.indexOf('خطأ في تحميل') !== -1 || text.indexOf('TypeError') !== -1;
      var hasContent = text.length > 30;
      var hasTitle = text.indexOf(${JSON.stringify(needle)}) !== -1;
      return { ok: !broken && hasContent && hasTitle, detail: 'chars=' + text.length + ' title=' + hasTitle + ' broken=' + broken };
    `
  });
});

// ------------------------------------------------------------------ edge cases
CASES.push({
  id: 'E01', area: 'edge', title: 'empty database',
  expected: 'dashboard, inventory and invoices all render empty states, all counts zero',
  body: `
    await __t.reset();
    await navigateTo('dashboard'); await __t.sleep(500);
    var dash = (document.getElementById('page-content') || {}).innerText || '';
    await navigateTo('inventory'); await __t.sleep(400);
    var inv = (document.getElementById('page-content') || {}).innerText || '';
    var counts = { invoices: await __t.count('invoices'), products: await __t.count('inventory'), customers: await __t.count('customers') };
    return { ok: counts.invoices === 0 && counts.products === 0 && dash.length > 30 && inv.indexOf('لا توجد') !== -1,
      detail: JSON.stringify(counts) + ' emptyState=' + (inv.indexOf('لا توجد') !== -1) };
  `
});

CASES.push({
  id: 'E02', area: 'edge', title: 'one row of everything',
  expected: 'one product, one customer, one cash sale: total equals price, stock reduced by one',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف وحيد', stockQuantity: 1, sellingPrice: 150 });
    await __t.customer({ name: 'عميل وحيد' });
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'صنف وحيد', qty: 1, price: 150 }] });
    var stock = await __t.stock(pid);
    return { ok: inv && Number(inv.total) === 150 && stock === 0, detail: 'total=' + (inv && inv.total) + ' stock=' + stock };
  `
});

CASES.push({
  id: 'E03', area: 'edge', title: 'very large amounts',
  expected: '3 x 999,999.99 is stored as 2,999,999.97 with no rounding loss',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 10, sellingPrice: 999999.99 });
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'غالي', qty: 3, price: 999999.99 }] });
    var stored = inv ? Number(inv.total) : null;
    var shown = inv ? formatCurrency(inv.total) : '';
    return { ok: stored === 2999999.97, detail: 'stored=' + stored + ' shown=' + shown };
  `
});

CASES.push({
  id: 'E04', area: 'edge', title: 'long Arabic text and mixed RTL',
  expected: 'a 120-character Arabic name with Latin and a quote is stored whole and rendered as text, not markup',
  body: `
    await __t.reset();
    var longName = 'شاشة سامسونج 65 بوصة Neo QLED موديل QN90C مع ضمان خمس سنوات وتركيب مجاني وحامل جداري "<script>alert(1)</script>" وخدمة توصيل داخل القاهرة والجيزة';
    var p = await __t.addProductViaForm({ name: longName, code: 'LONG-1', qty: 2 });
    await __t.sleep(300);
    var row = await db.inventory.get(p.id);
    await navigateTo('inventory'); await __t.sleep(500);
    var html = (document.getElementById('page-content') || {}).innerHTML || '';
    var injected = html.indexOf('<script>alert(1)</script>') !== -1;
    return { ok: row && row.name === longName && !injected,
      detail: 'len=' + (row ? row.name.length : 0) + ' injected=' + injected };
  `
});

CASES.push({
  id: 'E05', area: 'edge', title: 'duplicate product code',
  expected: 'the second save is refused with an Arabic message and no second row is created',
  body: `
    await __t.reset();
    await __t.addProductViaForm({ name: 'أول', code: 'DUP-1', qty: 1 });
    __t.clearToasts();
    await __t.addProductViaForm({ name: 'ثاني', code: 'DUP-1', qty: 1 });
    var n = await __t.count('inventory');
    var toast = __t.toast();
    return { ok: n === 1 && toast.indexOf('مستخدم') !== -1, detail: 'rows=' + n + ' toast=' + toast.slice(0, 60) };
  `
});

CASES.push({
  id: 'E06', area: 'edge', title: 'duplicate customer name',
  expected: 'allowed (names are not unique); both records exist and nothing breaks',
  body: `
    await __t.reset();
    await __t.customer({ name: 'محمد علي' });
    await __t.customer({ name: 'محمد علي' });
    var n = await __t.count('customers');
    await navigateTo('customers'); await __t.sleep(400);
    var text = (document.getElementById('page-content') || {}).innerText || '';
    return { ok: n === 2 && text.indexOf('خطأ') === -1, detail: 'customers=' + n };
  `
});

CASES.push({
  id: 'E07', area: 'edge', title: 'quantity above stock',
  expected: 'sale refused in Arabic, no invoice written, stock and movements unchanged',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 2 });
    __t.clearToasts();
    var before = await __t.count('invoices');
    var movesBefore = await __t.count('stock_movements');
    await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 99, price: 100 }] });
    var after = await __t.count('invoices');
    var movesAfter = await __t.count('stock_movements');
    var stock = await __t.stock(pid);
    var toast = __t.toast();
    return { ok: before === after && movesBefore === movesAfter && stock === 2 && toast.indexOf('أكبر من المتاح') !== -1,
      detail: 'invoices ' + before + '->' + after + ' stock=' + stock + ' toast=' + toast.slice(0, 80) };
  `
});

CASES.push({
  id: 'E08', area: 'edge', title: 'zero price sale',
  expected: 'a line with a name and zero price is accepted, total zero, invoice paid',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 3, sellingPrice: 0 });
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'هدية', qty: 1, price: 0 }] });
    return { ok: inv && Number(inv.total) === 0 && inv.status === 'paid', detail: 'total=' + (inv && inv.total) + ' status=' + (inv && inv.status) };
  `
});

CASES.push({
  id: 'E09', area: 'edge', title: 'negative discount',
  expected: 'a negative discount cannot raise the total: it is treated as zero',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5, sellingPrice: 100 });
    var inv = await __t.sell({ discount: -50, lines: [{ productId: pid, name: 'صنف', qty: 1, price: 100 }] });
    return { ok: inv && Number(inv.total) === 100, detail: 'total=' + (inv && inv.total) };
  `
});

CASES.push({
  id: 'E10', area: 'edge', title: 'past and future dates',
  expected: 'a 2020 purchase and a 2030 sale are both stored with their own date and the screens still open',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5 });
    await __t.buy({ supplier: 'مورد قديم', lines: [{ name: 'صنف', qty: 1, price: 100 }] });
    var rows = await db.purchase_invoices.toArray();
    await db.purchase_invoices.update(rows[0].id, { date: '2020-01-01' });
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 1, price: 100 }] });
    await db.invoices.update(inv.id, { date: '2030-12-31' });
    await navigateTo('reports'); await __t.sleep(600);
    var text = (document.getElementById('page-content') || {}).innerText || '';
    var old = await db.purchase_invoices.get(rows[0].id);
    return { ok: old.date === '2020-01-01' && text.indexOf('خطأ') === -1, detail: 'purchase date=' + old.date + ' reports chars=' + text.length };
  `
});

CASES.push({
  id: 'E11', area: 'edge', title: 'one line and twenty lines',
  expected: 'a 20-line purchase totals exactly the sum of its lines',
  body: `
    await __t.reset();
    var lines = [];
    for (var i = 1; i <= 20; i++) lines.push({ name: 'بند ' + i, qty: i, price: 10 });
    var pur = await __t.buy({ supplier: 'مورد كبير', lines: lines });
    var expected = 0;
    for (var j = 1; j <= 20; j++) expected += j * 10;
    return { ok: pur && Number(pur.total) === expected && (pur.items || []).length === 20,
      detail: 'total=' + (pur && pur.total) + ' expected=' + expected + ' lines=' + (pur && (pur.items || []).length) };
  `
});

CASES.push({
  id: 'E12', area: 'edge', title: 'decimal quantity and price',
  expected: '1.5 x 12.34 is stored as 18.51 and the stock moves by 1.5',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 10, sellingPrice: 12.34 });
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 1.5, price: 12.34 }] });
    var stock = await __t.stock(pid);
    return { ok: inv && Number(inv.total) === 18.51 && stock === 8.5, detail: 'total=' + (inv && inv.total) + ' stock=' + stock };
  `
});

CASES.push({
  id: 'E13', area: 'edge', title: 'purchase line with no matching product',
  expected: 'saved as free text, stock unchanged, the toast says the lines are not linked',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 4 });
    __t.clearToasts();
    await __t.buy({ supplier: 'مورد', lines: [{ name: 'شيء غير مسجل', qty: 7, price: 50 }] });
    var stock = await __t.stock(pid);
    var toast = __t.toast();
    var pur = (await db.purchase_invoices.toArray())[0];
    return { ok: pur && Number(pur.total) === 350 && stock === 4 && toast.indexOf('غير مرتبطة') !== -1,
      detail: 'total=' + (pur && pur.total) + ' stock=' + stock + ' toast=' + toast.slice(0, 50) };
  `
});

// ------------------------------------------------------------------ business rules
CASES.push({
  id: 'B01', area: 'business', title: 'cash sale end to end',
  expected: 'stock -2, one movement out, paid = total, remaining 0, counter advanced by one',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 10, sellingPrice: 150 });
    var before = await db.counters.get([1, 'sales']);
    var inv = await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 2, price: 150 }] });
    var stock = await __t.stock(pid);
    var bal = await __t.balance(pid);
    var moves = await db.stock_movements.where('productId').equals(pid).toArray();
    var outs = moves.filter(function (m) { return m.type === 'out' && m.sourceType === 'invoice'; }).length;
    var after = await db.counters.get([1, 'sales']);
    var okNumber = /^TV-\\d{8}-\\d{4}$/.test(inv.invoiceNumber);
    return { ok: stock === 8 && bal === 8 && outs === 1 && Number(inv.paidAmount) === 300 && Number(inv.remainingBalance) === 0 && okNumber && (!before || Number(after.lastNumber) === Number(before.lastNumber) + 1),
      detail: 'stock=' + stock + ' bal=' + bal + ' paid=' + inv.paidAmount + ' number=' + inv.invoiceNumber };
  `
});

CASES.push({
  id: 'B02', area: 'business', title: 'installment sale',
  expected: 'plan created with 4 payments summing to the remaining 400, paid = down payment 100',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5, sellingPrice: 500 });
    var inv = await __t.sell({ payment: 'installment', months: 4, partialAmount: 100, lines: [{ productId: pid, name: 'صنف', qty: 1, price: 500 }] });
    var plans = await db.installments.toArray();
    var plan = plans[0];
    var sum = plan ? (plan.payments || []).reduce(function (s, p) { return s + Number(p.amount || 0); }, 0) : 0;
    return { ok: plans.length === 1 && Math.abs(sum - 400) < 0.05 && Number(inv.paidAmount) === 100 && Number(inv.remainingBalance) === 400,
      detail: 'plans=' + plans.length + ' sum=' + sum + ' paid=' + (inv && inv.paidAmount) + ' remaining=' + (inv && inv.remainingBalance) };
  `
});

CASES.push({
  id: 'B03', area: 'business', title: 'installment payment',
  expected: 'paying the first installment raises the paid amount and lowers the remaining balance by the installment value',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5, sellingPrice: 500 });
    var inv = await __t.sell({ payment: 'installment', months: 4, partialAmount: 100, lines: [{ productId: pid, name: 'صنف', qty: 1, price: 500 }] });
    var plan = (await db.installments.toArray())[0];
    var first = plan.payments[0].amount;
    await payInstallment(plan.id, 0);
    await __t.sleep(400);
    var after = await db.invoices.get(inv.id);
    var paid = Number(after.paidAmount);
    return { ok: Math.abs(paid - (100 + first)) < 0.05, detail: 'paid=' + paid + ' expected=' + (100 + first) + ' remaining=' + after.remainingBalance };
  `
});

CASES.push({
  id: 'B04', area: 'business', title: 'purchase posts stock and cost',
  expected: 'stock +5, weighted cost updated, one movement in, counter advanced',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف مخزون', stockQuantity: 5, costPrice: 100 });
    var before = await db.counters.get([1, 'purchase']);
    var pur = await __t.buy({ supplier: 'مورد', lines: [{ name: 'صنف مخزون', qty: 5, price: 200 }] });
    var p = await db.inventory.get(pid);
    var bal = await __t.balance(pid);
    var after = await db.counters.get([1, 'purchase']);
    var expectedCost = (5 * 100 + 5 * 200) / 10;
    return { ok: Number(p.stockQuantity) === 10 && bal === 10 && Math.abs(Number(p.costPrice) - expectedCost) < 0.01 && (!before || Number(after.lastNumber) === Number(before.lastNumber) + 1),
      detail: 'stock=' + p.stockQuantity + ' cost=' + p.costPrice + ' expectedCost=' + expectedCost + ' bal=' + bal };
  `
});

CASES.push({
  id: 'B05', area: 'business', title: 'purchase edit reverses before re-posting',
  expected: 'editing 5 to 8 leaves stock at 13 (5 + 8), not 18, and never double counts',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف تعديل', stockQuantity: 5, costPrice: 100 });
    var pur = await __t.buy({ supplier: 'مورد', lines: [{ name: 'صنف تعديل', qty: 5, price: 200 }] });
    var afterFirst = await __t.stock(pid);
    await __t.buy({ editId: pur.id, supplier: 'مورد', lines: [{ name: 'صنف تعديل', qty: 8, price: 200 }] });
    var afterEdit = await __t.stock(pid);
    var bal = await __t.balance(pid);
    return { ok: afterFirst === 10 && afterEdit === 13 && bal === 13,
      detail: 'afterFirst=' + afterFirst + ' afterEdit=' + afterEdit + ' balance=' + bal };
  `
});

CASES.push({
  id: 'B06', area: 'business', title: 'purchase delete reverses its stock',
  expected: 'deleting the purchase returns stock to where it was and records the reversal',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف حذف', stockQuantity: 5, costPrice: 100 });
    var pur = await __t.buy({ supplier: 'مورد', lines: [{ name: 'صنف حذف', qty: 4, price: 100 }] });
    var mid = await __t.stock(pid);
    await confirmDeletePurchaseInvoice(pur.id);
    await __t.sleep(500);
    var after = await __t.stock(pid);
    var bal = await __t.balance(pid);
    var left = await __t.count('purchase_invoices');
    return { ok: mid === 9 && after === 5 && bal === 5 && left === 0, detail: 'mid=' + mid + ' after=' + after + ' balance=' + bal + ' purchases=' + left };
  `
});

CASES.push({
  id: 'B07', area: 'business', title: 'stock count writes a reconciliation',
  expected: 'counted 3 against 5 stores 3, one count movement, one audit entry, balance in step',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف جرد', stockQuantity: 5 });
    await navigateTo('inventory'); await __t.sleep(500);
    await showStockCountModal(); await __t.sleep(300);
    document.getElementById('count-' + pid).value = '3';
    await saveStockCount(); await __t.sleep(500);
    var stock = await __t.stock(pid);
    var bal = await __t.balance(pid);
    var moves = (await db.stock_movements.where('productId').equals(pid).toArray()).filter(function (m) { return m.sourceType === 'count'; });
    var audits = await db.audit_entries.where('action').equals('stock-count').toArray();
    return { ok: stock === 3 && bal === 3 && moves.length === 1 && audits.length === 1, detail: 'stock=' + stock + ' balance=' + bal + ' countMoves=' + moves.length + ' audit=' + audits.length };
  `
});

CASES.push({
  id: 'B08', area: 'business', title: 'category rename follows its products',
  expected: 'renaming a category updates every product that used it and leaves no product pointing at the old name',
  body: `
    await __t.reset();
    var catId = Number(await db.categories.add({ name: 'قسم قديم', description: '', createdAt: now() }));
    await __t.product({ name: 'صنف أ', category: 'قسم قديم' });
    await __t.product({ name: 'صنف ب', category: 'قسم قديم' });
    await showAddCategoryModal(catId); await __t.sleep(300);
    document.getElementById('cat-name').value = 'قسم جديد';
    await saveCategory(catId); await __t.sleep(500);
    var products = await db.inventory.toArray();
    var old = products.filter(function (p) { return p.category === 'قسم قديم'; }).length;
    var fresh = products.filter(function (p) { return p.category === 'قسم جديد'; }).length;
    return { ok: old === 0 && fresh === 2, detail: 'old=' + old + ' new=' + fresh };
  `
});

CASES.push({
  id: 'B09', area: 'business', title: 'archive instead of delete',
  expected: 'a product with history cannot be deleted; archiving hides it from pickers and keeps its invoices',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف مؤرشف', stockQuantity: 5, sellingPrice: 100 });
    await __t.sell({ lines: [{ productId: pid, name: 'صنف مؤرشف', qty: 1, price: 100 }] });
    await navigateTo('inventory'); await __t.sleep(400);
    await deleteProduct(pid); await __t.sleep(300);
    var blocked = ((document.getElementById('modal-content') || {}).innerText || '').indexOf('لا يمكن حذف') !== -1;
    await archiveProduct(pid); await __t.sleep(500);
    var p = await db.inventory.get(pid);
    var active = await activeProducts();
    var stillListed = active.some(function (x) { return Number(x.id) === Number(pid); });
    var invoices = await __t.count('invoices');
    await restoreProduct(pid); await __t.sleep(400);
    var back = await db.inventory.get(pid);
    return { ok: blocked && p.active === 0 && !stillListed && invoices === 1 && back.active === 1,
      detail: 'blocked=' + blocked + ' archived=' + p.active + ' listed=' + stillListed + ' invoices=' + invoices + ' restored=' + back.active };
  `
});

CASES.push({
  id: 'B10', area: 'business', title: 'sale delete returns stock and removes its plan',
  expected: 'deleting an installment sale restores the stock and leaves no installment plan behind',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5, sellingPrice: 500 });
    var inv = await __t.sell({ payment: 'installment', months: 3, partialAmount: 100, lines: [{ productId: pid, name: 'صنف', qty: 1, price: 500 }] });
    await deleteInvoice(inv.id); await __t.sleep(300);
    document.getElementById('confirm-del-inv-btn').click();
    await __t.sleep(700);
    var stock = await __t.stock(pid);
    var plans = await __t.count('installments');
    var invoices = await __t.count('invoices');
    return { ok: stock === 5 && plans === 0 && invoices === 0, detail: 'stock=' + stock + ' plans=' + plans + ' invoices=' + invoices };
  `
});

CASES.push({
  id: 'B11', area: 'business', title: 'reports read the same source as the documents',
  expected: 'dashboard totals equal the sums computed straight from the rows',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 20, sellingPrice: 100 });
    await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 2, price: 100 }] });
    await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 1, price: 100 }] });
    await db.expenses.add({ category: 'other', amount: 50, date: today(), description: 'مصروف', createdAt: now() });
    var invoices = await db.invoices.toArray();
    var expenses = await db.expenses.toArray();
    var salesSum = invoices.reduce(function (s, i) { return s + Number(i.total || 0); }, 0);
    var expenseSum = expenses.reduce(function (s, e) { return s + Number(e.amount || 0); }, 0);
    await navigateTo('dashboard'); await __t.sleep(700);
    var text = (document.getElementById('page-content') || {}).innerText || '';
    var salesShown = text.indexOf(String(salesSum)) !== -1;
    var stockSum = (await db.inventory.toArray()).reduce(function (s, p) { return s + Number(p.stockQuantity || 0); }, 0);
    var stockShown = text.indexOf(String(stockSum)) !== -1;
    return { ok: salesSum === 300 && salesShown && stockShown && expenseSum === 50,
      detail: 'sales=' + salesSum + ' shown=' + salesShown + ' stock=' + stockSum + ' shown=' + stockShown };
  `
});

CASES.push({
  id: 'B12', area: 'business', title: 'refund document', gap: true,
  expected: 'NOT IMPLEMENTED: there is no refund document; a return is done by deleting the invoice',
  body: `
    await __t.reset();
    var fns = Object.keys(window).filter(function (k) { return /refund|return/i.test(k); });
    return { ok: false, detail: 'no refund function exists; delete-invoice is the only return path (' + fns.length + ' matches)' };
  `
});

// ------------------------------------------------------------------ failure paths
CASES.push({
  id: 'F01', area: 'failure', title: 'stock cannot go below zero',
  expected: 'applyStockChange refuses with an Arabic message naming the product and both numbers',
  body: `
    await __t.reset();
    var pid = await __t.product({ name: 'صنف حرج', stockQuantity: 2 });
    var msg = '';
    try { await applyStockChange({ productId: pid, delta: -5, reason: 'اختبار' }); }
    catch (e) { msg = String(e && e.message || e); }
    var stock = await __t.stock(pid);
    return { ok: stock === 2 && msg.indexOf('STOCK:') !== -1 && msg.indexOf('أكبر من المتاح') !== -1,
      detail: 'stock=' + stock + ' message=' + msg.slice(0, 70) };
  `
});

CASES.push({
  id: 'F02', area: 'failure', title: 'stock count ignores an empty or invalid box',
  expected: 'a cleared count box changes nothing and reports no difference',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 5 });
    await navigateTo('inventory'); await __t.sleep(500);
    await showStockCountModal(); await __t.sleep(300);
    document.getElementById('count-' + pid).value = '';
    __t.clearToasts();
    await saveStockCount(); await __t.sleep(400);
    var stock = await __t.stock(pid);
    var toast = __t.toast();
    return { ok: stock === 5 && toast.indexOf('مطابقة') !== -1, detail: 'stock=' + stock + ' toast=' + toast.slice(0, 40) };
  `
});

CASES.push({
  id: 'F03', area: 'failure', title: 'a failed sale leaves nothing behind',
  expected: 'after a refused sale the invoice count, movement count and stock are exactly as before',
  body: `
    await __t.reset();
    var pid = await __t.product({ stockQuantity: 1 });
    var invBefore = await __t.count('invoices');
    var movBefore = await __t.count('stock_movements');
    await __t.sell({ lines: [{ productId: pid, name: 'صنف', qty: 5, price: 100 }] });
    var invAfter = await __t.count('invoices');
    var movAfter = await __t.count('stock_movements');
    return { ok: invBefore === invAfter && movBefore === movAfter, detail: 'invoices ' + invBefore + '->' + invAfter + ' movements ' + movBefore + '->' + movAfter };
  `
});

module.exports = { PREAMBLE, CASES };
