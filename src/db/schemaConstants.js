'use strict';
const { TABLES } = require('./tables');

const BUSINESS_SCOPED = [
  'business_accounts', 'audit_entries', 'suppliers', 'warehouses', 'stock_balances',
  'categories', 'customers', 'invoices', 'invoice_lines', 'installments', 'expenses',
  'inventory', 'stock_movements', 'purchase_invoices', 'purchase_lines',
  'import_batches', 'sync_jobs'
];

const ROLES = { OWNER: 'Administrator', MANAGER: 'StoreManager', CASHIER: 'Cashier' };
const SCHEMA_VERSION = 5;
const TABLE_NAMES = TABLES.map(t => t.name);

module.exports = { BUSINESS_SCOPED, ROLES, SCHEMA_VERSION, TABLE_NAMES };
