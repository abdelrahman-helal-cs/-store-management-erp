/**
 * rows.js - the only place that knows how an object becomes a row and back.
 *
 * Rules:
 *  - a declared column is written to its snake_case column;
 *  - a field listed in def.json is stored as JSON text;
 *  - booleans become 0 and 1, undefined becomes NULL;
 *  - any other field is kept in extra_json, so nothing the old program wrote
 *    is dropped when the record is rewritten.
 */
'use strict';
const { byName, columnMap, camelToSnake } = require('./tables');

function toRow(def, obj) {
  const map = columnMap(def);
  const row = {};
  const extra = {};
  Object.keys(obj || {}).forEach(key => {
    if (key === 'id' || key === def.pk) return;
    const col = map[key];
    const value = obj[key];
    if (!col) {
      if (value !== undefined) extra[key] = value;
      return;
    }
    if (def.json.indexOf(key) !== -1) {
      row[col] = value === undefined || value === null ? null : JSON.stringify(value);
    } else if (typeof value === 'boolean') {
      row[col] = value ? 1 : 0;
    } else if (value === undefined) {
      row[col] = null;
    } else if (value !== null && typeof value === 'object') {
      extra[key] = value;
    } else {
      row[col] = value;
    }
  });
  row.extra_json = Object.keys(extra).length ? JSON.stringify(extra) : null;
  return row;
}

function fromRow(def, row) {
  if (!row) return undefined;
  const obj = {};
  Object.keys(row).forEach(col => {
    if (col === 'extra_json') return;
    const key = col.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    let value = row[col];
    if (def.json.indexOf(key) !== -1 && typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { value = null; }
    }
    obj[key] = value;
  });
  if (row.extra_json) {
    try {
      const extra = JSON.parse(row.extra_json);
      Object.keys(extra).forEach(k => { if (obj[k] === undefined) obj[k] = extra[k]; });
    } catch (e) { /* a broken extra_json is ignored, never fatal */ }
  }
  return obj;
}

/** Columns of a table, for INSERT and UPDATE statements. */
function columnsOf(def) {
  const cols = [];
  if (def.pk === 'id') cols.push('id');
  else if (def.pk) cols.push(def.pk);
  def.columns.forEach(([col]) => { if (!(def.pk && col === def.pk)) cols.push(col); });
  cols.push('extra_json');
  return cols;
}

module.exports = { toRow, fromRow, columnsOf, byName, camelToSnake };
