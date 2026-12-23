import { cli, loadTable, money, iso, DAY } from './common.mjs';

export const invoiceSpec = {
  invoice_id: { required: true, aliases: ['invoice', 'invoice no', 'เลขที่ใบแจ้งหนี้', 'เลขที่'] },
  customer: { fallback: '', aliases: ['client', 'ลูกค้า'] },
  amount: { type: 'money', required: true, min: 1, aliases: ['total', 'ยอดเงิน', 'จำนวนเงิน'] },
  date: { type: 'date', required: true, aliases: ['invoice date', 'วันที่'] },
};
export const paymentSpec = {
  date: { type: 'date', required: true, aliases: ['วันที่'] },
  amount: { type: 'money', required: true, aliases: ['credit', 'deposit', 'เงินเข้า', 'จำนวนเงิน'] },
  reference: { fallback: '', aliases: ['description', 'memo', 'รายละเอียด', 'หมายเหตุ'] },
};

/** "INV-001" also matches "inv 001" and "INV001", but not "INV-0011". */
function findIds(reference, invoices) {
  const hits = [];
  for (const inv of invoices) {
    const parts = inv.invoice_id.match(/[\p{L}\p{M}]+|\p{N}+/gu);
    if (!parts || parts.join('').length < 3) continue;
    const m = new RegExp(`(?<![A-Za-z0-9])${parts.join('[\\s\\-_/.]*')}(?![A-Za-z0-9])`, 'iu').exec(reference);
    if (m) hits.push({ inv, from: m.index, to: m.index + m[0].length });
  }
  return hits.filter(h => !hits.some(o => o !== h && o.from <= h.from && o.to >= h.to && o.to - o.from > h.to - h.from)).map(h => h.inv);
}

export function analyze(invoices, payments, { tolerance = 0, window = 120 } = {}) {
  const problems = [], tol = Math.round(tolerance * 100), seen = new Set();
  invoices = invoices.filter(i => {
    const key = i.invoice_id.toUpperCase();
    if (seen.has(key)) { problems.push({ file: 'invoices', line: i.line, issue: `duplicate invoice_id ${i.invoice_id}; only the first was used` }); return false; }
    return seen.add(key);
  }).map(i => ({ ...i, paid: 0, lines: [], match: 'none' }));

  const review = [], loose = [];
  const show = (p, reason, candidates = []) => ({ payment_line: p.line, date: iso(p.date), amount: money(p.amount), reference: p.reference, reason, candidates: candidates.map(c => c.invoice_id) });
  const apply = (inv, amount, p, match) => { inv.paid += amount; inv.lines.push(p.line); inv.match = match; };
  let nonReceipts = 0;

  for (const p of payments) {
    if (p.amount <= 0) { nonReceipts++; continue; }
    const hits = findIds(p.reference, invoices);
    if (hits.length === 1) apply(hits[0], p.amount, p, 'reference');
    else if (hits.length > 1) {
      const open = hits.map(h => h.amount - h.paid);
      if (open.every(o => o > 0) && open.reduce((a, b) => a + b, 0) === p.amount) hits.forEach((h, i) => apply(h, open[i], p, 'reference'));
      else review.push(show(p, 'names several invoices but does not equal their open total', hits));
    } else loose.push(p);
  }

  // Without a reference, an amount only counts as a suggestion, and only when it fits one invoice both ways.
  const fits = loose.map(p => invoices.filter(i => i.paid === 0 && Math.abs(i.amount - p.amount) <= tol && p.date >= i.date && p.date - i.date <= window * DAY));
  loose.forEach((p, n) => {
    const c = fits[n];
    if (!c.length) review.push(show(p, 'no invoice fits this amount and date'));
    else if (c.length > 1 || fits.filter(f => f.includes(c[0])).length > 1) review.push(show(p, 'the amount fits more than one pairing', c));
    else { c[0].suggested = p; }
  });

  const rows = invoices.map(i => {
    const diff = i.amount - i.paid;
    const status = i.suggested ? 'suggested' : i.paid === 0 ? 'unpaid' : Math.abs(diff) <= tol ? 'paid' : diff > 0 ? 'partial' : 'overpaid';
    return { invoice_id: i.invoice_id, customer: i.customer, amount: money(i.amount), received: money(i.paid), open: money(diff), status, payment_lines: i.suggested ? [i.suggested.line] : i.lines };
  });
  const sum = (s, f) => money(Math.round(rows.filter(r => s.includes(r.status)).reduce((a, r) => a + r[f] * 100, 0)));
  return {
    summary: {
      invoices: rows.length, paid: rows.filter(r => r.status === 'paid').length,
      invoiced: sum(['paid', 'partial', 'overpaid', 'unpaid', 'suggested'], 'amount'),
      confirmed_received: sum(['paid', 'partial', 'overpaid'], 'received'),
      still_open: sum(['unpaid', 'partial', 'suggested'], 'open'), overpaid: Math.abs(sum(['overpaid'], 'open')),
      awaiting_confirmation: sum(['suggested'], 'amount'), payments_to_review: review.length, non_receipt_lines_skipped: nonReceipts,
    },
    rows, review, problems,
  };
}

cli(import.meta.url, {
  invoices: { type: 'file', required: true }, payments: { type: 'file', required: true },
  tolerance: { type: 'number', fallback: 0, min: 0 }, window: { type: 'number', fallback: 120, min: 0 },
}, o => {
  const i = loadTable(o.invoices, invoiceSpec), p = loadTable(o.payments, paymentSpec);
  const r = analyze(i.rows, p.rows, o);
  r.problems.unshift(...i.problems, ...p.problems);
  return r;
});
