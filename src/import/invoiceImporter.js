/**
 * invoiceImporter.js - reads the shop's invoice workbooks into draft documents.
 *
 * One workbook can hold one invoice, or two pages of one invoice, or three
 * invoices side by side. Each sheet is read on its own, then the pages that
 * share an invoice number and continue their line numbering are joined.
 *
 * Every line gets a category from what the file itself says: a التصنيف/النوع
 * column, the package type on the line, the sheet title, or the wording of the
 * item. A line whose category cannot be read goes to «للمراجعة» and is listed,
 * never guessed silently.
 */
'use strict';

const crypto = require('crypto');
const reader = require('./workbookReader');

const REVIEW_CATEGORY = 'للمراجعة';

/** Category words found in item names, package columns and sheet titles. */
const CATEGORY_HINTS = [
  { category: 'عطور', words: ['عطر', 'برفان', 'برفيوم', 'بيرفيوم', ' perfume', 'parfum', 'كولونيا', 'مسك', 'بخور'] },
  { category: 'بوكسات', words: ['بوكس', 'بوكسات', 'طقم', 'مجموعه', 'مجموعة'] },
  { category: 'شنط', words: ['شنطه', 'شنط', 'حقيبه', 'حقيبة'] },
  { category: 'شاشات وأجهزة', words: ['شاشه', 'شاشة', 'تلفزيون', 'بوصه', 'بوصة', 'tv', 'led', 'oled', 'رسيفر', 'جهاز'] },
  { category: 'كاميرات ومراقبة', words: ['كاميرا', 'كاميرات', 'dvr', 'nvr', 'مراقبه', 'تسجيل'] },
  { category: 'قطع غيار', words: ['قطعه غيار', 'قطعة غيار', 'قطع غيار', 'بورده', 'بوردة', 'كابل'] },
  { category: 'عبوات مفردة', words: ['عبوه', 'عبوة', 'مفرد'] }
];

/**
 * Rules for the items whose own file carries no classification. They live in
 * data/category-rules.json so the shop can read and change them without
 * touching the code, and so a rebuild reproduces the same sections.
 */
let CATEGORY_RULES = { exact: {}, rules: [], units: [] };
try {
  const rulesPath = require('path').join(__dirname, '..', '..', 'data', 'category-rules.json');
  if (require('fs').existsSync(rulesPath)) {
    const loaded = JSON.parse(require('fs').readFileSync(rulesPath, 'utf-8'));
    CATEGORY_RULES = {
      exact: loaded.exact || {},
      rules: loaded.rules || [],
      units: loaded.units || []
    };
  }
} catch (err) {
  CATEGORY_RULES = { exact: {}, rules: [], units: [] };
}

/** The category the rules give an item, or null when they say nothing. */
function categoryFromRules(name, unit) {
  const value = reader.normalise(name);
  if (!value) return null;
  for (const key of Object.keys(CATEGORY_RULES.exact)) {
    if (reader.normalise(key) === value) return CATEGORY_RULES.exact[key];
  }
  for (const rule of CATEGORY_RULES.rules) {
    for (const word of rule.words || []) {
      if (value.indexOf(reader.normalise(word)) !== -1) return rule.category;
    }
  }
  const unitText = reader.normalise(unit);
  for (const rule of CATEGORY_RULES.units) {
    for (const u of rule.units || []) {
      if (unitText && unitText === reader.normalise(u)) return rule.category;
    }
  }
  return null;
}

function categoryFromText(text) {
  const value = reader.normalise(text);
  if (!value) return null;
  for (const hint of CATEGORY_HINTS) {
    for (const word of hint.words) {
      if (value.indexOf(reader.normalise(word)) !== -1) return hint.category;
    }
  }
  return null;
}

/** The category column, when the sheet has one that is not the price column. */
function findCategoryColumn(headerColumns) {
  const candidates = ['category', 'type', 'section'];
  for (const key of candidates) {
    if (headerColumns[key]) return headerColumns[key].column;
  }
  return null;
}

/**
 * Column keys the reader knows, plus the two the category work needs:
 * a category column (التصنيف / النوع / القسم) and the package column.
 */
function extendHeader(rows) {
  const header = reader.findHeaderRow(rows);
  if (!header) return null;
  const extra = {};
  const row = rows[header.rowIndex] || [];
  row.forEach((cell, c) => {
    const text = reader.normalise(cell);
    if (!text) return;
    if (/^(التصنيف|تصنيف|النوع|القسم|نوع الصنف|section|category|type)$/.test(text)) extra.category = { column: c };
    if (/^(النوع \/ العبوه|نوع العبوه|العبوه|البوكس|نوع البوكس)$/.test(text)) extra.packageType = { column: c };
  });
  header.columns = Object.assign({}, header.columns, extra);
  return header;
}

