import { cli, loadTable, money, iso, round, DAY } from './common.mjs';

export const spec = {
  sku: { required: true, aliases: ['รหัสสินค้า', 'product'] },
  on_hand: { type: 'number', required: true, min: 0, aliases: ['stock', 'คงเหลือ'] },
  sold: { type: 'number', required: true, min: 0, aliases: ['units sold', 'ขายได้', 'ยอดขาย'] },
  lead_days: { type: 'number', required: true, min: 0, aliases: ['lead time', 'รอของกี่วัน'] },
  on_order: { type: 'number', fallback: 0, min: 0, aliases: ['สั่งแล้ว'] },
  unit_cost: { type: 'money', fallback: 0, min: 0, aliases: ['cost', 'ต้นทุน'] },
  moq: { type: 'number', fallback: 1, min: 1, aliases: ['ขั้นต่ำ'] },
  pack: { type: 'number', fallback: 1, min: 1, aliases: ['pack size', 'บรรจุต่อแพ็ค'] },
};

export function analyze(input, { today, period = 30, safety = 7, cover = 30, overstock = 180, budget = null }) {
  const rows = input.map(s => {
    const daily = s.sold / period, position = s.on_hand + s.on_order;
    const point = Math.ceil(daily * (s.lead_days + safety) - 1e-9), days = daily ? s.on_hand / daily : null;
    let qty = 0;
    if (daily && position <= point) {
      const need = Math.max(s.moq, Math.ceil(daily * (s.lead_days + safety + cover) - 1e-9) - position);
      qty = Math.ceil(need / s.pack - 1e-9) * s.pack;
    }
    // Stock already on order may arrive in time; its date is unknown, so this only looks at what is in hand.
    const gap = daily > 0 && days < s.lead_days;
    const status = !daily ? (s.on_hand ? 'no_sales' : 'inactive') : qty ? (gap ? 'order_now_gap_likely' : 'order_now') : gap ? 'chase_open_order' : days > overstock ? 'overstock' : 'ok';
    return {
      sku: s.sku, status, order_qty: qty, order_cost: money(Math.round(qty * s.unit_cost)), days_of_stock: days === null ? null : round(days, 1),
      runs_out: days === null ? null : iso(today + Math.floor(days) * DAY), reorder_point: point, stock_value: money(Math.round(s.on_hand * s.unit_cost)),
    };
  }).sort((a, b) => (b.order_qty > 0) - (a.order_qty > 0) || (a.days_of_stock ?? Infinity) - (b.days_of_stock ?? Infinity) || 0);
  let left = budget === null ? Infinity : Math.round(budget * 100), spent = 0;
  for (const r of rows) if (r.order_qty) {
    const c = Math.round(r.order_cost * 100);
    r.in_budget = c <= left;
    if (r.in_budget) { left -= c; spent += c; }
  }
  const total = f => money(Math.round(rows.filter(f).reduce((a, r) => a + r.stock_value * 100, 0)));
  return {
    summary: {
      today: iso(today), skus: rows.length, to_order: rows.filter(r => r.order_qty).length, full_order_cost: money(Math.round(rows.reduce((a, r) => a + r.order_cost * 100, 0))),
      budget, cost_within_budget: money(spent), cash_in_slow_stock: total(r => ['overstock', 'no_sales'].includes(r.status)),
    },
    rows, problems: [],
  };
}

cli(import.meta.url, {
  input: { type: 'file', required: true }, today: { type: 'date', fallback: 'today' }, period: { type: 'number', fallback: 30, min: 1 }, safety: { type: 'number', fallback: 7, min: 0 },
  cover: { type: 'number', fallback: 30, min: 0 }, overstock: { type: 'number', fallback: 180, min: 1 }, budget: { type: 'number', fallback: null, min: 0 },
}, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems = t.problems;
  return r;
});
