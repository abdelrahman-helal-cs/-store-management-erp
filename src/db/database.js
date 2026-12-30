/**
 * database.js - opens the file, creates the tables, runs the migration.
 *
 * The schema version is kept in PRAGMA user_version, so a database file knows
 * what it is without reading any table. Version 5 is the first SQLite version;
 * a file at 0 is either brand new or was imported from the old IndexedDB
 * backup, and both go through the same migration.
 */
'use strict';
const driver = require('./sqliteDriver');
const { TABLES, ddl, byName } = require('./tables');
const { storeOf } = require('./storeAdapter');
const { migrateToV5 } = require('../data/migrateCore');

const SCHEMA_VERSION = 5;

function createSchema(db) {
  TABLES.forEach(def => driver.exec(db, ddl(def)));
}

function schemaVersion(db) {
  const row = driver.get(db, 'PRAGMA user_version');
  return row ? Number(row.user_version || 0) : 0;
}

function setSchemaVersion(db, version) {
  driver.exec(db, `PRAGMA user_version = ${Number(version)}`);
}

/** Run an async function inside one SQLite transaction. */
async function transactionAsync(db, fn) {
  driver.exec(db, 'BEGIN IMMEDIATE');
  try {
    const result = await fn();
    driver.exec(db, 'COMMIT');
    return result;
  } catch (err) {
    try { driver.exec(db, 'ROLLBACK'); } catch (e) { /* already gone */ }
    throw err;
  }
}

/** Insert the nine tables of an old JSON backup, ids and all. */
async function importLegacyJson(store, data) {
  const report = { tables: {} };
  const legacy = ['customers', 'invoices', 'installments', 'expenses', 'inventory',
                  'stock_movements', 'settings', 'categories', 'purchase_invoices'];
  for (const name of legacy) {
    let rows = Array.isArray(data[name]) ? data[name] : [];
    if (!rows.length) { report.tables[name] = 0; continue; }
    if (name === 'settings') {
      // the old file stores a value of any type; settings are text in v5
      rows = rows.map(r => Object.assign({}, r, {
        value: r && r.value !== null && r.value !== undefined && typeof r.value !== 'string'
          ? String(r.value) : (r ? r.value : null)
      }));
    }
    await store.table(name).bulkPut(rows);
    report.tables[name] = rows.length;
  }
  return report;
}

/**
 * @param {object} options { filePath, legacyJson, now }
 * @returns {{db, version, report, imported}}
 */
async function openDatabase(options) {
  const db = driver.open(options.filePath);
  createSchema(db);

  let version = schemaVersion(db);
  let report = null;
  let imported = null;

  if (version < SCHEMA_VERSION) {
    const store = storeOf(db);
    report = await transactionAsync(db, async () => {
      if (options.legacyJson) {
        imported = await importLegacyJson(store, options.legacyJson);
      }
      const result = await migrateToV5(store, { now: options.now });
      setSchemaVersion(db, SCHEMA_VERSION);
      return result;
    });
    version = schemaVersion(db);
  }

  return { db, version, report, imported, counts: counts(db) };
}

/** Row counts per table, for the migration report and the tests. */
function counts(db) {
  const out = {};
  TABLES.forEach(def => {
    const row = driver.get(db, `SELECT COUNT(*) AS c FROM "${def.name}"`);
    out[def.name] = row ? row.c : 0;
  });
  return out;
}

module.exports = { openDatabase, createSchema, schemaVersion, setSchemaVersion, transactionAsync, counts, SCHEMA_VERSION };
