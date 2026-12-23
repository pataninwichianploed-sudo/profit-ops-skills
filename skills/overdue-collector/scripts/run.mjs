import { cli, loadTable, money, iso, DAY } from './common.mjs';

export const spec = {
  invoice_id: { required: true, aliases: ['invoice', 'invoice no', 'เลขที่ใบแจ้งหนี้', 'เลขที่'] },
  customer: { required: true, aliases: ['client', 'ลูกค้า'] },
  amount: { type: 'money', required: true, min: 0, aliases: ['total', 'ยอดเงิน', 'จำนวนเงิน'] },
  due_date: { type: 'date', required: true, aliases: ['due', 'วันครบกำหนด', 'ครบกำหนด'] },
  paid: { type: 'money', fallback: 0, min: 0, aliases: ['received', 'ชำระแล้ว'] },
  disputed: { type: 'bool', fallback: false, aliases: ['dispute', 'มีข้อโต้แย้ง'] },
};
const bucket = d => d <= 0 ? 'not_due' : d <= 30 ? '1-30' : d <= 60 ? '31-60' : d <= 90 ? '61-90' : '90+';
const stage = d => d <= 0 ? 'none' : d <= 7 ? 'friendly' : d <= 30 ? 'firm' : d <= 60 ? 'final' : 'human_call';

export function analyze(input, { today }) {
  const rows = input.map(r => ({ ...r, open: r.amount - r.paid, days: Math.round((today - r.due_date) / DAY) })).filter(r => r.open > 0);
  const credits = input.filter(r => r.paid > r.amount).map(r => ({ invoice_id: r.invoice_id, customer: r.customer, credit: money(r.paid - r.amount) }));
  const buckets = Object.fromEntries(['not_due', '1-30', '31-60', '61-90', '90+'].map(b => [b, 0]));
  const customers = new Map();
  for (const r of rows) {
    buckets[bucket(r.days)] += r.open;
    if (r.days <= 0) continue;
    const c = customers.get(r.customer) ?? { customer: r.customer, overdue: 0, disputed: 0, oldest_days: 0, weight: 0, invoices: [] };
    if (r.disputed) c.disputed += r.open;
    else {
      c.overdue += r.open; c.weight += r.open * r.days; c.oldest_days = Math.max(c.oldest_days, r.days);
      c.invoices.push({ invoice_id: r.invoice_id, open: money(r.open), due_date: iso(r.due_date), days_overdue: r.days });
    }
    customers.set(r.customer, c);
  }
  const queue = [...customers.values()].sort((a, b) => b.weight - a.weight)
    .map(({ weight, ...c }) => ({ ...c, overdue: money(c.overdue), disputed: money(c.disputed), reminder: c.overdue ? stage(c.oldest_days) : 'hold_disputed' }));
  const total = Object.values(buckets).reduce((a, b) => a + b, 0);
  return {
    summary: {
      today: iso(today), open_total: money(total), overdue_total: money(total - buckets.not_due),
      disputed_overdue: money(rows.filter(r => r.disputed && r.days > 0).reduce((a, r) => a + r.open, 0)),
      buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, money(v)])),
    },
    queue,
    rows: rows.map(r => ({ invoice_id: r.invoice_id, customer: r.customer, open: money(r.open), due_date: iso(r.due_date), days_overdue: Math.max(0, r.days), bucket: bucket(r.days), disputed: r.disputed })),
    credits, problems: [],
  };
}

cli(import.meta.url, { input: { type: 'file', required: true }, today: { type: 'date', fallback: 'today' } }, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems = t.problems;
  return r;
});
