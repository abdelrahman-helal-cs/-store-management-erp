/**
 * workbookReader.js - turns one of the shop's invoice workbooks into lines.
 *
 * The files were not made from one template: the header row moves, the item
 * column is called الصنف or البيان or الوصف, quantity is الكمية or العدد,
 * price is السعر or الفئة, and the summary sits above the items, below them,
 * or on a second sheet. This reader finds the header by its words, not by its
 * position, and reports anything it could not place instead of guessing.
 *
 * Pure functions over a matrix of cells: no file system, no database, so it can
 * be tested on the real workbooks and reused inside the window.
 */
'use strict';

/** Normalise Arabic and Latin header text so synonyms collapse to one key. */
function normalise(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')   // diacritics and tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))  // Arabic-Indic digits
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const COLUMN_WORDS = {
  no: ['م', 'م.', 'رقم', 'رقم البند', 'مسلسل', '#', 'no', 'no.', 'seq'],
  item: ['الصنف', 'اسم الصنف', 'البيان', 'بيان', 'الاصناف', 'المنتج', 'اسم الجهاز', 'الجهاز', 'اسم المنتج', 'item', 'product'],
  desc: ['الوصف', 'وصف', 'التفاصيل', 'description', 'details'],
  qty: ['الكميه', 'الكميه / العدد', 'العدد', 'كميه', 'qty', 'quantity', 'count'],
  unit: ['الوحده', 'وحده', 'unit', 'uom'],
  package: ['البوكس', 'نوع البوكس', 'العبوه', 'العبوه / البوكس', 'package', 'pack'],
  price: ['السعر', 'سعر', 'سعر الوحده', 'سعر القطعه', 'سعر القطعه / الفئه', 'الفئه', 'سعر الفئه', 'ثمن', 'price', 'unit price', 'class'],
  total: ['الاجمالي', 'السعر الاجمالي', 'القيمه', 'قيمه', 'قيمة البند', 'اجمالي البند', 'total', 'amount', 'line total']
};

function classifyHeader(cellText) {
  const text = normalise(cellText);
  if (!text) return null;
  // a name column spelled differently: "البيان (الصنف)", "اسم الجهاز", "بيان البند"
  if (/^(البيان|اسم|بيان)\b/.test(text) && text.indexOf('اجمالي') === -1 && text.indexOf('سعر') === -1) {
    return { key: 'item', exact: false };
  }
  for (const key of Object.keys(COLUMN_WORDS)) {
    for (const word of COLUMN_WORDS[key]) {
      const w = normalise(word);
      if (!w) continue;
      if (text === w) return { key, exact: true };
    }
  }
  // a header cell can carry the unit in brackets: "سعر الوحدة (ج.م)"
  const moneyWord = text.indexOf('سعر') !== -1 || text.indexOf('اجمالي') !== -1 || text.indexOf('قيمه') !== -1;
  for (const key of Object.keys(COLUMN_WORDS)) {
    if (key === 'unit' && moneyWord) continue;
    for (const word of COLUMN_WORDS[key]) {
      const w = normalise(word);
      if (w.length >= 3 && text.indexOf(w) !== -1) return { key, exact: false };
    }
  }
  return null;
}

/** Which row holds the column names: the first row that names an item and a price or quantity. */
function findHeaderRow(rows) {
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const row = rows[r] || [];
    const found = {};
    row.forEach((cell, c) => {
      const hit = classifyHeader(cell);
      if (!hit) return;
      if (found[hit.key] === undefined || (hit.exact && !found[hit.key].exact)) {
        found[hit.key] = { column: c, exact: hit.exact, text: String(cell) };
      }
    });
    const hasItem = !!(found.item || found.desc);
    const hasNumber = !!(found.qty || found.price || found.total);
    if (hasItem && hasNumber) return { rowIndex: r, columns: found };
  }
  return null;
}

