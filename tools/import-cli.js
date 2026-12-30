#!/usr/bin/env node
'use strict';
/**
 * import-cli.js - runs the importer over a set of workbooks and prints what it
 * read, so the result can be checked before anything touches a database.
 *
 *   node tools/import-cli.js <file.xlsx>...            preview only
 *   node tools/import-cli.js --json <file.xlsx>...     preview as JSON
 */
const fs = require('fs');
const path = require('path');
const XLSX = require('../assets/libs/xlsx.full.min.js');
const { readWorkbook, mergePages, applyReferences } = require('../src/import/invoiceImporter');

const args = process.argv.slice(2);
const asJson = args.indexOf('--json') !== -1;
const files = args.filter(a => a !== '--json');

const seen = new Map();
const allDocs = [];
const allRefs = [];
const fileReports = [];

for (const file of files) {
  const buffer = fs.readFileSync(file);
  const name = path.basename(file);
  const result = readWorkbook(XLSX, buffer, name);
  const duplicate = seen.get(result.fileHash);
  if (duplicate) {
    fileReports.push({ file: name, duplicateOf: duplicate, documents: 0, note: 'نفس الملف بالبايت — لن يُستورد مرتين' });
    continue;
  }
  seen.set(result.fileHash, name);
  const docs = result.documents;
  docs.forEach(d => allDocs.push(d));
  (result.references || []).forEach(r => allRefs.push(r));
  fileReports.push({ file: name, hash: result.fileHash.slice(0, 12), documents: docs.length, pages: result.documents.length });
}

const mergedDocs = mergePages(allDocs);
allDocs.length = 0;
mergedDocs.forEach(d => allDocs.push(d));
const refReport = applyReferences(allDocs, allRefs);

if (asJson) {
  console.log(JSON.stringify({ files: fileReports, documents: allDocs }, null, 2));
  process.exit(0);
}

const money = n => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
console.log('ملفات: ' + files.length + '  مستندات: ' + allDocs.length + '\n');
for (const f of fileReports) {
  console.log('• ' + f.file + '  →  ' + (f.duplicateOf ? 'مكرر من ' + f.duplicateOf : f.documents + ' مستند') + (f.hash ? '  [' + f.hash + ']' : ''));
}
console.log('');
for (const doc of allDocs) {
  console.log('='.repeat(90));
  console.log('فاتورة ' + (doc.invoiceNumber || '؟') + '  |  ' + (doc.date || 'بلا تاريخ') + '  |  ' + doc.sourceFile + ' / ' + doc.sourceSheet + (doc.pages > 1 ? '  (صفحات: ' + doc.pages + ')' : ''));
  console.log('الطرف: ' + (doc.party ? doc.party.kind + ' — ' + doc.party.name : 'غير مذكور'));
  console.log('البنود: ' + doc.lineCount + '   |   التصنيفات: ' + doc.categories.join('، '));
  console.log('المحسوب من البنود: ' + money(doc.computedTotal) + '   الخصم: ' + money(doc.discount) + '   المكتوب: ' + money(doc.typedTotal) + '   المتوقع: ' + money(doc.expectedTotal));
  if (doc.warnings.length) doc.warnings.forEach(w => console.log('   ! ' + w));
  const head = doc.lines.slice(0, 3).map(l => l.lineNo + ') ' + l.name + ' ×' + l.qty + ' @ ' + money(l.unitPrice) + ' = ' + money(l.lineTotal) + '  [' + l.category + ']');
  const tail = doc.lines.slice(-2).map(l => l.lineNo + ') ' + l.name + ' ×' + l.qty + ' @ ' + money(l.unitPrice) + ' = ' + money(l.lineTotal) + '  [' + l.category + ']');
  head.forEach(h => console.log('     ' + h));
  if (doc.lines.length > 5) console.log('     …');
  tail.forEach(h => console.log('     ' + h));
}
