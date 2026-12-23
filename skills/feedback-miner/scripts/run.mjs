import { cli, loadTable, readJson, iso, round, DAY, InputError } from './common.mjs';

export const spec = {
  review_id: { fallback: '', aliases: ['id', 'รหัสรีวิว'] },
  text: { required: true, aliases: ['review', 'comment', 'feedback', 'รีวิว', 'ความคิดเห็น'] },
  rating: { type: 'number', min: 1, aliases: ['stars', 'score', 'คะแนน'] },
  date: { type: 'date', aliases: ['วันที่'] },
};

/** English keywords match at word starts ("ship" finds "shipping", not "relationship"). Thai has no spaces, so it matches anywhere. */
function matcher(words) {
  const res = words.map(w => {
    const e = w.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(/^[a-z0-9]/.test(e) ? `(?<![a-z0-9])${e}` : e, 'i');
  });
  return t => res.some(r => r.test(t));
}

export function analyze(input, themes, { window = 30, negative = 3 } = {}) {
  if (!themes || typeof themes !== 'object' || Array.isArray(themes) || !Object.keys(themes).length
    || !Object.values(themes).every(w => Array.isArray(w) && w.length && w.every(x => typeof x === 'string' && x.trim())))
    throw new InputError('themes must look like {"theme name": ["keyword", ...]}, with no empty lists or keywords');
  // Only a repeated review_id proves a duplicate: many customers really do write the same short text.
  const seen = new Set(), same = new Set();
  const list = input.filter(r => !r.review_id || (!seen.has(r.review_id) && seen.add(r.review_id)));
  const possible = list.filter(r => { const k = `${r.text.toLowerCase().replace(/\s+/g, ' ')}|${r.rating}|${r.date}`; return same.has(k) || !same.add(k); }).length;
  const last = list.reduce((a, r) => r.date !== null && r.date > a ? r.date : a, -Infinity);
  const avg = l => { const s = l.filter(r => r.rating !== null); return s.length ? round(s.reduce((a, r) => a + r.rating, 0) / s.length, 2) : null; };
  const low = l => l.filter(r => r.rating !== null && r.rating <= negative);
  const tagged = new Set();
  const rows = Object.entries(themes).map(([theme, words]) => {
    const test = matcher(words), hits = list.filter(r => test(r.text));
    hits.forEach(r => tagged.add(r));
    const age = r => r.date === null ? null : (last - r.date) / DAY;
    const recent = hits.filter(r => age(r) !== null && age(r) < window).length, before = hits.filter(r => age(r) >= window && age(r) < 2 * window).length;
    return {
      theme, mentions: hits.length, share_pct: list.length ? round(hits.length / list.length * 100, 1) : 0, low_ratings: low(hits).length, avg_rating: avg(hits),
      recent, previous: before, trend: recent + before < 5 ? 'too_few' : recent > before * 1.25 ? 'up' : recent < before * 0.8 ? 'down' : 'flat',
      example_lines: [...low(hits), ...hits.filter(r => !low(hits).includes(r))].slice(0, 5).map(r => r.line),
    };
  }).sort((a, b) => b.low_ratings - a.low_ratings || b.mentions - a.mentions);
  const rest = list.filter(r => !tagged.has(r));
  return {
    summary: {
      reviews: list.length, duplicates_removed: input.length - list.length, possible_duplicates: possible, avg_rating: avg(list), low_ratings: low(list).length, latest: last > 0 ? iso(last) : null,
      untagged: rest.length, coverage_pct: list.length ? round(tagged.size / list.length * 100, 1) : 0,
    },
    rows, untagged_sample: rest.slice(0, 20).map(r => ({ line: r.line, rating: r.rating, text: r.text })), problems: [],
  };
}

cli(import.meta.url, {
  input: { type: 'file', required: true }, themes: { type: 'file', required: true }, window: { type: 'number', fallback: 30, min: 1 }, negative: { type: 'number', fallback: 3, min: 1 },
}, o => {
  const t = loadTable(o.input, spec), r = analyze(t.rows, readJson(o.themes), o);
  r.problems = t.problems;
  return r;
});
