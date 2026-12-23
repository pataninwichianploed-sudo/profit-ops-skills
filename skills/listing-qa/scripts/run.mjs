import { cli, loadTable, readJson, InputError } from './common.mjs';

export const spec = {
  sku: { required: true, aliases: ['รหัสสินค้า'] },
  title: { fallback: '', aliases: ['name', 'ชื่อสินค้า'] },
  description: { fallback: '', aliases: ['รายละเอียด'] },
  price: { type: 'money', aliases: ['ราคา'] },
  compare_at: { type: 'money', aliases: ['compare at price', 'original price', 'ราคาเต็ม'] },
  images: { type: 'number', min: 0, aliases: ['image count', 'จำนวนรูป'] },
  category: { fallback: '', aliases: ['หมวดหมู่'] },
  barcode: { fallback: '', aliases: ['gtin', 'ean', 'upc', 'บาร์โค้ด'] },
};
const RULES = ['title_min', 'title_max', 'description_min', 'description_max', 'images_min', 'banned_words', 'required'];

export function validGtin(code) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = [...code].map(Number), check = d.pop();
  return (10 - d.reverse().reduce((a, n, i) => a + n * (i % 2 ? 1 : 3), 0) % 10) % 10 === check;
}
/** Latin wording must be whole words, so "cures" does not flag "secures". Thai matches anywhere. */
function hasWord(body, w) {
  const e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\const size = s =>');
  return new RegExp((/^[a-z0-9]/.test(w) ? '(?<![a-z0-9])' : '') + e + (/[a-z0-9]$/.test(w) ? '(?![a-z0-9])' : '')).test(body);
}
const size = s => [...s].length;

export function analyze(input, rules) {
  const unknown = Object.keys(rules).filter(k => !RULES.includes(k) && !k.startsWith('_'));
  if (unknown.length) throw new InputError(`Unknown rule: ${unknown.join(', ')}. Known rules: ${RULES.join(', ')}`);
  for (const f of rules.required ?? []) if (!(f in spec)) throw new InputError(`rules.required has an unknown field: ${f}`);
  const count = f => { const m = new Map(); for (const p of input) { const k = f(p); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const titleKey = p => p.title.toLowerCase().replace(/\s+/g, ' '), skus = count(p => p.sku.toLowerCase()), titles = count(titleKey);

  const rows = input.map(p => {
    const errors = [], warnings = [];
    for (const f of rules.required ?? []) if (p[f] === null || p[f] === '') errors.push(`${f} is missing`);
    const t = size(p.title), d = size(p.description);
    if (t && t < rules.title_min) warnings.push(`title has ${t} characters, minimum ${rules.title_min}`);
    if (t > rules.title_max) errors.push(`title has ${t} characters, maximum ${rules.title_max}`);
    if (d && d < rules.description_min) warnings.push(`description has ${d} characters, minimum ${rules.description_min}`);
    if (d > rules.description_max) errors.push(`description has ${d} characters, maximum ${rules.description_max}`);
    if (p.images !== null && p.images < rules.images_min) errors.push(`${p.images} images, minimum ${rules.images_min}`);
    const body = `${p.title}\n${p.description}`.toLowerCase();
    for (const w of rules.banned_words ?? []) if (hasWord(body, w.toLowerCase())) errors.push(`contains banned wording "${w}"`);
    if (p.price !== null && p.price <= 0) errors.push('price is zero or negative');
    if (p.price !== null && p.compare_at !== null && p.compare_at <= p.price) errors.push('original price is not above the selling price');
    if (p.barcode && !validGtin(p.barcode.replace(/[\s-]/g, ''))) errors.push(/e\+/i.test(p.barcode) ? 'barcode was damaged by Excel (scientific notation)' : 'barcode fails its check digit or length');
    if (skus.get(p.sku.toLowerCase()) > 1) errors.push('SKU is used more than once');
    if (t && titles.get(titleKey(p)) > 1) warnings.push('title is identical to another listing');
    return { sku: p.sku, line: p.line, result: errors.length ? 'blocked' : warnings.length ? 'improve' : 'ready', errors, warnings };
  }).sort((a, b) => b.errors.length - a.errors.length || b.warnings.length - a.warnings.length);
  const n = r => rows.filter(x => x.result === r).length;
  return { summary: { listings: rows.length, blocked: n('blocked'), improve: n('improve'), ready: n('ready'), rules_used: rules }, rows, problems: [] };
}

cli(import.meta.url, { input: { type: 'file', required: true }, rules: { type: 'file', required: true } }, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, readJson(o.rules));
  r.problems = t.problems;
  return r;
});
