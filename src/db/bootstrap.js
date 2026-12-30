/**
 * bootstrap.js - the sequence the app runs once at start.
 *
 *  1. make the folders;
 *  2. if the live file exists, check it; a file that fails the check is moved
 *     aside (never deleted) and the newest good backup takes its place;
 *  3. open it;
 *  4. if the file is older than this build, snapshot it first, then migrate;
 *  5. if a legacy JSON is waiting, import it and keep a copy of it beside the
 *     database;
 *  6. take today's backup.
 *
 * Every step that can fail leaves the previous state intact and returns a
 * warning for the window to show, instead of throwing the user into a blank
 * screen. The migration itself runs in one transaction: it either completes or
 * the file is exactly as it was.
 */
'use strict';
const fs = require('fs');
const driver = require('./sqliteDriver');
const backup = require('./backupManager');
const { openDatabase, schemaVersion, SCHEMA_VERSION, counts } = require('./database');

async function bootstrap(options) {
  const userDataDir = options.userDataDir;
  const p = backup.layout(userDataDir);
  backup.ensureDirs(p);
  const warnings = [];
  let recovered = null;

  // ---- 2. a live file that will not open is set aside, not deleted
  if (fs.existsSync(p.dbFile)) {
    const check = backup.integrityCheck(p.dbFile);
    if (!check.ok) {
      const aside = backup.quarantine(p);
      const good = backup.newestGood(p);
      if (good) {
        fs.copyFileSync(good.path, p.dbFile);
        recovered = { quarantined: aside, restoredFrom: good.name };
        warnings.push('الملف الحالي كان تالفاً ونُقل إلى ' + aside + ' واستُعيدت النسخة ' + good.name);
      } else {
        warnings.push('الملف الحالي كان تالفاً ونُقل إلى ' + aside + ' ولم توجد نسخة سليمة لاستعادتها');
      }
    }
  }

  // ---- 4. snapshot before any schema change, so a failed upgrade is reversible
  let preMigration = null;
  const existingVersion = fs.existsSync(p.dbFile) ? schemaVersion(driver.open(p.dbFile)) : 0;
  if (existingVersion > 0 && existingVersion < SCHEMA_VERSION) {
    const before = driver.open(p.dbFile);
    try {
      preMigration = backup.preMigrationSnapshot(before, p, existingVersion);
    } catch (err) {
      // without a snapshot the upgrade must not run at all
      before.close();
      throw new Error('تعذر أخذ نسخة قبل الترقية، لذلك لم تُنفَّذ الترقية: ' + err.message);
    }
    before.close();
  }

  // ---- 5. a legacy JSON is imported once, and kept beside the database
  let legacyJson = null;
  if (options.legacyJsonPath && fs.existsSync(options.legacyJsonPath)) {
    legacyJson = JSON.parse(fs.readFileSync(options.legacyJsonPath, 'utf8'));
  }
  let importedJsonCopy = null;
  if (legacyJson) {
    importedJsonCopy = backup.keepImportedJson(p, legacyJson, options.now);
  }

  const opened = await openDatabase({ filePath: p.dbFile, legacyJson, now: options.now });

  // ---- 6. today's backup, after a successful start
  let daily = null;
  try {
    daily = backup.dailyBackup(opened.db, p, options.now);
  } catch (err) {
    warnings.push(err.code === 'ENOSPC'
      ? 'تعذر أخذ النسخة اليومية: لا توجد مساحة على القرص. البيانات محفوظة في قاعدة البيانات، والنسخ الاحتياطي متوقف حتى تُفرَّغ مساحة.'
      : 'تعذر أخذ النسخة اليومية: ' + err.message);
  }

  return {
    db: opened.db,
    paths: p,
    version: opened.version,
    migration: opened.report,
    imported: opened.imported,
    importedJsonCopy,
    preMigration,
    daily,
    recovered,
    warnings,
    counts: counts(opened.db)
  };
}

module.exports = { bootstrap };
