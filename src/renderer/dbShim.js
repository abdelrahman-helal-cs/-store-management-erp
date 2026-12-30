/**
 * dbShim.js - keeps the existing screens working while the data layer moves.
 *
 * The old index.html talks to Dexie. This object answers the same calls
 * (toArray, get, put, add, update, delete, clear, bulkAdd, bulkPut, count,
 * where(f).equals(v), orderBy(f).last(), and transaction) by sending one small
 * request to the main process, where the SQLite file lives.
 *
 * It exists only until the pages are rewritten one by one; each rewritten page
 * calls the repositories directly and stops using this file.
 */
(function (root) {
  'use strict';
  const VT = root.VT = root.VT || {};
  const api = root.electronAPI || {};

  function call(request) {
    if (!api.vtDb) return Promise.reject(new Error('the database bridge is not available'));
    return api.vtDb(request);
  }

  function query(table, build) {
    const state = { table, field: null, value: null, values: null, mode: 'equals' };
    const run = terminal => build(state, terminal);
    const chain = {
      equals(value) { state.value = value; state.mode = 'equals'; return chain; },
      anyOf(values) { state.values = values; state.mode = 'anyOf'; return chain; },
      first() { return run('first'); },
      last() { return run('last'); },
      toArray() { return run('toArray'); },
      count() { return run('count'); },
      delete() { return run('delete'); }
    };
    return chain;
  }

  function tableProxy(name) {
    const t = {
      name,
      toArray: () => call({ op: 'toArray', table: name }),
      get: key => call({ op: 'get', table: name, key }),
      put: value => call({ op: 'put', table: name, value }),
      // Dexie's add() answers with the new key, and the screens rely on it
      // (a sale passes the new invoice id straight into its installments).
      add: value => call({ op: 'add', table: name, value })
        .then(row => (row && typeof row === 'object' && row.id !== undefined) ? row.id : row),
      bulkPut: values => call({ op: 'bulkPut', table: name, values }),
      bulkAdd: values => call({ op: 'bulkAdd', table: name, values }),
      update: (key, changes) => call({ op: 'update', table: name, key, changes }),
      delete: key => call({ op: 'delete', table: name, key }),
      clear: () => call({ op: 'clear', table: name }),
      count: () => call({ op: 'count', table: name }),
      highestNumber: field => call({ op: 'highestNumber', table: name, field }),
      where: field => query(name, (state, terminal) => {
        if (state.mode === 'anyOf') {
          return call({ op: 'whereIn', table: name, field, values: state.values })
            .then(rows => terminal === 'first' ? rows[0] : terminal === 'count' ? rows.length : rows);
        }
        if (terminal === 'delete') {
          return call({ op: 'whereDelete', table: name, field, value: state.value });
        }
        return call({ op: 'whereEquals', table: name, field, value: state.value })
          .then(rows => terminal === 'first' ? rows[0] : terminal === 'count' ? rows.length : rows);
      }),
      orderBy: field => {
        const state = { table: name, field, desc: false };
        const run = terminal => call({ op: 'orderBy', table: name, field, desc: state.desc, terminal });
        return {
          reverse() { state.desc = true; return this; },
          first: () => run('first'),
          last: () => run('last'),
          toArray: () => run('toArray'),
          count: () => run('count')
        };
      }
    };
    return t;
  }

  VT.createDbShim = function () {
    const tables = {};
    const known = ['businesses', 'business_accounts', 'users', 'user_business', 'audit_entries', 'settings',
      'categories', 'suppliers', 'warehouses', 'inventory', 'stock_balances', 'stock_movements',
      'customers', 'invoices', 'invoice_lines', 'purchase_invoices', 'purchase_lines', 'installments',
      'expenses', 'import_batches', 'sync_jobs', 'sync_state', 'counters'];
    known.forEach(name => { tables[name] = tableProxy(name); });

    const db = Object.assign({}, tables, {
      open: () => Promise.resolve(),
      close: () => Promise.resolve(),
      table: name => tables[name] || (tables[name] = tableProxy(name)),
      transaction: async function (mode, ...rest) {
        const fn = rest.pop();
        await call({ op: 'txBegin' });
        try {
          const result = await fn();
          await call({ op: 'txEnd', mode: 'commit' });
          return result;
        } catch (err) {
          await call({ op: 'txEnd', mode: 'rollback' });
          throw err;
        }
      },
      setBusiness: id => call({ op: 'setBusiness', businessId: id }),
      raw: (sql, params) => call({ op: 'raw', sql, params })
    });
    return db;
  };
}(typeof window !== 'undefined' ? window : globalThis));
