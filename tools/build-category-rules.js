/**
 * build-category-rules.js - writes data/category-rules.json from the items that
 * carry no classification in their own file, using the split the shop approved.
 *
 *   node tools/build-category-rules.js <db-with-review-items>
 */
'use strict';
const fs = require('fs');
const path = require('path');
const driver = require('../src/db/sqliteDriver');

const file = process.argv[2] || '/tmp/build.db';
const db = driver.open(file);
const rows = driver.all(db, "SELECT name, unit FROM inventory WHERE category = 'للمراجعة' ORDER BY name");

const KEYWORD_RULES = [
  { category: 'بوكسات عطور', words: ['قطع 30', 'قطع ٣٠', '6 قطع', '٦ قطع'] },
  // short words are matched as whole words: «فيش» sits inside «كونفيشن»
  { category: 'كابلات وكهربا', words: ['سلك', 'كابل', 'bnc', 'male', 'adaptore', 'power', 'مفتاح', 'لمبه'] },
  { category: 'اوت لت', words: ['اوت لت', 'أوت لت', 'اوتلت', 'أوتلت', 'outlet'] }
];
const UNIT_RULES = [{ category: 'عبوات مفردة', units: ['عدد'] }];

// the shop's split put this one with the electrical items; noted, not argued
const EXACT = { 'فرز اول 55': 'كابلات وكهربا' };
const FALLBACK = 'عطور';

const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const counts = {};
const exact = {};
rows.forEach(r => {
  const name = norm(r.name);
  if (EXACT[name]) { exact[r.name] = EXACT[name]; counts[EXACT[name]] = (counts[EXACT[name]] || 0) + 1; return; }
  const keyword = KEYWORD_RULES.find(rule => rule.words.some(w => name.indexOf(norm(w)) !== -1));
  if (keyword) { counts[keyword.category] = (counts[keyword.category] || 0) + 1; return; }
  const unit = UNIT_RULES.find(rule => rule.units.some(u => norm(u) === norm(r.unit)));
  if (unit) { counts[unit.category] = (counts[unit.category] || 0) + 1; return; }
  exact[r.name] = FALLBACK;
  counts[FALLBACK] = (counts[FALLBACK] || 0) + 1;
});

const payload = {
  version: 1,
  note: 'قواعد تصنيف البنود التي لا يحمل ملفها عمود تصنيف. تُقرأ بالترتيب: الاسم الصريح، ثم الكلمات، ثم الوحدة.',
  exact,
  rules: KEYWORD_RULES.map(r => ({ category: r.category, words: r.words })),
  units: UNIT_RULES,
  fallback: null
};

const out = path.join(__dirname, '..', 'data', 'category-rules.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf-8');

console.log('items:', rows.length, '->', JSON.stringify(counts));
console.log('exact names:', Object.keys(exact).length);
console.log('written:', out);
