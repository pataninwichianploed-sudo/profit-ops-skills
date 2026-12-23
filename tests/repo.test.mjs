import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url));
const skills = fs.readdirSync(path.join(root, 'skills'));
const common = fs.readFileSync(path.join(root, 'lib/common.mjs'), 'utf8');
const D = ['--today', '2026-12-01'];
const cases = {
  'invoice-reconciler': [{ invoices: 'invoices.csv', payments: 'payments.csv' }], 'overdue-collector': [{ input: 'invoices.csv' }, D],
  'subscription-auditor': [{ input: 'transactions.csv' }], 'contract-renewal-radar': [{ input: 'contracts.csv' }, D],
  'rfp-matrix': [{ input: 'rfp.md', responses: 'responses.csv' }], 'quote-margin-builder': [{ input: 'items.csv' }],
  'reorder-planner': [{ input: 'stock.csv' }, D], 'churn-risk-scorer': [{ input: 'customers.csv' }, D],
  'feedback-miner': [{ input: 'reviews.csv', themes: 'themes.json' }], 'listing-qa': [{ input: 'listings.csv', rules: 'rules.json' }],
};

test('there are ten skills, each with a CLI case', () => assert.deepEqual([...skills].sort(), Object.keys(cases).sort()));

for (const s of skills) test(s, { concurrency: true }, async t => {
  const dir = path.join(root, 'skills', s), script = path.join(dir, 'scripts/run.mjs');
  const md = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const [, name, desc] = md.match(/^---\nname: (\S+)\ndescription: (".*")\n---\n/);
  assert.equal(name, s);
  assert.ok(JSON.parse(desc).length <= 1024, 'description is too long');
  assert.equal(fs.readFileSync(path.join(dir, 'scripts/common.mjs'), 'utf8'), common, 'run tools/sync-common.mjs');
  for (const [, flag] of md.matchAll(/`?--([a-z][a-z-]*)/g))
    assert.ok(['csv', 'date-order'].includes(flag) || new RegExp(`['\\s{,]${flag}'?: \\{ type`).test(fs.readFileSync(script, 'utf8')), `SKILL.md names unknown option --${flag}`);

  const [files, extra = []] = cases[s];
  const args = [...Object.entries(files).flatMap(([k, f]) => ['--' + k, path.join(dir, 'examples', f)]), ...extra];
  const csv = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-')), 'out.csv');
  await Promise.all([
    t.test('runs on its sample', async () => {
      const r = JSON.parse((await run(process.execPath, [script, ...args, '--csv', csv])).stdout);
      assert.ok(r.rows.length && r.summary && Array.isArray(r.problems));
      assert.ok(fs.statSync(csv).size > 50);
    }),
    t.test('explains a missing file and an unknown option', async () => {
      const bad = a => assert.rejects(run(process.execPath, [script, ...a]), e => e.code === 1 && /^Input error:/.test(e.stderr));
      await Promise.all([bad(args.map((a, i) => i === 1 ? 'nope.csv' : a)), bad([...args, '--typo', '1'])]);
    }),
  ]);
});
