/**
 * dbService.js - the only door between the window and the database.
 *
 * The window cannot touch the file: every read and write arrives here as one
 * small request and runs on the synchronous SQLite driver in the main process.
 * A transaction is a session: the window opens one, sends its calls with the
 * token, and commits or rolls back, so a sale still writes its invoice, its
 * stock and its installments as one unit.
 */
'use strict';
const { storeOf } = require('../db/storeAdapter');
const { BUSINESS_SCOPED } = require('../db/schemaConstants');
const driver = require('../db/sqliteDriver');

let sessions = 0;

function createDbService(db, options) {
  const store = storeOf(db);
  const scoped = new Set(BUSINESS_SCOPED);
  let activeBusinessId = (options && options.businessId) || 1;

  const table = name => {
    if (!name) throw new Error('table name is required');
    return store.table(name);
  };

  const stampBusiness = (name, value) => {
    if (!value || !scoped.has(name)) return value;
    if (value.businessId === undefined || value.businessId === null) value.businessId = activeBusinessId;
    return value;
  };

  async function handle(request) {
    const { op, table: name } = request || {};
    switch (op) {
      case 'toArray': return table(name).toArray();
      case 'get': return table(name).get(request.key);
      case 'put': return table(name).put(stampBusiness(name, request.value));
      case 'add': return table(name).put(stampBusiness(name, request.value));
      case 'bulkPut':
      case 'bulkAdd': {
        const rows = (request.values || []).map(v => stampBusiness(name, v));
        return table(name).bulkPut(rows);
      }
      case 'update': return table(name).update(request.key, request.changes);
      case 'delete': return table(name).delete(request.key);
      case 'clear': return table(name).clear();
      case 'count': return table(name).count();
      case 'whereEquals': return table(name).whereEquals(request.field, request.value);
      case 'whereIn': return table(name).whereIn(request.field, request.values);
      case 'whereDelete': return table(name).deleteWhere(request.field, request.value);
      case 'orderBy': {
        const rows = await table(name).orderBy(request.field, !!request.desc);
        const terminal = request.terminal || 'toArray';
        if (terminal === 'first') return rows[0];
        if (terminal === 'last') return rows[rows.length - 1];
        if (terminal === 'count') return rows.length;
        return rows;
      }
      case 'highestNumber': return table(name).highestNumber(request.field);
      case 'txBegin': {
        sessions += 1;
        if (sessions === 1) driver.exec(db, 'BEGIN IMMEDIATE');
        return { token: sessions };
      }
      case 'txEnd': {
        const mode = request.mode === 'rollback' ? 'rollback' : 'commit';
        sessions = Math.max(0, sessions - 1);
        if (sessions === 0) driver.exec(db, mode === 'commit' ? 'COMMIT' : 'ROLLBACK');
        return { ok: true };
      }
      case 'setBusiness': {
        activeBusinessId = Number(request.businessId) || 1;
        return { businessId: activeBusinessId };
      }
      case 'raw': {
        // used only by the report pages while they are migrated; read only
        if (!/^\s*select/i.test(request.sql || '')) throw new Error('only SELECT is allowed here');
        return driver.all(db, request.sql, request.params || []);
      }
      default:
        throw new Error('unknown db operation: ' + op);
    }
  }

  return { handle, setBusiness: id => { activeBusinessId = Number(id) || 1; }, getBusiness: () => activeBusinessId };
}

module.exports = { createDbService };
