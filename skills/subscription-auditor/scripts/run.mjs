import { cli, loadTable, money, iso, round, DAY } from './common.mjs';

export const spec = {
  date: { type: 'date', required: true, aliases: ['วันที่', 'transaction date'] },
  merchant: { required: true, aliases: ['description', 'vendor', 'payee', 'รายละเอียด', 'ร้านค้า'] },
  amount: { type: 'money', required: true, aliases: ['จำนวนเงิน', 'ยอดเงิน'] },
  category: { fallback: '', aliases: ['หมวด', 'หมวดหมู่'] },
};
const CADENCE = [
  { name: 'weekly', lo: 6, hi: 8, days: 7, perYear: 52, need: 4 },
  { name: 'monthly', lo: 26, hi: 35, days: 30, perYear: 12, need: 3 },
  { name: 'quarterly', lo: 84, hi: 98, days: 91, perYear: 4, need: 3 },
  { name: 'yearly', lo: 350, hi: 380, days: 365, perYear: 1, need: 2 },
];
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const key = m => m.toUpperCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').replace(/(^| )\p{N}{3,}(?= |$)/gu, ' ').replace(/ +/g, ' ').trim() || m.toUpperCase();

function detect(list) {
  const gaps = list.slice(1).map((t, i) => Math.round((t.date - list[i].date) / DAY));
  return CADENCE.find(c => list.length >= c.need && gaps.filter(g => g >= c.lo && g <= c.hi).length / gaps.length >= 0.75);
}
const groupBy = (list, f) => { const m = new Map(); for (const x of list) m.set(f(x), [...(m.get(f(x)) ?? []), x]); return [...m.values()]; };

export function analyze(input, { charges = 'auto', asof } = {}) {
  const neg = input.filter(t => t.amount < 0).length;
  const negative = charges === 'negative' || (charges === 'auto' && neg > input.length / 2);
  const spend = input.filter(t => negative ? t.amount < 0 : t.amount > 0).map(t => ({ ...t, amount: Math.abs(t.amount) })).sort((a, b) => a.date - b.date);
  asof ??= spend.reduce((a, t) => Math.max(a, t.date), 0);

  const rows = [];
  for (const g of groupBy(spend, t => key(t.merchant))) {
    // Two plans at one merchant break the rhythm when mixed, so fall back to splitting by amount.
    const sets = detect(g) ? [g] : groupBy(g, t => t.amount);
    for (const s of sets) {
      const c = detect(s);
      if (!c) continue;
      const first = s[0].amount, last = s.at(-1).amount, mid = median(s.map(t => t.amount));
      const variable = s.filter(t => Math.abs(t.amount - mid) <= mid * 0.3).length / s.length < 0.75;
      const stopped = asof - s.at(-1).date > c.days * 1.5 * DAY;
      const basis = variable ? mid : last;
      rows.push({
        merchant: s.at(-1).merchant, category: s.at(-1).category, cadence: c.name, charges: s.length,
        last_charge: iso(s.at(-1).date), last_amount: money(last), yearly_cost: stopped ? 0 : money(Math.round(basis * c.perYear)),
        price_change_pct: variable ? null : round((last - first) / first * 100, 1),
        status: stopped ? 'probably_stopped' : variable ? 'variable_amount' : 'active',
      });
    }
  }
  rows.sort((a, b) => b.yearly_cost - a.yearly_cost);
  const live = rows.filter(r => r.status !== 'probably_stopped');
  return {
    summary: {
      as_of: iso(asof), charges_read_as: negative ? 'negative amounts' : 'positive amounts', transactions: spend.length,
      other_sign_lines_ignored: input.length - spend.length, recurring_active: live.length,
      yearly_recurring_cost: round(live.reduce((a, r) => a + r.yearly_cost, 0)), price_increases: live.filter(r => r.price_change_pct > 0).length,
    },
    overlaps: groupBy(live.filter(r => r.category), r => r.category).filter(g => g.length > 1)
      .map(g => ({ category: g[0].category, merchants: g.map(r => r.merchant), yearly_cost: round(g.reduce((a, r) => a + r.yearly_cost, 0)) })),
    rows, problems: [],
  };
}

cli(import.meta.url, { input: { type: 'file', required: true }, charges: { type: 'text', fallback: 'auto' }, asof: { type: 'date' } }, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems = t.problems;
  return r;
});
