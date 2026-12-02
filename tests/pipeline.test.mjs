// Checks every chart-question generator on synthetic markets and re-derives
// each answer from the chart data the learner sees.
// Usage: node tests/pipeline.test.mjs
import assert from 'node:assert/strict';
import { makeRng } from '../pipeline/lib/random.mjs';
import { syntheticSeries } from '../pipeline/lib/source.mjs';
import { generateForSeries, rsRank, DATA_KINDS } from '../pipeline/lib/generators.mjs';
import { sma, rsi, toWeekly, toMonthly } from '../pipeline/lib/indicators.mjs';

let checks = 0;
const ok = (m) => { checks++; console.log('  ✓', m); };

// ---- indicators against hand calculations ----
assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
const flatUp = rsi(Array.from({ length: 30 }, (_, i) => i + 1), 14);
assert.equal(flatUp[29], 100);
const r = rsi([44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28], 14);
assert.ok(Math.abs(r[14] - 70.46) < 0.2, `RSI textbook example, got ${r[14]}`);
const days = [
  { date: '2026-01-05', o: 10, h: 11, l: 9, c: 10.5, v: 100 }, { date: '2026-01-06', o: 10.5, h: 12, l: 10, c: 11, v: 100 },
  { date: '2026-01-12', o: 11, h: 11.5, l: 8, c: 9, v: 50 },
];
const wk = toWeekly(days);
assert.equal(wk.length, 2);
assert.deepEqual([wk[0].o, wk[0].h, wk[0].l, wk[0].c, wk[0].v], [10, 12, 9, 11, 200]);
assert.equal(toMonthly(days).length, 1);
ok('SMA, RSI (textbook example), weekly and monthly candles are correct');

// ---- generate ----
const rng = makeRng(7);
const index = syntheticSeries(rng, { beta: 0 });
const stocks = Array.from({ length: 12 }, () => syntheticSeries(rng, { index, beta: 0.5 }));
const items = [];
for (const s of stocks) items.push(...generateForSeries(rng, s, index, 4));
items.push(...rsRank(rng, stocks.map(toWeekly), toWeekly(index), 20));
const kinds = new Set(items.map((i) => i.kind));
for (const k of DATA_KINDS) assert.ok(kinds.has(k), `no items generated for ${k}`);
ok(`all ${DATA_KINDS.length} kinds produce questions (${items.length} total)`);

// ---- structure ----
for (const it of items) {
  const { options, chart, prompt } = it.item;
  assert.ok(prompt && Array.isArray(options) && options.length >= 2, `${it.kind}: bad item`);
  assert.equal(new Set(options).size, options.length, `${it.kind}: duplicate options`);
  assert.ok(Number.isInteger(it.correct) && it.correct >= 0 && it.correct < options.length, `${it.kind}: bad answer`);
  assert.ok(it.explanation.length > 20, `${it.kind}: no explanation`);
  assert.ok(chart && ['price', 'compare'].includes(chart.kind), `${it.kind}: no chart`);
  const json = JSON.stringify(it.item);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(json), `${it.kind}: a date leaked into the chart`);
  assert.ok(json.length < 12000, `${it.kind}: item too large (${json.length})`);
}
ok('every item: valid options and answer, an explanation, a chart, no dates leaked, compact size');

// ---- re-derive answers from what the learner sees ----
const last = (a) => a[a.length - 1];
const lineVals = (it, label) => it.item.chart.lines.find((l) => l.label.startsWith(label)).values;
const byKind = (k) => items.filter((i) => i.kind === k);

