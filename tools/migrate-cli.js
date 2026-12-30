#!/usr/bin/env node
/**
 * migrate-cli.js - runs the real migration against a JSON backup.
 *
 *   node tools/migrate-cli.js <backup.json> <out.db>
 *
 * It prints the migration report and the row counts of the result, so the same
 * code that runs on the shop machine can be proved on a copy first.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { openDatabase, counts } = require('../src/db/database');

(async () => {
  const [backupPath, outPath] = process.argv.slice(2);
  if (!backupPath || !outPath) {
    console.error('usage: node tools/migrate-cli.js <backup.json> <out.db>');
    process.exit(2);
  }
  if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  const legacyJson = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  const result = await openDatabase({ filePath: outPath, legacyJson });
  console.log(JSON.stringify({
    version: result.version,
    imported: result.imported,
    migration: result.report,
    counts: counts(result.db)
  }, null, 2));
  result.db.close();
})().catch(err => { console.error(err); process.exit(1); });
