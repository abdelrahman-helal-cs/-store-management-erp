/**
 * tables.js - the single description of every table.
 *
 * The DDL is generated from this list, and so is the row<->object mapping, so
 * a column cannot exist in one place and be missing in the other. Every column
 * is snake_case in SQL and camelCase in the program.
 *
 * Fields the program does not model yet are kept in extra_json and handed back
 * unchanged on read, so migrating never loses a value the old app stored.
 */
'use strict';

const T = (name, columns, opts) => Object.assign({ name, columns, json: [], pk: 'id' }, opts || {});

const TABLES = [
  T('businesses', [
    ['name', 'TEXT NOT NULL'], ['type', 'TEXT'], ['currency', 'TEXT'], ['phone', 'TEXT'],
    ['address', 'TEXT'], ['active', 'INTEGER'], ['created_at', 'TEXT']
  ]),
  T('business_accounts', [
    ['business_id', 'INTEGER NOT NULL'], ['name', 'TEXT'], ['kind', 'TEXT'],
    ['opening_balance', 'REAL'], ['created_at', 'TEXT']
  ]),
  T('users', [
    ['user_name', 'TEXT'], ['full_name', 'TEXT'], ['role', 'TEXT'], ['active', 'INTEGER'],
    ['password_hash', 'TEXT'], ['password_salt', 'TEXT'], ['must_set_password', 'INTEGER'],
    ['created_at', 'TEXT']
  ]),
  T('user_business', [
    ['user_id', 'INTEGER NOT NULL'], ['business_id', 'INTEGER NOT NULL'], ['role', 'TEXT']
  ], { pk: null, primaryKey: ['user_id', 'business_id'] }),
  T('audit_entries', [
    ['business_id', 'INTEGER'], ['entity', 'TEXT'], ['entity_id', 'INTEGER'], ['action', 'TEXT'],
    ['detail', 'TEXT'], ['user_id', 'INTEGER'], ['at', 'TEXT']
  ]),
  T('settings', [
    ['key', 'TEXT'], ['value', 'TEXT']
  ], { pk: 'key' }),

  T('categories', [
    ['business_id', 'INTEGER'], ['name', 'TEXT'], ['description', 'TEXT'], ['created_at', 'TEXT']
  ]),
  T('suppliers', [
    ['business_id', 'INTEGER'], ['name', 'TEXT'], ['phone', 'TEXT'], ['address', 'TEXT'],
    ['notes', 'TEXT'], ['created_at', 'TEXT']
  ]),
  T('warehouses', [
    ['business_id', 'INTEGER'], ['name', 'TEXT'], ['active', 'INTEGER'], ['created_at', 'TEXT']
  ]),
  T('inventory', [
    ['business_id', 'INTEGER'], ['code', 'TEXT'], ['name', 'TEXT'], ['brand', 'TEXT'],
    ['category', 'TEXT'], ['category_id', 'INTEGER'], ['unit', 'TEXT'], ['screen_size', 'TEXT'],
    ['stock_quantity', 'REAL'], ['min_stock_alert', 'REAL'], ['cost_price', 'REAL'],
    ['selling_price', 'REAL'], ['selling_price_unset', 'INTEGER'], ['warehouse', 'TEXT'],
    ['warehouse_id', 'INTEGER'], ['notes', 'TEXT'], ['active', 'INTEGER'],
    ['created_at', 'TEXT'], ['updated_at', 'TEXT']
  ]),
  T('stock_balances', [
    ['product_id', 'INTEGER NOT NULL'], ['warehouse_id', 'INTEGER NOT NULL'],
    ['business_id', 'INTEGER'], ['quantity', 'REAL'], ['updated_at', 'TEXT']
  ], { pk: null, primaryKey: ['product_id', 'warehouse_id'] }),
  T('stock_movements', [
    ['business_id', 'INTEGER'], ['product_id', 'INTEGER'], ['warehouse_id', 'INTEGER'],
    ['type', 'TEXT'], ['qty', 'REAL'], ['reason', 'TEXT'], ['source_type', 'TEXT'],
    ['source_id', 'INTEGER'], ['date', 'TEXT'], ['created_at', 'TEXT']
  ]),

  T('customers', [
    ['business_id', 'INTEGER'], ['name', 'TEXT'], ['phone', 'TEXT'], ['address', 'TEXT'],
    ['notes', 'TEXT'], ['created_at', 'TEXT']
  ]),
  T('invoices', [
    ['business_id', 'INTEGER'], ['invoice_number', 'TEXT'], ['customer_id', 'INTEGER'],
    ['customer_name', 'TEXT'], ['date', 'TEXT'], ['status', 'TEXT'],
    ['payment_method', 'TEXT'], ['subtotal', 'REAL'], ['discount', 'REAL'], ['total', 'REAL'],
    ['typed_total', 'REAL'], ['down_payment', 'REAL'], ['paid_amount', 'REAL'],
    ['remaining_balance', 'REAL'], ['months', 'INTEGER'], ['start_date', 'TEXT'],
    ['warehouse_id', 'INTEGER'], ['page_no', 'INTEGER'], ['pages_total', 'INTEGER'],
    ['source_file', 'TEXT'], ['notes', 'TEXT'], ['items', 'TEXT'],
    ['created_at', 'TEXT'], ['updated_at', 'TEXT']
  ], { json: ['items'] }),
  T('invoice_lines', [
    ['invoice_id', 'INTEGER'], ['business_id', 'INTEGER'], ['line_no', 'INTEGER'],
    ['product_id', 'INTEGER'], ['name', 'TEXT'], ['description', 'TEXT'], ['unit', 'TEXT'],
    ['package_type', 'TEXT'], ['qty', 'REAL'], ['unit_price', 'REAL'], ['total', 'REAL'],
    ['notes', 'TEXT']
  ]),
  T('purchase_invoices', [
    ['business_id', 'INTEGER'], ['invoice_number', 'TEXT'], ['supplier_id', 'INTEGER'],
    ['supplier_name', 'TEXT'], ['supplier_phone', 'TEXT'], ['supplier_invoice_ref', 'TEXT'],
    ['category_name', 'TEXT'], ['category_id', 'INTEGER'], ['date', 'TEXT'], ['status', 'TEXT'],
    ['subtotal', 'REAL'], ['discount', 'REAL'], ['total', 'REAL'], ['typed_total', 'REAL'],
    ['paid_amount', 'REAL'], ['remaining_balance', 'REAL'], ['warehouse_id', 'INTEGER'],
    ['page_no', 'INTEGER'], ['pages_total', 'INTEGER'], ['source_file', 'TEXT'],
    ['notes', 'TEXT'], ['items', 'TEXT'], ['created_at', 'TEXT'], ['updated_at', 'TEXT']
  ], { json: ['items'] }),
  T('purchase_lines', [
    ['invoice_id', 'INTEGER'], ['business_id', 'INTEGER'], ['line_no', 'INTEGER'],
    ['product_id', 'INTEGER'], ['name', 'TEXT'], ['description', 'TEXT'], ['unit', 'TEXT'],
    ['package_type', 'TEXT'], ['qty', 'REAL'], ['unit_price', 'REAL'], ['total', 'REAL'],
    ['notes', 'TEXT']
  ]),
  T('installments', [
    ['business_id', 'INTEGER'], ['customer_id', 'INTEGER'], ['invoice_id', 'INTEGER'],
    ['status', 'TEXT'], ['months', 'INTEGER'], ['monthly_amount', 'REAL'], ['start_date', 'TEXT'],
    ['items', 'TEXT'], ['created_at', 'TEXT'], ['updated_at', 'TEXT']
  ], { json: ['items'] }),
  T('expenses', [
    ['business_id', 'INTEGER'], ['category', 'TEXT'], ['amount', 'REAL'], ['date', 'TEXT'],
    ['description', 'TEXT'], ['created_at', 'TEXT']
  ]),

  T('import_batches', [
    ['business_id', 'INTEGER'], ['file_name', 'TEXT'], ['file_hash', 'TEXT'],
    ['document_id', 'INTEGER'], ['document_type', 'TEXT'], ['status', 'TEXT'],
    ['imported_at', 'TEXT'], ['report', 'TEXT']
  ], { json: ['report'] }),
  T('sync_jobs', [
    ['business_id', 'INTEGER'], ['batch_id', 'TEXT'], ['status', 'TEXT'], ['attempts', 'INTEGER'],
    ['payload', 'TEXT'], ['next_try_at', 'TEXT'], ['sent_at', 'TEXT'], ['created_at', 'TEXT']
  ], { json: ['payload'] }),
  T('sync_state', [['key', 'TEXT'], ['value', 'TEXT']], { pk: 'key' }),
  T('counters', [
    ['business_id', 'INTEGER NOT NULL'], ['doc_type', 'TEXT NOT NULL'], ['last_number', 'INTEGER'],
    ['last_date', 'TEXT'], ['updated_at', 'TEXT']
  ], { pk: null, primaryKey: ['business_id', 'doc_type'] })
];

const byName = {};
TABLES.forEach(t => { byName[t.name] = t; });

function camelToSnake(s) {
  return s.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
}
function snakeToCamel(s) {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function columnMap(def) {
  const map = {};
  def.columns.forEach(([col]) => { map[snakeToCamel(col)] = col; });
  return map;
}

function ddl(def) {
  const parts = [];
  if (def.pk === 'id') parts.push('"id" INTEGER PRIMARY KEY AUTOINCREMENT');
  else if (def.pk) parts.push(`"${def.pk}" TEXT PRIMARY KEY`);
  def.columns.forEach(([col, type]) => {
    if (def.pk && col === def.pk) return; // declared above as the primary key
    parts.push(`"${col}" ${type}`);
  });
  parts.push('"extra_json" TEXT');
  // a table constraint has to come last, after every column
  if (def.primaryKey) parts.push(`PRIMARY KEY (${def.primaryKey.map(c => `"${c}"`).join(', ')})`);
  return `CREATE TABLE IF NOT EXISTS "${def.name}" (${parts.join(', ')})`;
}

module.exports = { TABLES, byName, columnMap, camelToSnake, snakeToCamel, ddl };
