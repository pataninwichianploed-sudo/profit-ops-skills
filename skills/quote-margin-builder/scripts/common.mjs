// Shared helpers. Source of truth: lib/common.mjs. Run `node tools/sync-common.mjs` after editing.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export class InputError extends Error {}

/** Reads UTF-8 (with or without BOM), UTF-16LE, or Windows-874, which Thai Excel often writes. */
export function readText(path) {
  let buf;
  try { buf = fs.readFileSync(path); } catch { throw new InputError(`Cannot read file: ${path}`); }
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-874').decode(buf); }
}

export function readJson(path) {
  try { return JSON.parse(readText(path)); }
  catch (e) { throw e instanceof InputError ? e : new InputError(`${path} is not valid JSON: ${e.message}`); }
}

/** RFC 4180 style parser. Returns [{ line, cells }], blank rows removed. */
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const head = text.split(/\r?\n/, 1)[0];
  const delim = [',', ';', '\t'].map(d => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const out = [];
  let cells = [], cell = '', quoted = false, line = 1, start = 1;
  const endRow = () => {
    cells.push(cell); cell = '';
    if (cells.some(c => c.trim() !== '')) out.push({ line: start, cells });
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell.trim() === '') { cell = ''; quoted = true; }
    else if (c === delim) { cells.push(cell); cell = ''; }
    else if (c === '\n') { endRow(); start = line; }
    else if (c !== '\r') cell += c;
  }
  if (quoted) throw new InputError(`Unclosed quote in the row that starts on line ${start}`);
  if (cell !== '' || cells.length) endRow();
  return out;
}

const arabicDigits = s => s.replace(/[๐-๙]/g, d => String(d.charCodeAt(0) - 0x0e50));

/** Strict on purpose: "1.234,50" is rejected instead of being read as 1.23. */
export function parseNumber(raw) {
  let s = arabicDigits(String(raw)).replace(/[฿$€£\s%]|บาท|THB|USD/gi, '').replace(/−/g, '-');
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  if (!/^[+-]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(s) || !/\d/.test(s)) throw new Error(`not a number: "${raw}"`);
  return sign * Number(s.replace(/,/g, ''));
}

export const DAY = 86400000;
let dateOrder = 'dmy';

/** Dates are UTC-midnight milliseconds. Buddhist-era years (2400+) are converted. */
export function parseDate(raw) {
  const s = arabicDigits(String(raw).trim()).replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  let y, m, d, k;
  if ((k = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) [, y, m, d] = k.map(Number);
  else if ((k = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) {
    [, d, m, y] = k.map(Number);
    if (dateOrder === 'mdy') [d, m] = [m, d];
  } else throw new Error(`not a date (use YYYY-MM-DD or DD/MM/YYYY): "${raw}"`);
  if (y >= 2400) y -= 543;
  const t = Date.UTC(y, m - 1, d), back = new Date(t);
  if (back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) throw new Error(`impossible date: "${raw}"`);
  return t;
}

export const iso = t => new Date(t).toISOString().slice(0, 10);
export const cents = n => Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-7);
export const money = c => c / 100;
export const round = (n, dp = 2) => Number(n.toFixed(dp));

function parseBool(raw) {
  const s = String(raw).trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'ใช่', 'มี'].includes(s)) return true;
  if (['no', 'n', 'false', '0', 'ไม่', 'ไม่ใช่', 'ไม่มี'].includes(s)) return false;
  throw new Error(`not yes/no: "${raw}"`);
}

const parsers = { text: s => s.trim(), number: parseNumber, money: s => cents(parseNumber(s)), date: parseDate, bool: parseBool };
const norm = h => h.trim().toLowerCase().replace(/[\s_\-./]+/g, '');

/**
 * spec: { field: { type, aliases, required, fallback, min } }
 * A bad row goes to `problems` with its line number; it is never dropped silently.
 */