function readSheetWithCategories(rows, sheetName) {
  const header = extendHeader(rows);
  const base = reader.readSheet(rows);
  if (!header) return base;

  const categoryCol = header.columns.category ? header.columns.category.column : null;
  const packageCol = header.columns.packageType ? header.columns.packageType.column
    : (header.columns.package ? header.columns.package.column : null);
  const titleText = [rows[0] || [], rows[1] || []].flat().map(v => String(v || '')).join(' ');
  const titleCategory = categoryFromText(sheetName) || categoryFromText(titleText);

  const reviewLines = [];
  base.lines = base.lines.map(line => {
    let category = '';
    let source = '';
    if (categoryCol !== null) {
      const value = String(rows[line.row - 1][categoryCol] || '').trim();
      if (value) { category = value; source = 'column'; }
    }
    if (!category && packageCol !== null) {
      const value = String(rows[line.row - 1][packageCol] || '').trim();
      const mapped = categoryFromText(value) || (value ? value : null);
      if (mapped) { category = mapped; source = 'package'; }
    }
    if (!category) {
      const fromName = categoryFromText(line.name);
      if (fromName) { category = fromName; source = 'name'; }
    }
    if (!category && titleCategory) { category = titleCategory; source = 'sheet-title'; }
    if (!category) {
      const fromRules = categoryFromRules(line.name, line.unit);
      if (fromRules) { category = fromRules; source = 'rules'; }
    }
    if (!category) { category = REVIEW_CATEGORY; source = 'review'; reviewLines.push(line.name); }

    return Object.assign({}, line, { category, categorySource: source });
  });

  base.categoryReview = reviewLines;
  return base;
}

/** Finds "المورد: ..." or "العميل: ..." in the top rows. */
function findParty(rows) {
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const row = rows[r] || [];
    for (const cell of row) {
      const text = String(cell || '');
      const supplier = text.match(/(?:المورد|supplier)\s*[:\-]\s*(.+)$/i);
      if (supplier) return { kind: 'supplier', name: supplier[1].trim() };
      const customer = text.match(/(?:العميل|العميله|customer)\s*[:\-]\s*(.+)$/i);
      if (customer) return { kind: 'customer', name: customer[1].trim() };
    }
  }
  return null;
}

/**
 * Reads one workbook buffer into draft documents.
 * @returns {{fileHash:string, documents:Array, warnings:string[]}}
 */
const BLOCK_MARKER = /فاتوره\s*(?:رقم)?\s*[:#-]?\s*([0-9,]{2,})/;

/** Splits one sheet into invoice blocks when it holds more than one invoice. */
function splitInvoiceBlocks(rows) {
  const starts = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const first = row.find(v => v !== null && v !== undefined && String(v).trim() !== '');
    if (!first) continue;
    const lineText = reader.normalise(String(first)) + ' | ' + reader.normalise(row.join(' '));
    const m = lineText.match(BLOCK_MARKER);
    if (!m) continue;
    // a header row must follow inside the next four rows, or this is a summary line
    let header = false;
    for (let k = r + 1; k < Math.min(rows.length, r + 5); k++) {
      if (reader.findHeaderRow([rows[k]])) { header = true; break; }
    }
    if (!header) continue;
    starts.push({ row: r, number: m[1].replace(/,/g, ''), title: String(first).slice(0, 80) });
  }
  if (!starts.length) return [{ rows: rows, invoiceNumber: null, title: null }];
  return starts.map((start, i) => ({
    rows: rows.slice(start.row, i + 1 < starts.length ? starts[i + 1].row : rows.length),
    invoiceNumber: start.number,
    title: start.title
  }));
}

