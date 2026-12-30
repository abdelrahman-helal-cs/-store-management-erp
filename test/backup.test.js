/**
 * backup.test.js - the database backup path, end to end, on a throwaway folder.
 *
 * Proves the three things the backup screen promises:
 *   1. نسخة الآن writes a real file that opens on its own;
 *   2. a restore brings the data back exactly as it was at that snapshot;
 *   3. a restore never destroys the current state: it takes a pre-restore copy
 *      first and keeps the replaced file beside it.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const driver = require('../src/db/sqliteDriver');
const backup = require('../src/db/backupManager');
const { createSchema, setSchemaVersion } = require('../src/db/database');

function freshShop() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-backup-'));
  const p = backup.layout(dir);
  backup.ensureDirs(p);
  const db = driver.open(p.dbFile);
  createSchema(db);
  setSchemaVersion(db, 5);
  driver.run(db, "INSERT INTO businesses (name, active, created_at) VALUES ('محل', 1, '2026-01-01')");
  return { dir, p, db };
}

const countBusinesses = db => driver.get(db, 'SELECT COUNT(*) AS c FROM businesses').c;

test('نسخة الآن writes a file that opens on its own', () => {
  const { dir, p, db } = freshShop();
  const made = backup.snapshot(db, p, 'manual');
  const file = path.join(p.backups, made.name);
  assert.ok(fs.existsSync(file), 'the snapshot file exists');
  assert.strictEqual(backup.integrityCheck(file).ok, true, 'the snapshot passes the integrity check');

  const copy = driver.open(file);
  assert.strictEqual(countBusinesses(copy), 1, 'the snapshot holds the row');
  copy.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a restore brings the data back exactly as it was', () => {
  const { dir, p, db } = freshShop();
  const made = backup.snapshot(db, p, 'manual');

  driver.run(db, "INSERT INTO businesses (name, active, created_at) VALUES ('فرع ثانٍ', 1, '2026-02-01')");
  assert.strictEqual(countBusinesses(db), 2, 'the working file now has two');

  const result = backup.restore(p, made.name, { db, currentVersion: 5 });
  const after = driver.open(p.dbFile);
  assert.strictEqual(countBusinesses(after), 1, 'the restore put the file back to one row');
  assert.ok(result.safetyCopy, 'a pre-restore copy was taken');
  assert.ok(fs.existsSync(result.previousFile), 'the replaced file was kept, not deleted');

  const safety = driver.open(path.join(p.backups, result.safetyCopy));
  assert.strictEqual(countBusinesses(safety), 2, 'the pre-restore copy holds the newer state');
  safety.close();
  after.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a corrupt backup is refused before anything is replaced', () => {
  const { dir, p, db } = freshShop();
  const broken = path.join(p.backups, 'visiontv-2026-01-01_000000-manual.db');
  fs.writeFileSync(broken, 'not a database at all');
  assert.throws(() => backup.restore(p, path.basename(broken), { db, currentVersion: 5 }), /تالفة|integrity/);
  const still = driver.open(p.dbFile);
  assert.strictEqual(countBusinesses(still), 1, 'the working file was not touched');
  still.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a backup from a newer version is refused', () => {
  const { dir, p, db } = freshShop();
  const made = backup.snapshot(db, p, 'manual');
  const file = path.join(p.backups, made.name);
  const newer = driver.open(file);
  setSchemaVersion(newer, 9);
  newer.close();
  assert.throws(() => backup.restore(p, made.name, { db, currentVersion: 5 }), /أحدث/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