for (const it of byKind('trend_direction')) {
  const c = it.item.chart.candles, ret = last(c).c / c[0].c - 1;
  if (it.correct === 0) assert.ok(ret > 0.14); else if (it.correct === 1) assert.ok(ret < -0.14); else assert.ok(Math.abs(ret) < 0.06);
}
for (const it of byKind('stage')) {
  const c = it.item.chart.candles, ma = lineVals(it, '30-week'), d = last(c).c / last(ma) - 1;
  const s8 = last(ma) / ma[ma.length - 9] - 1;
  if (it.correct === 1) assert.ok(d > 0 && s8 > 0.02);
  if (it.correct === 3) assert.ok(d < 0 && s8 < -0.02);
  if (it.correct === 0 || it.correct === 2) assert.ok(Math.abs(s8) < 0.015);
}
for (const it of byKind('range_52w')) {
  const c = it.item.chart.candles, hi = Math.max(...c.map((b) => b.h)), lo = Math.min(...c.map((b) => b.l));
  const pos = (last(c).c - lo) / (hi - lo);
  assert.ok([pos >= 0.9, pos >= 0.38 && pos <= 0.62, pos <= 0.1][it.correct], `range_52w pos ${pos}`);
}
for (const kind of ['support_level', 'resistance_level']) {
  for (const it of byKind(kind)) {
    const c = it.item.chart.candles, lvl = Number(it.item.options[it.correct].replace(/[$,]/g, ''));
    const touches = c.filter((b) => Math.abs((kind === 'support_level' ? b.l : b.h) / lvl - 1) < 0.035).length;
    assert.ok(touches >= 2, `${kind}: answer touched ${touches} times`);
    if (kind === 'support_level') assert.ok(last(c).c > lvl); else assert.ok(last(c).c < lvl);
  }
}
for (const it of byKind('price_vs_ma200')) {
  const p = last(it.item.chart.closes), m = lineVals(it, '200'), up = last(m) > m[m.length - 21];
  assert.equal(it.correct, (p > last(m) ? 0 : 2) + (up ? 0 : 1));
}
for (const it of byKind('ma_cross')) {
  const a = lineVals(it, '50'), b = lineVals(it, '200');
  let lastCross = 2;
  for (let i = 1; i < a.length; i++) {
    if (a[i - 1] <= b[i - 1] && a[i] > b[i]) lastCross = 0;
    if (a[i - 1] >= b[i - 1] && a[i] < b[i]) lastCross = 1;
  }
  assert.equal(it.correct, lastCross);
}
for (const it of byKind('ten_month')) {
  assert.equal(it.correct, last(it.item.chart.candles).c > last(lineVals(it, '10-month')) ? 0 : 1);
}
for (const it of byKind('rsi_zone')) {
  const v = last(it.item.chart.rsi);
  assert.ok([v > 70, v >= 30 && v <= 70, v < 30][it.correct], `rsi ${v}`);
}
for (const it of byKind('rsi_context')) {
  const ma = lineVals(it, '40-week'), rising = last(ma) > ma[ma.length - 11];
  assert.ok(last(it.item.chart.rsi) <= 38.1);
  assert.equal(it.correct, rising ? 0 : 1);
}
for (const it of byKind('volume_breakout')) {
  const c = it.item.chart.candles, v = it.item.chart.volume;
  assert.ok(last(c).c > Math.max(...c.slice(-21, -1).map((b) => b.h)) * 0.999);
  const ratio = last(v) / (v.slice(-11, -1).reduce((a, b) => a + b, 0) / 10);
  assert.ok(it.correct === 0 ? ratio >= 1.55 : ratio <= 0.95, `volume ratio ${ratio}`);
}
for (const it of byKind('rs_vs_index')) {
  const [s, i] = it.item.chart.series, diff = (last(s.values) - last(i.values)) / 100;
  assert.ok([diff > 0.07, diff < -0.07, Math.abs(diff) < 0.025][it.correct], `rs diff ${diff}`);
}
for (const it of byKind('rs_rank')) {
  const ends = it.item.chart.series.slice(0, 4).map((s) => last(s.values));
  assert.equal(it.correct, ends.indexOf(Math.max(...ends)));
}
ok('every answer re-derived independently from the chart the learner sees');

// ---- variety ----
for (const k of DATA_KINDS) {
  const set = new Set(byKind(k).map((i) => JSON.stringify(i.item.chart)));
  assert.equal(set.size, byKind(k).length, `${k}: duplicate charts`);
}
ok('no duplicate charts within a kind');

console.log(`\nAll ${checks} pipeline checks passed.`);