function readWorkbook(XLSX, buffer, fileName) {
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const warnings = [];
  const documents = [];

  function emitDocument(sheet, block, sheetName, rows) {
    const number = block.invoiceNumber
      ? { number: block.invoiceNumber, source: 'block-title' }
      : reader.findInvoiceNumber(block.rows, sheetName);
    const date = reader.findDate(block.rows) || reader.findDate(rows);
    const party = findParty(block.rows) || findParty(rows);
    const computed = Math.round(sheet.lines.reduce((sum, l) => sum + (Number(l.lineTotal) || 0), 0) * 100) / 100;
    const discount = sheet.summary.discount || 0;
    const typedTotal = sheet.summary.total !== undefined ? sheet.summary.total : null;
    const expectedTotal = Math.round((computed - discount) * 100) / 100;

    const docWarnings = sheet.warnings.slice();
    if (!number.number) docWarnings.push('لم أجد رقم الفاتورة');
    if (!date) docWarnings.push('لم أجد تاريخ الفاتورة');
    const missingPrice = sheet.lines.filter(l => l.unitPrice === null).length;
    const missingQty = sheet.lines.filter(l => l.qty === null).length;
    if (missingPrice) docWarnings.push(missingPrice + ' بند بلا سعر');
    if (missingQty) docWarnings.push(missingQty + ' بند بلا كمية');
    if (typedTotal !== null && Math.abs(typedTotal - expectedTotal) > 0.05) {
      docWarnings.push('الإجمالي المكتوب ' + typedTotal + ' والمحسوب من البنود ' + expectedTotal);
    }
    if (sheet.categoryReview && sheet.categoryReview.length) {
      docWarnings.push(sheet.categoryReview.length + ' بند بلا تصنيف واضح -> ' + REVIEW_CATEGORY);
    }

    documents.push({
      sourceFile: fileName,
      sourceSheet: sheetName,
      blockTitle: block.title || null,
      fileHash,
      invoiceNumber: number.number,
      invoiceNumberSource: number.source,
      date: date ? date.iso : null,
      party,
      lines: sheet.lines,
      lineCount: sheet.lines.length,
      computedTotal: computed,
      discount,
      typedTotal,
      typedCandidates: typedTotal === null ? [] : [typedTotal],
      expectedTotal,
      summary: sheet.summary,
      leftovers: sheet.leftovers,
      warnings: docWarnings,
      categories: Array.from(new Set(sheet.lines.map(l => l.category))),
      referenceOnly: /قائمة|قائمه/.test(fileName),
      firstLineNo: sheet.lines.length ? sheet.lines[0].lineNo : null,
      lastLineNo: sheet.lines.length ? sheet.lines[sheet.lines.length - 1].lineNo : null
    });
  }

  wb.SheetNames.forEach(sheetName => {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
    if (!rows.length) return;
    const blocks = splitInvoiceBlocks(rows);
    blocks.forEach(block => {
      const sheet = readSheetWithCategories(block.rows, sheetName);
      if (!sheet.lines || !sheet.lines.length) return;
      emitDocument(sheet, block, sheetName, rows);
    });
  });

  const references = documents.filter(d => d.referenceOnly);
  const invoices = documents.filter(d => !d.referenceOnly);
  return { fileHash, documents: invoices, references, warnings };
}

/**
 * Joins the pages of one invoice, in the same workbook or in separate files.
 * A page belongs to an invoice when it carries the same number and its first
 * line number continues the last one already read (either side).
 */
function mergePages(documents) {
  let current = documents;
  for (let guard = 0; guard < 20; guard++) {
    const next = mergePass(current);
    if (next.length === current.length) { current = next; break; }
    current = next;
  }
  current.forEach(finaliseDocument);
  return current;
}

/**
 * After the pages are joined: one warning each, and the typed total that agrees
 * with the lines (a page can carry a page subtotal, or a stray "1" from a count
 * line, so the closest typed total wins).
 */
function finaliseDocument(doc) {
  const candidates = (doc.typedCandidates || []).filter(v => v !== null && v !== undefined && v !== 0);
  if (candidates.length) {
    let best = candidates[0];
    candidates.forEach(v => { if (Math.abs(v - doc.expectedTotal) < Math.abs(best - doc.expectedTotal)) best = v; });
    doc.typedTotal = best;
  } else {
    doc.typedTotal = doc.typedTotal === undefined ? null : doc.typedTotal;
  }
  delete doc.typedCandidates;
  const seen = {};
  doc.warnings = doc.warnings.filter(w => {
    if (seen[w]) return false;
    seen[w] = true;
    return true;
  }).filter(w => !(doc.date && w === 'لم أجد تاريخ الفاتورة'))
    .filter(w => !(doc.invoiceNumber && w === 'لم أجد رقم الفاتورة'));
  doc.expectedTotal = Math.round((doc.computedTotal - (doc.discount || 0)) * 100) / 100;
  const mismatch = doc.typedTotal !== null && doc.typedTotal !== undefined && Math.abs(doc.typedTotal - doc.expectedTotal) > 0.05;
  if (mismatch) doc.warnings.push('الإجمالي المكتوب ' + doc.typedTotal + ' والمحسوب من البنود ' + doc.expectedTotal);
  return doc;
}