export function toTable(text, spec, label = 'input') {
  const [head, ...body] = parseCsv(text);
  if (!head) throw new InputError(`${label} is empty`);
  const names = head.cells.map(norm);
  const at = {};
  for (const [field, s] of Object.entries(spec)) {
    at[field] = names.findIndex(n => [field, ...(s.aliases ?? [])].map(norm).includes(n));
    if (at[field] < 0 && s.required)
      throw new InputError(`${label}: missing column "${field}" (also accepted: ${(s.aliases ?? []).join(', ') || '-'}). Found: ${head.cells.map(c => c.trim()).join(', ')}`);
  }
  const rows = [], problems = [];
  for (const { line, cells } of body) {
    const row = { line }, errs = [];
    if (cells.length > names.length) errs.push(`has ${cells.length} cells but the header has ${names.length}; quote values that contain the separator`);
    for (const [field, s] of Object.entries(spec)) {
      const raw = at[field] < 0 ? '' : (cells[at[field]] ?? '').trim();
      if (raw === '') {
        if (s.required) errs.push(`${field} is blank`);
        row[field] = s.fallback ?? null;
        continue;
      }
      try {
        row[field] = parsers[s.type ?? 'text'](raw);
        if (s.min !== undefined && row[field] < s.min) errs.push(`${field} is below ${s.min}: "${raw}"`);
      } catch (e) { errs.push(`${field}: ${e.message}`); }
    }
    if (errs.length) problems.push({ file: label, line, issue: errs.join('; ') });
    else rows.push(row);
  }
  return { rows, problems, has: f => at[f] >= 0 };
}

export const loadTable = (path, spec) => toTable(readText(path), spec, path.split(/[\\/]/).pop());

/** Text starting with = + - @ would run as a formula in Excel, so it gets a leading apostrophe. */
export function toCsv(rows) {
  if (!rows.length) return '';
  const cols = [...new Set(rows.flatMap(Object.keys))];
  const cell = v => {
    if (v === null || v === undefined) return '';
    let s = Array.isArray(v) ? v.join('; ') : String(v);
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

export function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new InputError(`Unexpected argument: ${argv[i]}`);
    const key = argv[i].slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else { a[key] = next; i++; }
  }
  return a;
}

const localToday = () => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };

/** options: { name: { type: 'file'|'number'|'date'|'text', required, fallback, min, max } } */
export function readOptions(argv, options) {
  const a = parseArgs(argv), out = {};
  const all = { ...options, csv: { type: 'text' }, 'date-order': { type: 'text', fallback: 'dmy' } };
  for (const k of Object.keys(a)) if (!(k in all)) throw new InputError(`Unknown option --${k}. Options: ${Object.keys(all).map(o => '--' + o).join(' ')}`);
  dateOrder = a['date-order'] ?? 'dmy';
  if (!['dmy', 'mdy'].includes(dateOrder)) throw new InputError('--date-order must be dmy or mdy');
  for (const [k, o] of Object.entries(all)) {
    if (a[k] === undefined) {
      if (o.required) throw new InputError(`Missing --${k}`);
      out[k] = o.fallback === 'today' ? localToday() : o.fallback;
      continue;
    }
    if (a[k] === true) throw new InputError(`--${k} needs a value`);
    try { out[k] = o.type === 'number' ? parseNumber(a[k]) : o.type === 'date' ? parseDate(a[k]) : a[k]; }
    catch (e) { throw new InputError(`--${k}: ${e.message}`); }
    if (o.type === 'number' && ((o.min !== undefined && out[k] < o.min) || (o.max !== undefined && out[k] > o.max)))
      throw new InputError(`--${k} must be between ${o.min ?? '-inf'} and ${o.max ?? 'inf'}`);
  }
  return out;
}

/** Runs only when the file is started directly. Prints JSON; --csv also writes the main table. */
export function cli(metaUrl, options, main) {
  if (!process.argv[1] || metaUrl !== pathToFileURL(fs.realpathSync(process.argv[1])).href) return;
  try {
    const opts = readOptions(process.argv.slice(2), options);
    const result = main(opts);
    if (opts.csv) fs.writeFileSync(opts.csv, toCsv(result.rows));
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    console.error(`Input error: ${e.message}`);
    process.exitCode = 1;
  }
}
