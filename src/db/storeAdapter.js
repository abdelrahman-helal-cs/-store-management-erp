/**
 * storeAdapter.js - the table interface migrateCore expects, over SQLite.
 *
 * The same object is used by the migration and by the generic IPC bridge, so
 * there is exactly one implementation of "read a row", "write a row" and
 * "count a table".
 */
'use strict';
const { byName } = require('./tables');
const { toRow, fromRow, columnsOf } = require('./rows');
const driver = require('./sqliteDriver');

function keyColumns(def) {
  if (def.primaryKey) return def.primaryKey;
  if (def.pk === 'id') return ['id'];
  if (def.pk) return [def.pk];
  return null;
}

function keyOf(def, obj) {
  const cols = keyColumns(def);
  const values = cols.map(col => {
    if (col === 'id') return obj.id;
    const camel = col.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    return obj[camel] !== undefined ? obj[camel] : obj[col];
  });
  return values.length === 1 ? values[0] : values;
}

function tableAdapter(db, name) {
  const def = byName[name];
  if (!def) throw new Error('unknown table ' + name);
  const cols = columnsOf(def);
  const pkCols = keyColumns(def);

  function whereClause() {
    return (pkCols || ['rowid']).map(c => (c === 'rowid' ? 'rowid' : `"${c}"`) + ' = ?').join(' AND ');
  }
  function keyParams(key) {
    return Array.isArray(key) ? key : [key];
  }

  function valueFor(col, row, obj) {
    if (col === 'id') return obj.id;
    if (col === def.pk) return obj[def.pk] !== undefined ? obj[def.pk] : obj[col];
    return row[col] === undefined ? null : row[col];
  }

  function putOne(obj) {
    const row = toRow(def, obj);
    const hasKey = !!pkCols && pkCols.every(c => {
      const camel = c.replace(/_([a-z])/g, (_, x) => x.toUpperCase());
      const v = c === 'id' ? obj.id : (obj[camel] !== undefined ? obj[camel] : obj[c]);
      return v !== undefined && v !== null;
    });

    if (hasKey) {
      const insertCols = cols.slice();
      const conflictCols = pkCols.map(c => `"${c}"`).join(', ');
      const updates = insertCols.filter(c => pkCols.indexOf(c) === -1)
        .map(c => `"${c}" = excluded."${c}"`).join(', ');
      const sql = `INSERT INTO "${name}" (${insertCols.map(c => `"${c}"`).join(', ')}) ` +
                  `VALUES (${insertCols.map(() => '?').join(', ')}) ` +
                  `ON CONFLICT (${conflictCols}) DO UPDATE SET ${updates}`;
      driver.run(db, sql, insertCols.map(c => valueFor(c, row, obj)));
      return obj;
    }

    const insertCols = cols.filter(c => c !== 'id');
    const sql = `INSERT INTO "${name}" (${insertCols.map(c => `"${c}"`).join(', ')}) ` +
                `VALUES (${insertCols.map(() => '?').join(', ')})`;
    const info = driver.run(db, sql, insertCols.map(c => valueFor(c, row, obj)));
    if (def.pk === 'id') obj.id = Number(info.lastInsertRowid);
    return obj;
  }

  return {
    name,
    def,
    async toArray() {
      return driver.all(db, `SELECT * FROM "${name}"`).map(r => fromRow(def, r));
    },
    async get(key) {
      const row = driver.get(db, `SELECT * FROM "${name}" WHERE ${whereClause()}`, keyParams(key));
      return fromRow(def, row);
    },
    async put(obj) {
      return putOne(obj);
    },
    async bulkPut(list) {
      const out = [];
      (list || []).forEach(o => out.push(putOne(o)));
      return out;
    },
    async bulkAdd(list) {
      return this.bulkPut(list);
    },
    async add(obj) {
      return putOne(obj);
    },
    async update(key, changes) {
      const current = await this.get(key);
      if (!current) return 0;
      await putOne(Object.assign({}, current, changes));
      return 1;
    },
    async delete(key) {
      driver.run(db, `DELETE FROM "${name}" WHERE ${whereClause()}`, keyParams(key));
    },
    async clear() {
      driver.run(db, `DELETE FROM "${name}"`);
    },
    async count() {
      const row = driver.get(db, `SELECT COUNT(*) AS c FROM "${name}"`);
      return row ? row.c : 0;
    },
    async whereIn(field, values) {
      const col = field.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
      const list = (values || []).map(() => '?').join(', ');
      return driver.all(db, `SELECT * FROM "${name}" WHERE "${col}" IN (${list})`, values || []).map(r => fromRow(def, r));
    },
    async deleteWhere(field, value) {
      const col = field.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
      driver.run(db, `DELETE FROM "${name}" WHERE "${col}" = ?`, [value]);
    },
    /** where(field).equals(value) — the only query shape the old UI uses. */
    async whereEquals(field, value) {
      const col = field.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
      return driver.all(db, `SELECT * FROM "${name}" WHERE "${col}" = ?`, [value]).map(r => fromRow(def, r));
    },
    async orderBy(field, desc) {
      const col = field.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
      return driver.all(db, `SELECT * FROM "${name}" ORDER BY "${col}" ${desc ? 'DESC' : 'ASC'}`).map(r => fromRow(def, r));
    },
    /** Highest trailing number in a document number column, for numbering. */
    highestNumber(column) {
      const col = column.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
      const rows = driver.all(db, `SELECT "${col}" AS v FROM "${name}" WHERE "${col}" IS NOT NULL`);
      let max = 0;
      rows.forEach(r => {
        const m = String(r.v || '').match(/(\d+)\s*$/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
      });
      return max;
    }
  };
}

function storeOf(db) {
  return { table: name => tableAdapter(db, name) };
}

module.exports = { tableAdapter, storeOf, keyOf, keyColumns };
