import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { cli, loadTable, money, iso, DAY } from './common.mjs';

export const spec = {
  contract: { required: true, aliases: ['name', 'contract name', 'ชื่อสัญญา', 'สัญญา'] },
  end_date: { type: 'date', required: true, aliases: ['expiry', 'expiry date', 'วันสิ้นสุด'] },
  notice_days: { type: 'number', required: true, min: 0, aliases: ['notice', 'แจ้งล่วงหน้า'] },
  auto_renew: { type: 'bool', required: true, aliases: ['autorenew', 'ต่ออัตโนมัติ'] },
  annual_value: { type: 'money', fallback: 0, aliases: ['value', 'มูลค่าต่อปี'] },
  term_months: { type: 'number', min: 1, aliases: ['renewal term', 'รอบต่ออายุ'] },
  owner: { fallback: '', aliases: ['ผู้รับผิดชอบ'] },
};

/** Always counts from the original date, so 31 Jan + 1 month + 1 month is 31 Mar, not 28 Mar. */
export function addMonths(t, n) {
  const d = new Date(t), y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  return Date.UTC(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
}

export function analyze(input, { today, soon = 30, horizon = 90 }) {
  const rank = ['missed_notice', 'act_now', 'upcoming', 'check_term', 'expired', 'later'];
  const rows = input.map(c => {
    let end = c.end_date, rolled = 0;
    if (c.auto_renew && c.term_months) while (end < today) end = addMonths(c.end_date, ++rolled * c.term_months);
    const deadline = end - c.notice_days * DAY, left = Math.round((deadline - today) / DAY);
    const status = end < today ? (c.auto_renew ? 'check_term' : 'expired')
      : left < 0 ? (c.auto_renew ? 'missed_notice' : 'act_now') : left <= soon ? 'act_now' : left <= horizon ? 'upcoming' : 'later';
    return { contract: c.contract, owner: c.owner, status, notice_deadline: iso(deadline), days_to_deadline: left, end_date: iso(end), auto_renew: c.auto_renew, annual_value: money(c.annual_value), terms_rolled: rolled };
  }).sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || a.days_to_deadline - b.days_to_deadline);
  const count = Object.fromEntries(rank.map(s => [s, rows.filter(r => r.status === s).length]));
  const urgent = rows.filter(r => ['missed_notice', 'act_now'].includes(r.status));
  return { summary: { today: iso(today), contracts: rows.length, ...count, value_needing_action: money(Math.round(urgent.reduce((a, r) => a + r.annual_value * 100, 0))) }, rows, problems: [] };
}

const esc = s => s.replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
function fold(line) { // RFC 5545: at most 75 bytes a line
  let out = '', size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (size + n > 75) { out += '\r\n '; size = 1; }
    out += ch; size += n;
  }
  return out;
}
export function toIcs(rows, today) {
  const day = t => iso(t).replace(/-/g, '');
  const events = rows.filter(r => r.days_to_deadline >= 0 && !['expired', 'check_term'].includes(r.status)).flatMap(r => {
    const t = Date.parse(r.notice_deadline);
    return ['BEGIN:VEVENT', `UID:${createHash('sha256').update(`${r.contract}|${r.end_date}`).digest('hex').slice(0, 32)}@contract-renewal-radar`, `DTSTAMP:${day(today)}T000000Z`,
      `DTSTART;VALUE=DATE:${day(t)}`, `DTEND;VALUE=DATE:${day(t + DAY)}`, `SUMMARY:${esc('Notice deadline: ' + r.contract)}`,
      `DESCRIPTION:${esc(`Contract ends ${r.end_date}. Auto-renew: ${r.auto_renew ? 'yes' : 'no'}.`)}`,
      ...['-P14D', '-P1D'].flatMap(w => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Contract notice deadline', `TRIGGER:${w}`, 'END:VALARM']), 'END:VEVENT'];
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//profit-ops-skills//contract-renewal-radar//EN', ...events, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}

cli(import.meta.url, {
  input: { type: 'file', required: true }, today: { type: 'date', fallback: 'today' }, ics: { type: 'text' },
  soon: { type: 'number', fallback: 30, min: 0 }, horizon: { type: 'number', fallback: 90, min: 0 },
}, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems = t.problems;
  if (o.ics) fs.writeFileSync(o.ics, toIcs(r.rows, o.today));
  return r;
});
