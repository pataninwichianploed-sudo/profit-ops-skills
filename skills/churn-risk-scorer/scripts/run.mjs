import { cli, loadTable, money, iso, round, DAY } from './common.mjs';

export const spec = {
  customer: { required: true, aliases: ['account', 'ลูกค้า'] },
  mrr: { type: 'money', fallback: 0, min: 0, aliases: ['monthly revenue', 'รายได้ต่อเดือน'] },
  last_active: { type: 'date', aliases: ['last login', 'ใช้งานล่าสุด'] },
  usage_before: { type: 'number', min: 0, aliases: ['usage prev', 'ใช้งานเดือนก่อน'] },
  usage_now: { type: 'number', min: 0, aliases: ['usage', 'ใช้งานเดือนนี้'] },
  open_tickets: { type: 'number', min: 0, aliases: ['tickets', 'เรื่องค้าง'] },
  nps: { type: 'number', min: 0, aliases: ['คะแนนความพอใจ'] },
  payment_failed: { type: 'bool', aliases: ['ตัดบัตรไม่ผ่าน'] },
  churned: { type: 'bool', aliases: ['ยกเลิกแล้ว'] },
};

/** Each signal returns null when its data is missing: unknown is not the same as healthy. */
const SIGNALS = [
  { name: 'inactive', max: 30, f: (c, today) => { if (c.last_active === null) return null; const d = Math.round((today - c.last_active) / DAY); return [d >= 30 ? 30 : d >= 14 ? 15 : 0, `no activity for ${d} days`]; } },
  { name: 'usage_drop', max: 30, f: c => { if (!c.usage_before || c.usage_now === null) return null; const p = (1 - c.usage_now / c.usage_before) * 100; return [p >= 50 ? 30 : p >= 25 ? 15 : 0, `usage down ${round(p, 0)}%`]; } },
  { name: 'payment', max: 15, f: c => c.payment_failed === null ? null : [c.payment_failed ? 15 : 0, 'payment failed'] },
  { name: 'tickets', max: 15, f: c => c.open_tickets === null ? null : [c.open_tickets >= 3 ? 15 : c.open_tickets >= 1 ? 5 : 0, `${c.open_tickets} open tickets`] },
  { name: 'nps', max: 10, f: c => c.nps === null ? null : [c.nps <= 6 ? 10 : 0, `NPS ${c.nps}`] },
];

export function analyze(input, { today, high = 60, medium = 30 }) {
  const all = input.map(c => {
    const got = SIGNALS.map(s => ({ s, r: s.f(c, today) })).filter(x => x.r);
    const max = got.reduce((a, x) => a + x.s.max, 0), score = max ? Math.round(got.reduce((a, x) => a + x.r[0], 0) / max * 100) : null;
    const risk = got.length < 2 ? 'not_enough_data' : score >= high ? 'high' : score >= medium ? 'medium' : 'low';
    return {
      churned: c.churned,
      row: { customer: c.customer, risk, score, mrr: money(c.mrr), reasons: got.filter(x => x.r[0] > 0).sort((a, b) => b.r[0] - a.r[0]).map(x => x.r[1]), signals_used: `${got.length}/${SIGNALS.length}` },
    };
  });
  const known = all.filter(a => a.churned !== null && a.row.risk !== 'not_enough_data');
  let backtest = null;
  if (known.length) {
    const flagged = known.filter(a => a.row.risk === 'high'), left = known.filter(a => a.churned), hit = flagged.filter(a => a.churned).length;
    backtest = {
      customers: known.length, churned: left.length, flagged_high: flagged.length, correctly_flagged: hit,
      precision_pct: flagged.length ? round(hit / flagged.length * 100, 1) : null, recall_pct: left.length ? round(hit / left.length * 100, 1) : null,
      too_small_to_trust: left.length < 20,
    };
  }
  const order = ['high', 'medium', 'not_enough_data', 'low'];
  const rows = all.filter(a => a.churned !== true).map(a => a.row).sort((a, b) => order.indexOf(a.risk) - order.indexOf(b.risk) || b.mrr - a.mrr);
  const sum = r => money(Math.round(rows.filter(x => x.risk === r).reduce((a, x) => a + x.mrr * 100, 0)));
  return { summary: { today: iso(today), customers: rows.length, high: rows.filter(r => r.risk === 'high').length, mrr_high: sum('high'), mrr_medium: sum('medium'), not_enough_data: rows.filter(r => r.risk === 'not_enough_data').length }, backtest, rows, problems: [] };
}

cli(import.meta.url, {
  input: { type: 'file', required: true }, today: { type: 'date', fallback: 'today' },
  high: { type: 'number', fallback: 60, min: 1, max: 100 }, medium: { type: 'number', fallback: 30, min: 1, max: 100 },
}, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems = t.problems;
  return r;
});