const SUMMARY_WORDS = [
  { key: 'discount', words: ['الخصم', 'خصم', 'discount'] },
  { key: 'subtotal', words: ['المجموع', 'المجموع الفرعي', 'اجمالي قبل الخصم', 'subtotal'] },
  { key: 'total', words: ['الاجمالي', 'الاجمالي النهائي', 'الصافي', 'المبلغ المستحق', 'total', 'grand total'] },
  { key: 'paid', words: ['المدفوع', 'المسدد', 'paid'] },
  { key: 'remaining', words: ['المتبقي', 'الباقي', 'remaining'] },
  { key: 'count', words: ['عدد الاصناف', 'عدد البنود', 'عدد القطع', 'items count'] }
];

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  const text = String(value)
    .replace(/[\u066b\u066c]/g, '.')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[^\d.\-]/g, '');
  if (!text || text === '-' || text === '.') return null;
  const n = Number(text);
  return isFinite(n) ? n : null;
}

/** A row that carries a summary label rather than an item. */
function summaryLabel(row) {
  for (let c = 0; c < Math.min(row.length, 4); c++) {
    const text = normalise(row[c]);
    if (!text) continue;
    for (const group of SUMMARY_WORDS) {
      for (const word of group.words) {
        const w = normalise(word);
        if (text === w || text.indexOf(w) === 0) return group.key;
      }
    }
  }
  return null;
}

function numbersIn(row, fromColumn) {
  const out = [];
  for (let c = fromColumn === undefined ? 0 : fromColumn; c < row.length; c++) {
    const n = toNumber(row[c]);
    if (n !== null) out.push({ column: c, value: n });
  }
  return out;
}

/**
 * Reads one sheet.
 * @returns {{headerRow:number, columns:object, lines:Array, summary:object, warnings:string[], leftovers:Array}}
 */
function readSheet(rows) {
  const warnings = [];
  const header = findHeaderRow(rows);
  if (!header) {
    return { headerRow: null, columns: {}, lines: [], summary: {}, warnings: ['لم أجد صف العناوين في هذه الورقة'], leftovers: [] };
  }
  const col = key => (header.columns[key] ? header.columns[key].column : null);

  const lines = [];
  const summary = {};
  const leftovers = [];
  let itemNo = 0;

  for (let r = header.rowIndex + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const label = summaryLabel(row);
    if (label) {
      const numbers = numbersIn(row);
      if (numbers.length) {
        // the value that matters is the last number on the row
        summary[label] = numbers[numbers.length - 1].value;
        if (label === 'total' && numbers.length > 1) summary.total = numbers[numbers.length - 1].value;
      }
      continue;
    }

    const itemCell = col('item') !== null ? row[col('item')] : null;
    const descCell = col('desc') !== null ? row[col('desc')] : null;
    const name = String(itemCell === null || itemCell === undefined ? '' : itemCell).trim()
      || String(descCell === null || descCell === undefined ? '' : descCell).trim();

    const qty = col('qty') !== null ? toNumber(row[col('qty')]) : null;
    const price = col('price') !== null ? toNumber(row[col('price')]) : null;
    const lineTotal = col('total') !== null ? toNumber(row[col('total')]) : null;
    const packageType = col('package') !== null ? String(row[col('package')] || '').trim() : '';
    const unit = col('unit') !== null ? String(row[col('unit')] || '').trim() : '';
    const noCell = col('no') !== null ? toNumber(row[col('no')]) : null;

    const looksLikeItem = !!name && (qty !== null || price !== null || lineTotal !== null);
    if (!looksLikeItem) {
      const nonEmpty = row.some(v => v !== null && v !== undefined && String(v).trim() !== '');
      if (nonEmpty && lines.length > 0) leftovers.push({ row: r + 1, cells: row.slice(0, 8) });
      continue;
    }

    itemNo += 1;
    const originalNo = col('originalNo') !== null ? toNumber(row[col('originalNo')]) : null;
    lines.push({
      lineNo: originalNo !== null ? originalNo : (noCell !== null ? noCell : itemNo),
      name: name,
      description: col('desc') !== null && String(itemCell || '').trim() ? String(descCell || '').trim() : '',
      unit: unit,
      packageType: packageType,
      qty: qty,
      unitPrice: price,
      lineTotal: lineTotal !== null ? lineTotal : (qty !== null && price !== null ? Math.round(qty * price * 100) / 100 : null),
      row: r + 1
    });
  }

  const missing = [];
  if (col('qty') === null) missing.push('الكمية');
  if (col('price') === null) missing.push('السعر');
  if (col('item') === null && col('desc') === null) missing.push('الصنف');
  if (missing.length) warnings.push('لم أجد عمود: ' + missing.join('، '));

  return { headerRow: header.rowIndex + 1, columns: header.columns, lines, summary, warnings, leftovers };
}

