import { cli, loadTable, money, round, InputError } from './common.mjs';

export const spec = {
  item: { required: true, aliases: ['description', 'รายการ'] },
  qty: { type: 'number', required: true, min: 0, aliases: ['quantity', 'จำนวน'] },
  unit_cost: { type: 'money', required: true, min: 0, aliases: ['cost', 'ต้นทุนต่อหน่วย', 'ต้นทุน'] },
  margin: { type: 'number', aliases: ['target margin', 'กำไร%'] },
  price: { type: 'money', min: 0, aliases: ['unit_price', 'ราคาต่อหน่วย'] },
};

/** margin = profit / price. It is not markup (profit / cost). All percentages are 0-100. */
export function analyze(input, { margin = 30, floor = 15, discount = 0, step = 1, tax = null } = {}) {
  if (floor > margin) throw new InputError('--floor cannot be higher than --margin');
  const stepC = Math.max(1, Math.round(step * 100)), problems = [], rows = [];
  for (const i of input) {
    const target = i.margin ?? margin;
    if (target < 0 || target >= 100) { problems.push({ file: 'items', line: i.line, issue: `margin must be from 0 to below 100: ${target}` }); continue; }
    const price = i.price ?? Math.ceil(i.unit_cost / (1 - target / 100) / stepC - 1e-9) * stepC;
    const gross = Math.round(i.qty * price), net = Math.round(gross * (1 - discount / 100)), cost = Math.round(i.qty * i.unit_cost);
    const lowest = i.unit_cost / (1 - floor / 100);
    const actual = net > 0 ? (net - cost) / net * 100 : null;
    rows.push({
      item: i.item, qty: i.qty, unit_cost: money(i.unit_cost), unit_price: money(price), net_total: money(net), cost_total: money(cost), profit: money(net - cost),
      margin_pct: actual === null ? null : round(actual, 1),
      max_discount_pct: price > 0 ? Math.max(0, Math.floor((1 - lowest / price) * 1000 + 1e-9) / 10) : 0,
      flag: net < cost ? 'loss' : actual !== null && actual < floor - 1e-9 ? 'below_floor' : '',
    });
  }
  const sum = f => rows.reduce((a, r) => a + Math.round(r[f] * 100), 0);
  const net = sum('net_total'), cost = sum('cost_total'), taxC = tax === null ? null : Math.round(net * tax / 100);
  return {
    summary: {
      net_total: money(net), tax_rate_pct: tax, tax: taxC === null ? null : money(taxC), grand_total: money(net + (taxC ?? 0)),
      internal_cost: money(cost), internal_profit: money(net - cost), internal_margin_pct: net ? round((net - cost) / net * 100, 1) : null,
      discount_pct: discount, floor_pct: floor, flagged: rows.filter(r => r.flag).length, safe_to_send: rows.length > 0 && !problems.length && rows.every(r => !r.flag),
    },
    customer_view: rows.map(r => ({ item: r.item, qty: r.qty, unit_price: r.unit_price, line_total_after_discount: r.net_total })),
    rows, problems,
  };
}

cli(import.meta.url, {
  input: { type: 'file', required: true }, margin: { type: 'number', fallback: 30, min: 0, max: 99 }, floor: { type: 'number', fallback: 15, min: 0, max: 99 },
  discount: { type: 'number', fallback: 0, min: 0, max: 100 }, step: { type: 'number', fallback: 1, min: 0.01 }, tax: { type: 'number', fallback: null, min: 0, max: 100 },
}, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, o);
  r.problems.unshift(...t.problems);
  if (t.problems.length) r.summary.safe_to_send = false;
  return r;
});
