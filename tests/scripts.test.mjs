import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as C from '../lib/common.mjs';
import * as inv from '../skills/invoice-reconciler/scripts/run.mjs';
import * as due from '../skills/overdue-collector/scripts/run.mjs';
import * as sub from '../skills/subscription-auditor/scripts/run.mjs';
import * as con from '../skills/contract-renewal-radar/scripts/run.mjs';
import * as rfp from '../skills/rfp-matrix/scripts/run.mjs';
import * as quo from '../skills/quote-margin-builder/scripts/run.mjs';
import * as reo from '../skills/reorder-planner/scripts/run.mjs';
import * as chu from '../skills/churn-risk-scorer/scripts/run.mjs';
import * as fee from '../skills/feedback-miner/scripts/run.mjs';
import * as lis from '../skills/listing-qa/scripts/run.mjs';

const eg = (s, f) => new URL(`../skills/${s}/examples/${f}`, import.meta.url);
const text = (s, f) => fs.readFileSync(eg(s, f), 'utf8');
const rows = (t, spec) => C.toTable(t, spec).rows;
const today = C.parseDate('2026-12-01');
const by = (r, k) => Object.fromEntries(r.rows.map(x => [x[k], x]));

test('numbers: strict, Thai digits, currency, accounting negatives', () => {
  for (const [s, n] of [['1,234.50', 1234.5], ['฿๑,๐๐๐', 1000], ['(50)', -50], ['1,000 บาท', 1000], ['.5', 0.5]]) assert.equal(C.parseNumber(s), n);
  for (const s of ['1.234,50', '12,34', 'abc', '-', '1e5']) assert.throws(() => C.parseNumber(s), undefined, s);
  assert.equal(C.cents(1.005), 101); assert.equal(C.cents(-1.005), -101);
});
test('dates: Buddhist era, impossible dates, Excel times', () => {
  assert.equal(C.iso(C.parseDate('25/12/2569')), '2026-12-25');
  assert.equal(C.iso(C.parseDate('2026-12-01 00:00:00')), '2026-12-01');
  for (const s of ['31/02/2026', '1/2/26', '13/13/2026']) assert.throws(() => C.parseDate(s));
});
test('csv: BOM, quotes, blank rows, semicolons, real line numbers', () => {
  const r = C.parseCsv('\uFEFFa;b\r\n\r\n"x;1";"say ""hi""\nbye"\r\nlast;1');
  assert.deepEqual(r.map(x => [x.line, x.cells]), [[1, ['a', 'b']], [3, ['x;1', 'say "hi"\nbye']], [5, ['last', '1']]]);
  assert.throws(() => C.parseCsv('a,b\n"open,1'), C.InputError);
});
test('table: Thai headers work and bad rows are reported, not dropped', () => {
  const t = C.toTable('เลขที่,ลูกค้า,ยอดเงิน,วันครบกำหนด\nA,ก,100,01/11/2569\nB,ข,abc,01/11/2569\nC,ค,1,000,01/11/2569\n', due.spec);
  assert.equal(t.rows.length, 1);
  assert.deepEqual(t.problems.map(p => p.line), [3, 4]);
  assert.throws(() => C.toTable('x,y\n1,2', due.spec), /missing column "invoice_id"/);
});
test('Windows-874 files are read', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-')), 'a.csv');
  fs.writeFileSync(f, Buffer.from([0xa1, 0xd2])); // กา
  assert.equal(C.readText(f), 'กา');
});
test('csv output cannot start a formula', () => assert.match(C.toCsv([{ a: '=1+1', b: -5 }]), /'=1\+1,-5/));

test('invoice-reconciler', () => {
  const r = inv.analyze(rows(text('invoice-reconciler', 'invoices.csv'), inv.invoiceSpec), rows(text('invoice-reconciler', 'payments.csv'), inv.paymentSpec));
  assert.deepEqual(r.rows.map(x => x.status), ['paid', 'partial', 'unpaid', 'unpaid', 'suggested', 'overpaid', 'unpaid']);
  assert.equal(r.summary.confirmed_received, 2850); assert.equal(r.summary.still_open, 4050);
  assert.deepEqual(r.review[0].candidates, ['INV-003', 'INV-004']);
  const go = (i, p) => inv.analyze(rows('invoice_id,amount,date\n' + i, inv.invoiceSpec), rows('date,amount,reference\n' + p, inv.paymentSpec));
  assert.deepEqual(go('INV-1,100,2026-01-01\nINV-2,200,2026-01-01', '2026-01-02,300,INV-1 and INV-2').rows.map(x => x.status), ['paid', 'paid']);
  assert.equal(go('INV-1,100,2026-01-01\nINV-2,200,2026-01-01', '2026-01-02,250,INV-1 INV-2').review.length, 1);
  assert.equal(go('INV-1,100,2026-01-01', '2026-01-02,100,a\n2026-01-03,100,b').rows[0].status, 'unpaid');
  assert.equal(go('INV-1,100,2026-01-01\nINV-1,100,2026-01-01', '2026-01-02,5,x').problems.length, 1);
});
test('overdue-collector', () => {
  const r = due.analyze(rows(text('overdue-collector', 'invoices.csv'), due.spec), { today });
  assert.deepEqual(r.summary.buckets, { not_due: 600, '1-30': 1800, '31-60': 400, '61-90': 0, '90+': 3000 });
  assert.deepEqual(r.queue.map(q => [q.customer, q.reminder]), [['Beta', 'human_call'], ['Alpha', 'final'], ['Gamma', 'hold_disputed']]);
  assert.equal(r.credits[0].credit, 50);
});
test('subscription-auditor', () => {
  const r = sub.analyze(rows(text('subscription-auditor', 'transactions.csv'), sub.spec));
  assert.equal(r.summary.yearly_recurring_cost, 360 * 12 + 200 * 12 + 1200);
  assert.equal(r.rows[0].price_change_pct, 20); assert.equal(r.overlaps[0].yearly_cost, 6720);
  assert.equal(by(r, 'merchant')['Old CRM'].status, 'probably_stopped'); assert.ok(!by(r, 'merchant')['Coffee Shop']);
  const two = ['01', '02', '03'].flatMap(m => [`2026-${m}-01,Cloud,10`, `2026-${m}-15,Cloud,25`]).join('\n');
  assert.equal(sub.analyze(rows('date,merchant,amount\n' + two, sub.spec)).rows.length, 2);
});
test('contract-renewal-radar', () => {
  const r = con.analyze(rows(text('contract-renewal-radar', 'contracts.csv'), con.spec), { today }), c = by(r, 'contract');
  assert.deepEqual(Object.values(c).map(x => x.status), ['missed_notice', 'act_now', 'act_now', 'upcoming', 'expired', 'later']);
  assert.equal(c.Cleaning.end_date, '2027-01-15'); assert.equal(c.Cleaning.notice_deadline, '2026-12-16');
  assert.equal(C.iso(con.addMonths(C.parseDate('2026-01-31'), 1)), '2026-02-28'); assert.equal(C.iso(con.addMonths(C.parseDate('2026-01-31'), 2)), '2026-03-31');
  const uids = con.toIcs([1, 2].map(n => ({ ...c.Cleaning, contract: `สัญญาเช่าสาขา ${n}` })), today).match(/^UID:.*$/gm);
  assert.equal(new Set(uids).size, 2);
  const ics = con.toIcs([{ ...c.Cleaning, contract: 'สัญญาทำความสะอาดสำนักงานใหญ่, ชั้น 5; อาคาร A' }], today);
  assert.ok(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75)); assert.match(ics.replace(/\r\n /g, ''), /ใหญ่\\, ชั้น 5\\; อาคาร/);
});
test('rfp-matrix', () => {
  const doc = text('rfp-matrix', 'rfp.md'), r = rfp.analyze(doc, rows(text('rfp-matrix', 'responses.csv'), rfp.responseSpec));
  assert.deepEqual(r.rows.map(x => [x.line, x.level[0]]), [[5, 'm'], [7, 'm'], [7, 'd'], [12, 'm'], [13, 'd'], [15, 'm']]);
  assert.deepEqual(r.summary.blockers, ['R-002', 'R-006']); assert.equal(r.problems.length, 1);
  assert.equal(rfp.extract('ข้อมูลถูกต้อง และเราต้องการคุณภาพตามสมควร').length, 0);
  assert.match(rfp.analyze('You must sign.', [{ line: 2, id: 'R-001', key: 'old', status: 'compliant', evidence: '' }]).problems[0].issue, /different wording/);
  assert.equal(rfp.analyze('nothing here').summary.ready, false);
});
test('quote-margin-builder', () => {
  const r = quo.analyze(rows(text('quote-margin-builder', 'items.csv'), quo.spec), { discount: 10, step: 10 });
  assert.deepEqual(r.rows.map(x => x.unit_price), [20000, 600, 100]); assert.equal(r.summary.net_total, 25380);
  assert.equal(r.rows[2].flag, 'loss'); assert.equal(r.summary.safe_to_send, false);
  assert.ok(!JSON.stringify(r.customer_view).match(/cost|profit|margin/));
  const one = quo.analyze(rows('item,qty,unit_cost\nA,3,70', quo.spec), { tax: 7 });
  assert.equal(one.rows[0].unit_price, 100); assert.equal(one.summary.grand_total, 321);
  const max = one.rows[0].max_discount_pct;
  assert.equal(quo.analyze(rows('item,qty,unit_cost\nA,1000,70', quo.spec), { discount: max }).rows[0].flag, '');
  assert.equal(quo.analyze(rows('item,qty,unit_cost\nA,1000,70', quo.spec), { discount: max + 0.1 }).rows[0].flag, 'below_floor');
  assert.equal(quo.analyze(rows('item,qty,unit_cost,margin\nA,1,70,100', quo.spec)).problems.length, 1);
});
test('reorder-planner', () => {
  const list = rows(text('reorder-planner', 'stock.csv'), reo.spec), s = by(reo.analyze(list, { today, budget: 8000 }), 'sku');
  assert.equal(s['TEA-01'].order_qty, 468); assert.equal(s['TEA-01'].runs_out, '2026-12-06'); assert.equal(s['TEA-01'].in_budget, false);
  assert.deepEqual(['PEN-05', 'BAG-03', 'CAP-04'].map(k => s[k].status), ['chase_open_order', 'overstock', 'no_sales']);
  const moq = reo.analyze(rows('sku,on_hand,sold,lead_days,moq,pack\nA,0,30,10,100,30', reo.spec), { today });
  assert.equal(moq.rows[0].order_qty, 120);
});
test('churn-risk-scorer', () => {
  const r = by(chu.analyze(rows(text('churn-risk-scorer', 'customers.csv'), chu.spec), { today }), 'customer');
  assert.deepEqual(['Alpha', 'Beta', 'Gamma', 'Delta'].map(k => [r[k].risk, r[k].score]), [['high', 85], ['medium', 35], ['low', 0], ['not_enough_data', 33]]);
  const b = chu.analyze(rows('customer,open_tickets,nps,churned\nA,5,1,yes\nB,5,1,no\nC,0,10,yes\nD,0,10,no', chu.spec), { today }).backtest;
  assert.deepEqual([b.precision_pct, b.recall_pct, b.too_small_to_trust], [50, 50, true]);
});
test('feedback-miner', () => {
  const r = fee.analyze(rows(text('feedback-miner', 'reviews.csv'), fee.spec), JSON.parse(text('feedback-miner', 'themes.json'))), d = r.rows[0];
  assert.deepEqual([d.theme, d.mentions, d.low_ratings, d.recent, d.previous, d.trend], ['delivery', 6, 4, 5, 1, 'up']);
  assert.equal(r.summary.duplicates_removed, 1); assert.equal(r.summary.untagged, 1);
  const same = fee.analyze(rows('text,rating\nดีมาก,5\nดีมาก,5\nดีมาก,5', fee.spec), { good: ['ดี'] }).summary;
  assert.deepEqual([same.reviews, same.duplicates_removed, same.possible_duplicates], [3, 0, 2]);
  assert.throws(() => fee.analyze([], { a: [''] }), /themes must look like/);
});
test('listing-qa', () => {
  const rules = JSON.parse(text('listing-qa', 'rules.json')), r = by(lis.analyze(rows(text('listing-qa', 'listings.csv'), lis.spec), rules), 'sku');
  assert.deepEqual(['S1', 'S2', 'S3', 'S4'].map(k => r[k].result), ['ready', 'blocked', 'blocked', 'improve']);
  for (const [c, ok] of [['4006381333931', true], ['036000291452', true], ['96385074', true], ['4006381333932', false], ['123', false]]) assert.equal(lis.validGtin(c), ok, c);
  const q = t => lis.analyze(rows(`sku,title\nA,${t}`, lis.spec), { banned_words: ['cures', 'รักษาโรค'] }).rows[0].errors.length;
  assert.deepEqual([q('Strap secures bag'), q('Cures all'), q('สบู่รักษาโรคผิว')], [0, 1, 1]);
  const no1 = t => lis.analyze(rows(`sku,title\nA,${t}`, lis.spec), { banned_words: ['no.1', '100% (safe)'] }).rows[0].errors.length;
  assert.deepEqual([no1('No.1 mug'), no1('nox1 mug'), no1('Is 100% (safe) now')], [1, 0, 1]);
  assert.throws(() => lis.analyze([], { titel_max: 5 }), /Unknown rule: titel_max/);
});