function mergePass(documents) {
  const merged = [];
  for (const doc of documents) {
    const key = doc.invoiceNumber || ('sheet:' + doc.sourceSheet + ':' + doc.sourceFile);
    let target = null;
    let placeFirst = false;
    for (const candidate of merged) {
      if ((candidate.invoiceNumber || ('sheet:' + candidate.sourceSheet + ':' + candidate.sourceFile)) !== key) continue;
      if (candidate.lastLineNo !== null && doc.firstLineNo !== null && doc.firstLineNo === candidate.lastLineNo + 1) { target = candidate; placeFirst = false; break; }
      if (candidate.firstLineNo !== null && doc.lastLineNo !== null && doc.lastLineNo + 1 === candidate.firstLineNo) { target = candidate; placeFirst = true; break; }
    }
    if (!target) { merged.push(doc); continue; }

    target.lines = placeFirst ? doc.lines.concat(target.lines) : target.lines.concat(doc.lines);
    target.lineCount = target.lines.length;
    target.firstLineNo = target.lines.length ? target.lines[0].lineNo : null;
    target.lastLineNo = target.lines.length ? target.lines[target.lines.length - 1].lineNo : null;
    target.computedTotal = Math.round(target.lines.reduce((sum, l) => sum + (Number(l.lineTotal) || 0), 0) * 100) / 100;
    target.discount = Math.round(((target.discount || 0) + (doc.discount || 0)) * 100) / 100;
    target.expectedTotal = Math.round((target.computedTotal - target.discount) * 100) / 100;
    target.categories = Array.from(new Set(target.lines.map(l => l.category)));
    target.pages = (target.pages || 1) + (doc.pages || 1);
    target.mergedFrom = (target.mergedFrom || [target.sourceFile + ' / ' + target.sourceSheet])
      .concat(doc.mergedFrom || [doc.sourceFile + ' / ' + doc.sourceSheet]);
    target.typedCandidates = (target.typedCandidates || [target.typedTotal]).concat([doc.typedTotal]);
    if (doc.typedTotal !== null && doc.typedTotal !== undefined) target.typedTotal = doc.typedTotal;
    if (!target.date && doc.date) target.date = doc.date;
    if (!target.party && doc.party) target.party = doc.party;
    target.warnings = target.warnings.filter(w => w.indexOf('الإجمالي المكتوب') === -1 && w.indexOf('بلا سعر') === -1)
      .concat(doc.warnings.filter(w => w.indexOf('الإجمالي المكتوب') === -1 && w.indexOf('بلا سعر') === -1));
  }
  return merged;
}

/**
 * A «قائمة الأصناف» file re-lists the items of an invoice with their real
 * classification. Where a line number matches, that classification wins.
 */
function applyReferences(documents, references) {
  const report = [];
  for (const reference of references || []) {
    const byNo = {};
    reference.lines.forEach(line => {
      if (line.lineNo === null || line.lineNo === undefined) return;
      if (line.category && line.category !== REVIEW_CATEGORY) byNo[String(line.lineNo)] = line.category;
    });
    const target = documents.find(d => d.invoiceNumber && String(d.invoiceNumber) === String(reference.invoiceNumber));
    if (!target) { report.push({ reference: reference.sourceFile, applied: 0, reason: 'لا توجد فاتورة مطابقة' }); continue; }
    let applied = 0;
    target.lines.forEach(line => {
      const category = byNo[String(line.lineNo)];
      if (!category) return;
      line.category = category;
      line.categorySource = 'reference';
      applied += 1;
    });
    target.categories = Array.from(new Set(target.lines.map(l => l.category)));
    target.references = (target.references || []).concat(reference.sourceFile);
    target.warnings = target.warnings.filter(w => w.indexOf('بلا تصنيف واضح') === -1);
    const left = target.lines.filter(l => l.category === REVIEW_CATEGORY).length;
    if (left) target.warnings.push(left + ' بند بلا تصنيف واضح -> ' + REVIEW_CATEGORY);
    report.push({ reference: reference.sourceFile, invoice: target.invoiceNumber, applied, left });
  }
  return report;
}

module.exports = { readWorkbook, mergePages, applyReferences, categoryFromText, categoryFromRules, REVIEW_CATEGORY };
