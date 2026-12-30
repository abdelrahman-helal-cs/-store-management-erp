/**
 * backupManager.js - everything that keeps the shop's data recoverable.
 *
 * Layout (all under the app's userData folder, never inside the install dir):
 *   data/visiontv.db                 the live database
 *   data/backups/visiontv-<ts>-<reason>.db
 *   data/imported/legacy-<ts>.json   the JSON the data came in as
 *
 * Rules this file implements:
 *   - one automatic backup a day, the last 30 kept;
 *   - a snapshot before any migration or restore, kept until the owner deletes it;
 *   - a manual "back up now";
 *   - a restore that checks the file before it replaces anything;
 *   - a corrupted live file is moved aside, never deleted, and the newest good
 *     backup is put in its place.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const driver = require('./sqliteDriver');

const DAILY_KEEP = 30;
const MIN_FREE_BYTES = 64 * 1024 * 1024; // refuse to start a backup below 64 MB free

function layout(userDataDir) {
  const dir = path.join(userDataDir, 'data');
  return {
    dir,
    dbFile: path.join(dir, 'visiontv.db'),
    backups: path.join(dir, 'backups'),
    imported: path.join(dir, 'imported')
  };
}

function ensureDirs(p) {
  [p.dir, p.backups, p.imported].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
}

function stamp(date) {
  const d = date || new Date();
  const pad = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
         '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

function freeBytes(p) {
  try {
    const st = fs.statfsSync(p);
    return st.bavail * st.bsize;
  } catch (e) {
    return null;
  }
}

/**
 * A consistent copy of the open database, made by SQLite itself (VACUUM INTO),
 * so a half-written page can never end up in the backup.
 */
function snapshot(db, p, reason) {
  ensureDirs(p);
  const free = freeBytes(p.backups);
  if (free !== null && free < MIN_FREE_BYTES) {
    const err = new Error('لا توجد مساحة كافية للنسخ الاحتياطي (' + Math.round(free / 1048576) + ' ميجابايت متاحة)');
    err.code = 'ENOSPC';
    throw err;
  }
  const name = 'visiontv-' + stamp() + '-' + reason + '.db';
  const target = path.join(p.backups, name);
  const escaped = target.replace(/'/g, "''");
  try {
    driver.exec(db, `VACUUM INTO '${escaped}'`);
  } catch (err) {
    if (err && /disk|full|space|ENOSPC/i.test(err.message || '')) {
      const e = new Error('فشل النسخ الاحتياطي: القرص ممتلئ');
      e.code = 'ENOSPC';
      throw e;
    }
    // VACUUM INTO can fail on an old SQLite; fall back to a checkpointed copy.
    driver.exec(db, 'PRAGMA wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(p.dbFile, target);
  }
  return { name, path: target, reason, size: fs.statSync(target).size, at: new Date().toISOString() };
}

function list(p) {
  ensureDirs(p);
  return fs.readdirSync(p.backups)
    .filter(f => /^visiontv-.*\.db$/.test(f))
    .map(f => {
      const full = path.join(p.backups, f);
      const st = fs.statSync(full);
      const m = f.match(/^visiontv-(.+?)-(daily|manual|pre-migration|pre-restore|before-corrupt-recovery)\.db$/);
      return {
        name: f,
        path: full,
        size: st.size,
        at: st.mtime.toISOString(),
        reason: m ? m[2] : 'other'
      };
    })
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** One backup per day; prunes daily files to the newest DAILY_KEEP. */
function pruneDaily(p) {
  const dailies = list(p).filter(b => b.reason === 'daily');
  dailies.slice(DAILY_KEEP).forEach(b => {
    try { fs.unlinkSync(b.path); } catch (e) { /* a file we cannot delete is not fatal */ }
  });
  return dailies.length;
}

function dailyBackup(db, p, now) {
  const today = stamp(now).slice(0, 10);
  const existing = list(p).filter(b => b.reason === 'daily' && b.name.indexOf('visiontv-' + today) === 0);
  // prune on every start, not only when a new file is written
  pruneDaily(p);
  if (existing.length) return { skipped: true, reason: 'a backup for today already exists', file: existing[0] };
  const made = snapshot(db, p, 'daily');
  pruneDaily(p);
  return { skipped: false, file: made };
}

/** Kept until the owner deletes it, whatever the daily retention does. */
function preMigrationSnapshot(db, p, fromVersion) {
  const made = snapshot(db, p, 'pre-migration');
  made.fromVersion = fromVersion;
  return made;
}

function integrityCheck(filePath) {
  let db;
  try {
    db = new driver.DatabaseSync(filePath);
    const row = db.prepare('PRAGMA integrity_check').get();
    const ok = row && (row.integrity_check === 'ok' || row['integrity_check'] === 'ok');
    const version = db.prepare('PRAGMA user_version').get();
    return { ok: !!ok, version: version ? Number(version.user_version || 0) : 0 };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (db) { try { db.close(); } catch (e) { /* nothing to do */ } }
  }
}

/**
 * Replace the live file with a backup.
 * The current file is snapshotted first, so a wrong choice is reversible.
 */
function restore(p, backupName, opts) {
  const source = path.join(p.backups, path.basename(backupName));
  if (!fs.existsSync(source)) throw new Error('النسخة الاحتياطية غير موجودة: ' + backupName);
  const check = integrityCheck(source);
  if (!check.ok) throw new Error('النسخة الاحتياطية تالفة: ' + (check.error || 'integrity_check'));
  const currentVersion = opts && opts.currentVersion ? opts.currentVersion : 5;
  if (check.version > currentVersion) {
    throw new Error('هذه النسخة من إصدار أحدث من البرنامج (' + check.version + ') ولا يمكن استعادتها هنا');
  }
  const safety = snapshot(opts.db, p, 'pre-restore');
  const aside = path.join(p.dir, 'replaced-' + stamp() + '.db');
  [p.dbFile, p.dbFile + '-wal', p.dbFile + '-shm'].forEach(f => {
    if (fs.existsSync(f)) {
      if (f === p.dbFile) fs.renameSync(f, aside);
      else fs.unlinkSync(f);
    }
  });
  fs.copyFileSync(source, p.dbFile);
  return { restored: path.basename(source), safetyCopy: safety.name, previousFile: aside, version: check.version };
}

/** A file that will not open is moved aside, never deleted. */
function quarantine(p) {
  if (!fs.existsSync(p.dbFile)) return null;
  const aside = path.join(p.dir, 'corrupt-' + stamp() + '.db');
  fs.renameSync(p.dbFile, aside);
  [p.dbFile + '-wal', p.dbFile + '-shm'].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
  return aside;
}

/** The newest backup that passes an integrity check, or null. */
function newestGood(p) {
  for (const b of list(p)) {
    if (integrityCheck(b.path).ok) return b;
  }
  return null;
}

/** Copy of the JSON the data was imported from, kept beside the database. */
function keepImportedJson(p, json, now) {
  ensureDirs(p);
  const target = path.join(p.imported, 'legacy-' + stamp(now) + '.json');
  fs.writeFileSync(target, JSON.stringify(json, null, 2), 'utf8');
  return target;
}

module.exports = {
  layout, ensureDirs, snapshot, list, dailyBackup, preMigrationSnapshot,
  integrityCheck, restore, quarantine, newestGood, keepImportedJson, freeBytes, DAILY_KEEP
};