/** Invoice number from the title rows or the sheet name. */
function findInvoiceNumber(rows, sheetName) {
  const patterns = [
    /فاتوره\s*(?:رقم)?\s*[:#-]?\s*(\d{2,})/,
    /رقم\s*[:#]\s*(\d{2,})/,
    /invoice\s*(?:no\.?|number)?\s*[:#-]?\s*(\d{2,})/i
  ];
  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    const row = rows[r] || [];
    for (const cell of row) {
      const text = normalise(cell);
      if (!text) continue;
      for (const pattern of patterns) {
        const m = text.match(pattern);
        if (m) return { number: m[1], source: 'title' };
      }
    }
  }
  // a label cell with the number in the next cell: "رقم الفاتورة:" | 9410
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const text = normalise(row[c]);
      if (!text || text.indexOf('رقم الفاتوره') === -1) continue;
      for (let k = c + 1; k < row.length; k++) {
        const value = normalise(row[k]);
        if (!value) continue;
        const m = value.match(/(\d{2,})/);
        if (m) return { number: m[1], source: 'label' };
        break;
      }
    }
  }
  const fromSheet = normalise(sheetName).match(/(\d{2,})/);
  if (fromSheet) return { number: fromSheet[1], source: 'sheet-name' };
  return { number: null, source: null };
}

/** A date cell anywhere in the first rows, or in a "التاريخ" row. */
function findDate(rows) {
  const isDate = v => v instanceof Date && !isNaN(v.getTime());
  const parseText = v => {
    const text = String(v || '').trim();
    const m = text.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
    if (!m) return null;
    let [_, d, mo, y] = m;
    if (y.length === 2) y = '20' + y;
    const day = Number(d), month = Number(mo), year = Number(y);
    if (day > 31 || month > 12) return null;
    return { day, month, year };
  };
  const MONTHS = {
    'يناير': 1, 'فبراير': 2, 'مارس': 3, 'ابريل': 4, 'أبريل': 4, 'مايو': 5, 'يونيو': 6,
    'يوليو': 7, 'اغسطس': 8, 'أغسطس': 8, 'سبتمبر': 9, 'اكتوبر': 10, 'أكتوبر': 10,
    'نوفمبر': 11, 'ديسمبر': 12
  };
  const build = (day, month, year) => {
    if (!day || !month || !year) return null;
    if (day > 31 || month > 12) return null;
    return String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  };
  const fromText = raw => {
    const text = normalise(raw);
    let m = text.match(/(\d{4})[\/\-.]?(\d{1,2})[\/\-.](\d{1,2})/);
    if (m) return build(Number(m[3]), Number(m[2]), Number(m[1]));
    m = text.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
    if (m) {
      let year = Number(m[3]);
      if (year < 100) year += 2000;
      return build(Number(m[1]), Number(m[2]), year);
    }
    m = text.match(/(\d{1,2})\s*([\u0600-\u06FF]+)\s*(\d{4})?/);
    if (m) {
      const month = MONTHS[m[2]];
      if (month) return build(Number(m[1]), month, Number(m[3]) || new Date().getFullYear());
    }
    return null;
  };

  // a cell that says التاريخ / date wins over a bare date elsewhere
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const text = normalise(row[c]);
      if (text.indexOf('التاريخ') === -1 && text.indexOf('date') === -1) continue;
      for (let k = c; k < Math.min(row.length, c + 3); k++) {
        const iso = fromText(row[k]);
        if (iso) return { iso, raw: row[k] };
      }
    }
  }
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const row = rows[r] || [];
    for (const cell of row) {
      if (isDate(cell)) return { iso: cell.toISOString().slice(0, 10), raw: cell };
      const iso = fromText(cell);
      if (iso) return { iso, raw: cell };
    }
  }
  return null;
}

module.exports = {
  normalise, classifyHeader, findHeaderRow, readSheet, findInvoiceNumber, findDate, toNumber, summaryLabel
};
