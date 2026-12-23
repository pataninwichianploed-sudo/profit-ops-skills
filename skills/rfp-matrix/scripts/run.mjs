import { createHash } from 'node:crypto';
import { cli, readText, loadTable, InputError } from './common.mjs';

const MUST = /\b(must|shall|mandatory|(is|are) required|required to)\b|(?<!ถูก)ต้อง(?!การ)|ห้าม|ไม่น้อยกว่า|ไม่เกิน/i;
const SHOULD = /\b(should|preferred|desirable)\b|(?<!สม)ควร/i;
const HEADING = /^(#{1,6}\s+|(section|part|หมวด|ส่วนที่|บทที่)\s*[\d๐-๙ivx]+)/i;
const BULLET = /^\s*(\(?[\d๐-๙]+(\.[\d๐-๙]+)*[.)]|[\d๐-๙]+(\.[\d๐-๙]+)+|\(?[a-zก-ฮ][.)]|[-*•])\s+/i;

export const responseSpec = {
  id: { required: true, aliases: ['requirement_id'] }, key: { fallback: '' },
  status: { required: true, aliases: ['สถานะ'] }, evidence: { fallback: '', aliases: ['หลักฐาน', 'response'] },
};
const STATUS = ['compliant', 'partial', 'non_compliant'];

export function extract(text) {
  const blocks = []; // wrapped lines are joined back into one paragraph or list item
  let section = '', cur = null;
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) { cur = null; return; }
    if (HEADING.test(line) && !MUST.test(line)) { section = line.replace(/^#+\s*/, ''); cur = null; return; }
    if (!cur || BULLET.test(raw)) blocks.push(cur = { section, line: i + 1, text: line.replace(BULLET, '') });
    else cur.text += ' ' + line;
  });
  const rows = [];
  for (const b of blocks) for (const s of b.text.split(/(?<=[.;])\s+(?=[A-Z])/)) {
    const level = MUST.test(s) ? 'mandatory' : SHOULD.test(s) ? 'desired' : null;
    if (!level) continue;
    rows.push({
      id: `R-${String(rows.length + 1).padStart(3, '0')}`, key: createHash('sha256').update(s).digest('hex').slice(0, 8),
      level, section: b.section, line: b.line, requirement: s, has_number: /[\d๐-๙]/.test(s),
    });
  }
  return rows;
}

export function analyze(text, responses = null) {
  const rows = extract(text), problems = [], byId = new Map();
  for (const r of responses ?? []) {
    const status = r.status.toLowerCase().replace(/[\s-]+/g, '_'), req = rows.find(q => q.id === r.id.toUpperCase());
    const bad = !req ? `${r.id} is not in this document`
      : byId.has(req.id) ? `${r.id} is answered twice; only the first was used`
      : r.key && r.key !== req.key ? `${r.id} was answered for different wording; the document changed`
      : !STATUS.includes(status) ? `status must be one of ${STATUS.join(', ')}` : null;
    if (bad) problems.push({ file: 'responses', line: r.line, issue: bad });
    else byId.set(req.id, { status, evidence: r.evidence });
  }
  for (const r of rows) {
    r.status = byId.get(r.id)?.status ?? 'unanswered';
    r.evidence = byId.get(r.id)?.evidence ?? '';
  }
  const must = rows.filter(r => r.level === 'mandatory');
  const blockers = must.filter(r => r.status !== 'compliant').map(r => r.id);
  return {
    summary: {
      requirements: rows.length, mandatory: must.length, desired: rows.length - must.length,
      mandatory_compliant: must.length - blockers.length, blockers, claims_without_evidence: rows.filter(r => ['compliant', 'partial'].includes(r.status) && !r.evidence).map(r => r.id),
      ready: must.length > 0 && blockers.length === 0,
    },
    rows, problems,
  };
}

cli(import.meta.url, { input: { type: 'file', required: true }, responses: { type: 'file' } }, o => {
  const text = readText(o.input);
  if (text.includes('\0') || text.startsWith('%PDF')) throw new InputError('Give a plain text or Markdown file. Convert PDF/Word to text first.');
  const t = o.responses ? loadTable(o.responses, responseSpec) : null;
  const r = analyze(text, t?.rows);
  if (t) r.problems.unshift(...t.problems);
  return r;
});
