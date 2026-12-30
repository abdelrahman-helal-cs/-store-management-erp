/**
 * sqliteDriver.js - the one file that touches SQLite.
 *
 * It uses node:sqlite, which ships inside Electron's own Node, so there is no
 * native module to build for Windows and no ABI to match. Verified on
 * electron 42.3.3 (node 24.15.0): DatabaseSync opens, writes and reads with no
 * flag. If a future Electron drops or changes the module, this file is the only
 * one to rewrite (better-sqlite3 is a drop-in for the same three calls).
 */
'use strict';

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (err) {
  throw new Error('node:sqlite is not available in this Electron build: ' + err.message);
}

function open(filePath) {
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = OFF'); // legacy ids are not foreign keys yet
  return db;
}

function exec(db, sql) {
  return db.exec(sql);
}

function all(db, sql, params) {
  return db.prepare(sql).all.apply(db.prepare(sql), params || []);
}

function get(db, sql, params) {
  return db.prepare(sql).get.apply(db.prepare(sql), params || []);
}

function run(db, sql, params) {
  return db.prepare(sql).run.apply(db.prepare(sql), params || []);
}

/** Run fn inside one transaction; rolls back on any throw. */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (e) { /* already rolled back */ }
    throw err;
  }
}

module.exports = { open, exec, all, get, run, transaction, DatabaseSync };
