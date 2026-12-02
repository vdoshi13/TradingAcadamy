// Chart question generators for Levels 2–6.
// Each looks at real (or synthetic) price history, keeps only CLEAR cases,
// and works out the correct answer itself. Charts are anonymised: no ticker,
// no dates, and prices are rescaled to a random level.
import { sma, rsi, toWeekly, toMonthly, closes } from './indicators.mjs';

const r2 = (x) => Math.round(x * 100) / 100;
const r1 = (x) => Math.round(x * 10) / 10;
const money = (x) => '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctTxt = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const slope = (arr, e, n) => (arr[e] != null && arr[e - n] != null ? arr[e] / arr[e - n] - 1 : null);

/** Scale factor so the first price in the window lands on a random $20–$200. */
const scaleFor = (rng, ref) => (20 + rng.next() * 180) / ref;

const candlesOf = (bars, from, to, k) =>
  bars.slice(from, to + 1).map((b) => ({ o: r2(b.o * k), h: r2(b.h * k), l: r2(b.l * k), c: r2(b.c * k) }));
const lineOf = (vals, from, to, k) => vals.slice(from, to + 1).map((x) => (x == null ? null : r2(x * k)));
const volOf = (bars, from, to, vk) => bars.slice(from, to + 1).map((b) => r2((b.v * vk) / 1e6));

function item(kind, level, objective, prompt, options, correct, explanation, chart, extra = {}) {
  return { kind, level_id: level, objective, item: { prompt, options, chart }, correct, explanation, shuffle: false, ...extra };
}

/** Try random end points; keep clear cases at least `gap` bars apart. */
function sample(rng, lo, hi, want, gap, fn) {
  const out = [], used = [];
  if (hi < lo) return out;
  for (let t = 0; t < want * 25 && out.length < want; t++) {
    const e = rng.int(lo, hi);
    if (used.some((u) => Math.abs(u - e) < gap)) continue;
    const it = fn(e);
    if (it) { out.push(it); used.push(e); }
  }
  return out;
}

// ---------------------------------------------------------------- Level 2
function trendDirection(rng, w, want) {
  const c = closes(w), ma = sma(c, 30), N = 52;
  return sample(rng, 80, w.length - 1, want, 26, (e) => {
    const s = slope(ma, e, 10), ret = c[e] / c[e - N + 1] - 1;
    const win = c.slice(e - 25, e + 1), mean = win.reduce((a, b) => a + b, 0) / win.length;
    const range = (Math.max(...win) - Math.min(...win)) / mean;
    let ans = null;
    if (s > 0.04 && c[e] > ma[e] * 1.02 && ret > 0.15) ans = 0;
    else if (s < -0.04 && c[e] < ma[e] * 0.98 && ret < -0.15) ans = 1;
    else if (Math.abs(s) < 0.01 && Math.abs(ret) < 0.05 && range < 0.22) ans = 2;
    if (ans === null) return null;
    const k = scaleFor(rng, c[e - N + 1]);
    const why = [
      `Price rose ${pctTxt(ret)} over the year, making a series of higher highs and higher lows: an uptrend.`,
      `Price fell ${pctTxt(ret)} over the year, making lower highs and lower lows: a downtrend.`,
      `Price ended the year ${pctTxt(ret)} from where it started and spent the last six months inside a narrow band: a sideways range.`,
    ][ans];
    return item('trend_direction', 2, 'L2-trend',
      'Look at this weekly chart of the past year. What is the primary trend?',
      ['Uptrend', 'Downtrend', 'Sideways (range)'], ans, why,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

function stage(rng, w, want) {
  const c = closes(w), ma = sma(c, 30), N = 52;
  return sample(rng, 90, w.length - 1, want, 26, (e) => {
    const s8 = slope(ma, e, 8), prior = ma[e - 34] != null ? ma[e - 8] / ma[e - 34] - 1 : null;
    if (s8 == null || prior == null) return null;
    const dist = c[e] / ma[e] - 1;
    let ans = null;
    if (s8 > 0.03 && dist > 0.02) ans = 1;
    else if (s8 < -0.03 && dist < -0.02) ans = 3;
    else if (Math.abs(s8) < 0.01 && Math.abs(dist) < 0.06 && prior < -0.15) ans = 0;
    else if (Math.abs(s8) < 0.01 && Math.abs(dist) < 0.06 && prior > 0.15) ans = 2;
    if (ans === null) return null;
    const k = scaleFor(rng, c[e - N + 1]);
    const why = [
      'The 30-week average has flattened after a long decline and price is moving sideways around it: a base (Stage 1).',
      'Price is above a rising 30-week average: an advance (Stage 2), the stage long-term buyers want to own.',
      'The 30-week average has flattened after a long rise and price is chopping around it: a top (Stage 3). Be cautious.',
      'Price is below a falling 30-week average: a decline (Stage 4). Value investors wait rather than catch this knife.',
    ][ans];
    return item('stage', 2, 'L2-stages',
      'The line is the 30-week moving average. Which stage is this stock in now (at the right edge)?',
      ['Stage 1: base', 'Stage 2: advance', 'Stage 3: top', 'Stage 4: decline'], ans, why,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), lines: [{ label: '30-week average', values: lineOf(ma, e - N + 1, e, k) }], yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

// ---------------------------------------------------------------- Level 3
function range52(rng, w, want) {
  const c = closes(w), N = 52;
  return sample(rng, 60, w.length - 1, want, 13, (e) => {
    const win = w.slice(e - N + 1, e + 1);
    const hi = Math.max(...win.map((b) => b.h)), lo = Math.min(...win.map((b) => b.l));
    const pos = (c[e] - lo) / (hi - lo);
    let ans = null;
    if (pos >= 0.92) ans = 0; else if (pos >= 0.4 && pos <= 0.6) ans = 1; else if (pos <= 0.08) ans = 2;
    if (ans === null) return null;
    const k = scaleFor(rng, c[e - N + 1]);
    return item('range_52w', 3, 'L3-range',
      'Where is the latest price within its 52-week range?',
      ['Near its 52-week high', 'Around the middle of the range', 'Near its 52-week low'], ans,
      `The 52-week high is ${money(hi * k)} and the low is ${money(lo * k)}. The latest close, ${money(c[e] * k)}, sits ${Math.round(pos * 100)}% of the way up that range.`,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

/** Support (lows) or resistance (highs) level touched at least twice and still holding. */
function srLevel(rng, w, want, mode) {
  const N = 52, c = closes(w);
  const isSup = mode === 'support';
  return sample(rng, 60, w.length - 1, want, 26, (e) => {
    const from = e - N + 1;
    const val = (b) => (isSup ? b.l : b.h);
    // swing points: extreme of +/-3 weeks, not in the last 4 weeks
    const swings = [];
    for (let i = from + 3; i <= e - 4; i++) {
      const nb = w.slice(i - 3, i + 4).map(val);
      if (val(w[i]) === (isSup ? Math.min(...nb) : Math.max(...nb))) swings.push(i);
    }
    // cluster swing points within 2.5%
    let best = null;
    for (const i of swings) {
      const lvl = val(w[i]);
      const touches = swings.filter((j) => Math.abs(val(w[j]) / lvl - 1) < 0.025);
      if (touches.length < 2 || touches[touches.length - 1] - touches[0] < 4) continue;
      const level = touches.reduce((a, j) => a + val(w[j]), 0) / touches.length;
      const first = touches[0];
      const held = w.slice(first, e + 1).every((b) => (isSup ? b.c > level * 0.97 : b.c < level * 1.03));
      const dist = isSup ? c[e] / level - 1 : 1 - c[e] / level;
      if (held && dist > 0.05 && dist < 0.35 && (!best || touches.length > best.n)) best = { level, n: touches.length };
    }
    if (!best) return null;
    const win = w.slice(from, e + 1);
    const hi = Math.max(...win.map((b) => b.h)), lo = Math.min(...win.map((b) => b.l));
    const noTouch = (x) => !swings.some((j) => Math.abs(val(w[j]) / x - 1) < 0.03);
    const mid = (best.level + c[e]) / 2;
    const cand = isSup ? [best.level, lo * 0.88, mid, hi] : [best.level, hi * 1.12, mid, lo];
    if (!noTouch(mid)) return null;
    const vals = cand.map((x) => r2(x));
    if (new Set(vals).size < 4 || vals.slice(1).some((x) => Math.abs(x / vals[0] - 1) < 0.04)) return null;
    const k = scaleFor(rng, c[from]);
    const scaled = vals.map((x) => r2(x * k));
    const order = [...scaled].sort((a, b) => b - a);
    return item(isSup ? 'support_level' : 'resistance_level', 3, 'L3-levels',
      isSup
        ? 'Which price level has acted as SUPPORT on this chart (price fell to it and bounced at least twice)?'
        : 'Which price level has acted as RESISTANCE on this chart (price rose to it and turned back at least twice)?',
      order.map(money), order.indexOf(scaled[0]),
      isSup
        ? `Price dropped to about ${money(scaled[0])} ${best.n} times and bounced each time, so buyers stepped in there: support. A level price never reached, or only passed through, is not support.`
        : `Price rose to about ${money(scaled[0])} ${best.n} times and was pushed back each time, so sellers appeared there: resistance.`,
      { kind: 'price', style: 'candle', candles: candlesOf(w, from, e, k), yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

// ---------------------------------------------------------------- Level 4
function priceVsMa200(rng, d, want) {
  const c = closes(d), m50 = sma(c, 50), m200 = sma(c, 200), N = 250;
  return sample(rng, 460, d.length - 1, want, 60, (e) => {
    const dist = c[e] / m200[e] - 1, s = slope(m200, e, 20);
    if (Math.abs(dist) < 0.03 || s == null || Math.abs(s) < 0.01) return null;
    const ans = (dist > 0 ? 0 : 2) + (s > 0 ? 0 : 1);
    const k = scaleFor(rng, c[e - N + 1]);
    return item('price_vs_ma200', 4, 'L4-ma',
      'The thick line is the 200-day moving average and the thin line is the 50-day. Where is price now relative to the 200-day average, and which way is that average heading?',
      ['Above a rising 200-day average', 'Above a falling 200-day average', 'Below a rising 200-day average', 'Below a falling 200-day average'], ans,
      `The latest close is ${pctTxt(dist)} from the 200-day average, which ${s > 0 ? 'rose' : 'fell'} ${pctTxt(s)} over the last 20 trading days.`,
      { kind: 'price', style: 'line', closes: lineOf(c, e - N + 1, e, k), lines: [{ label: '50-day', values: lineOf(m50, e - N + 1, e, k) }, { label: '200-day', values: lineOf(m200, e - N + 1, e, k), thick: true }], yAxis: true, xLabel: 'Daily closes · about 1 year' });
  });
}

function maCross(rng, d, want) {
  const c = closes(d), m50 = sma(c, 50), m200 = sma(c, 200), N = 250;
  return sample(rng, 460, d.length - 1, want, 120, (e) => {
    const from = e - N + 1;
    let last = null;
    for (let i = from + 1; i <= e; i++) {
      const a = m50[i - 1] - m200[i - 1], b = m50[i] - m200[i];
      if (a <= 0 && b > 0) last = { i, type: 0 };
      if (a >= 0 && b < 0) last = { i, type: 1 };
    }
    let ans;
    if (last) {
      if (last.i > e - 15) return null; // too fresh to see clearly
      const after = m50.slice(last.i + 10, e + 1).map((x, j) => x / m200[last.i + 10 + j] - 1);
      if (!after.length || after.some((g) => (last.type === 0 ? g < 0.005 : g > -0.005))) return null;
      ans = last.type;
    } else {
      const gaps = m50.slice(from, e + 1).map((x, j) => Math.abs(x / m200[from + j] - 1));
      if (Math.min(...gaps) < 0.03) return null;
      ans = 2;
    }
    const k = scaleFor(rng, c[from]);
    return item('ma_cross', 4, 'L4-cross',
      'Thin line: 50-day average. Thick line: 200-day average. What was the most recent crossover between them on this chart?',
      ['Golden cross: the 50-day crossed above the 200-day', 'Death cross: the 50-day crossed below the 200-day', 'No crossover in this period'], ans,
      ans === 2
        ? 'The two averages never crossed in this period. Crossovers lag price, so long stretches without one are normal.'
        : `The 50-day crossed ${ans === 0 ? 'above' : 'below'} the 200-day about ${e - last.i} trading days before the end of the chart: a ${ans === 0 ? 'golden' : 'death'} cross. Note how much of the move had already happened before it: crossovers lag.`,
      { kind: 'price', style: 'line', closes: lineOf(c, from, e, k), lines: [{ label: '50-day', values: lineOf(m50, from, e, k) }, { label: '200-day', values: lineOf(m200, from, e, k), thick: true }], yAxis: true, xLabel: 'Daily closes · about 1 year' });
  });
}

function tenMonth(rng, m, want) {
  const c = closes(m), ma = sma(c, 10), N = 36;
  return sample(rng, 46, m.length - 1, want, 6, (e) => {
    const dist = c[e] / ma[e] - 1;
    if (Math.abs(dist) < 0.03) return null;
    const ans = dist > 0 ? 0 : 1;
    const k = scaleFor(rng, c[e - N + 1]);
    return item('ten_month', 4, 'L4-monthly',
      'This monthly chart shows the 10-month moving average. Under the 10-month rule, what does the latest monthly close signal?',
      ['Stay invested: the close is above the 10-month average', 'Step aside: the close is below the 10-month average'], ans,
      `The latest monthly close is ${pctTxt(dist)} ${dist > 0 ? 'above' : 'below'} the 10-month average. The rule only looks at month-end closes, which filters out daily noise.`,
      { kind: 'price', style: 'candle', candles: candlesOf(m, e - N + 1, e, k), lines: [{ label: '10-month average', values: lineOf(ma, e - N + 1, e, k) }], yAxis: true, xLabel: 'Monthly candles · 3 years' });
  });
}

// ---------------------------------------------------------------- Level 5
function rsiZone(rng, w, want) {
  const c = closes(w), R = rsi(c, 14), N = 52;
  return sample(rng, 70, w.length - 1, want, 13, (e) => {
    const v = R[e];
    let ans = null;
    if (v > 73) ans = 0; else if (v >= 40 && v <= 60) ans = 1; else if (v < 27) ans = 2;
    if (ans === null) return null;
    const k = scaleFor(rng, c[e - N + 1]);
    return item('rsi_zone', 5, 'L5-rsi',
      'The lower panel shows the 14-week RSI, with lines at 30 and 70. What does the latest reading show?',
      ['Overbought (above 70)', 'Neutral (between 30 and 70)', 'Oversold (below 30)'], ans,
      `The latest weekly RSI is ${r1(v)}. Above 70 is overbought, below 30 is oversold. In a strong trend RSI can stay overbought or oversold for a long time.`,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), rsi: R.slice(e - N + 1, e + 1).map(r1), yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

function rsiContext(rng, w, want) {
  const c = closes(w), R = rsi(c, 14), ma = sma(c, 40), N = 52;
  return sample(rng, 100, w.length - 1, want, 13, (e) => {
    if (R[e] == null || R[e] > 38) return null;
    const s = slope(ma, e, 10);
    let ans = null;
    if (s > 0.03 && c[e] > ma[e] * 0.97) ans = 0;
    else if (s < -0.03 && c[e] < ma[e] * 0.97) ans = 1;
    if (ans === null) return null;
    const k = scaleFor(rng, c[e - N + 1]);
    return item('rsi_context', 5, 'L5-context',
      'Weekly RSI has dropped low. The line on the price chart is the 40-week moving average. How should a long-term investor read this?',
      ['A pullback within a long-term uptrend', 'Weakness within a long-term downtrend', 'An overbought top forming'], ans,
      ans === 0
        ? `RSI is ${r1(R[e])}, but the 40-week average is still rising (${pctTxt(s)} in 10 weeks) and price is close to it. Low RSI in an uptrend often marks a pullback: a possible entry zone if the fundamentals pass.`
        : `RSI is ${r1(R[e])} and price is below a falling 40-week average (${pctTxt(s)} in 10 weeks). Low RSI in a downtrend is not a buy signal: oversold can get more oversold.`,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), lines: [{ label: '40-week average', values: lineOf(ma, e - N + 1, e, k) }], rsi: R.slice(e - N + 1, e + 1).map(r1), yAxis: true, xLabel: 'Weekly candles · 52 weeks' });
  });
}

function volumeBreakout(rng, w, want) {
  const N = 40;
  return sample(rng, 60, w.length - 1, want, 10, (e) => {
    const priorHigh = Math.max(...w.slice(e - 20, e).map((b) => b.h));
    if (w[e].c <= priorHigh) return null;
    const avg = w.slice(e - 10, e).reduce((a, b) => a + b.v, 0) / 10;
    if (!(avg > 0)) return null;
    const ratio = w[e].v / avg;
    let ans = null;
    if (ratio >= 1.6) ans = 0; else if (ratio <= 0.9) ans = 1;
    if (ans === null) return null;
    const k = scaleFor(rng, w[e - N + 1].c);
    const vk = (0.5 + rng.next() * 1.5) * 1e6 / avg; // rescale volume to ~0.5–2M average
    return item('volume_breakout', 5, 'L5-volume',
      'The last weekly candle closed above the highest price of the previous 20 weeks: a breakout. Did volume confirm it?',
      ['Confirmed: volume was well above average', 'Not confirmed: volume was at or below average'], ans,
      `Breakout-week volume was ${r1(ratio)}× the 10-week average. ${ans === 0 ? 'Heavy volume shows real demand behind the move.' : 'Light volume shows little conviction; such breakouts fail more often, so wait for confirmation.'}`,
      { kind: 'price', style: 'candle', candles: candlesOf(w, e - N + 1, e, k), volume: volOf(w, e - N + 1, e, vk), yAxis: true, xLabel: 'Weekly candles · 40 weeks' });
  });
}

// ---------------------------------------------------------------- Level 6
/** Align a stock's weekly closes with the index by date. */
function alignWeekly(ws, wi) {
  const idx = new Map(wi.map((b) => [b.date, b.c]));
  return ws.filter((b) => idx.has(b.date)).map((b) => ({ date: b.date, s: b.c, i: idx.get(b.date) }));
}

function rsVsIndex(rng, w, wIndex, want) {
  if (!wIndex) return [];
  const a = alignWeekly(w, wIndex), N = 26;
  return sample(rng, N, a.length - 1, want, 13, (e) => {
    const rs = a[e].s / a[e - N + 1].s - 1, ri = a[e].i / a[e - N + 1].i - 1, diff = rs - ri;
    let ans = null;
    if (diff > 0.08) ans = 0; else if (diff < -0.08) ans = 1; else if (Math.abs(diff) < 0.02) ans = 2;
    if (ans === null) return null;
    const norm = (key) => a.slice(e - N + 1, e + 1).map((p) => r2((p[key] / a[e - N + 1][key]) * 100));
    return item('rs_vs_index', 6, 'L6-rs',
      'Both lines start at 100 so you can compare them. Over these 26 weeks, how did the stock do relative to the market index?',
      ['Outperformed the market', 'Underperformed the market', 'Performed about the same as the market'], ans,
      `The stock returned ${pctTxt(rs)}; the index returned ${pctTxt(ri)}. The difference, ${pctTxt(diff)}, is the stock's relative strength over the period.`,
      { kind: 'compare', series: [{ label: 'Stock', values: norm('s'), emphasis: true }, { label: 'Market index', values: norm('i'), dashed: true }], xLabel: 'Weekly closes · 26 weeks, both start at 100' });
  });
}

/** Four stocks over the same 26 weeks: which was strongest? */
export function rsRank(rng, weeklyList, wIndex, want) {
  if (weeklyList.length < 4 || !wIndex) return [];
  const out = [];
  const N = 26;
  for (let t = 0; t < want * 30 && out.length < want; t++) {
    const pick = rng.shuffle(weeklyList).slice(0, 4);
    const endDate = rng.pick(wIndex.slice(N + 5)).date;
    const series = pick.map((w) => {
      const e = w.findIndex((b) => b.date === endDate);
      return e >= N ? w.slice(e - N + 1, e + 1).map((b) => b.c) : null;
    });
    const ie = wIndex.findIndex((b) => b.date === endDate);
    if (series.some((s) => !s) || ie < N) continue;
    const rets = series.map((s) => s[s.length - 1] / s[0] - 1);
    const sorted = [...rets].sort((x, y) => y - x);
    if (sorted[0] - sorted[1] < 0.05) continue;
    const ans = rets.indexOf(sorted[0]);
    const letters = ['A', 'B', 'C', 'D'];
    const idx = wIndex.slice(ie - N + 1, ie + 1).map((b) => b.c);
    const ri = idx[idx.length - 1] / idx[0] - 1;
    out.push(item('rs_rank', 6, 'L6-rank',
      'Four stocks and the market index over the same 26 weeks, all starting at 100. Which stock showed the strongest relative strength?',
      letters.map((l) => `Stock ${l}`), ans,
      `Returns: ${rets.map((r, i) => `${letters[i]} ${pctTxt(r)}`).join(', ')}; index ${pctTxt(ri)}. Stock ${letters[ans]} led. Long-term investors often prefer leaders with strong fundamentals over laggards.`,
      { kind: 'compare', series: [...series.map((s, i) => ({ label: `Stock ${letters[i]}`, values: s.map((x) => r2((x / s[0]) * 100)) })), { label: 'Market index', values: idx.map((x) => r2((x / idx[0]) * 100)), dashed: true }], xLabel: 'Weekly closes · 26 weeks, all start at 100' }));
  }
  return out;
}

/** All single-stock generators for one price history. */
export function generateForSeries(rng, daily, dailyIndex, perKind = 4) {
  const w = toWeekly(daily), m = toMonthly(daily);
  const wi = dailyIndex ? toWeekly(dailyIndex) : null;
  return [
    ...trendDirection(rng, w, perKind),
    ...stage(rng, w, perKind),
    ...range52(rng, w, perKind),
    ...srLevel(rng, w, perKind, 'support'),
    ...srLevel(rng, w, perKind, 'resistance'),
    ...priceVsMa200(rng, daily, perKind),
    ...maCross(rng, daily, perKind),
    ...tenMonth(rng, m, perKind),
    ...rsiZone(rng, w, perKind),
    ...rsiContext(rng, w, perKind),
    ...volumeBreakout(rng, w, perKind),
    ...rsVsIndex(rng, w, wi, perKind),
  ];
}

export const DATA_KINDS = [
  'trend_direction', 'stage', 'range_52w', 'support_level', 'resistance_level',
  'price_vs_ma200', 'ma_cross', 'ten_month', 'rsi_zone', 'rsi_context', 'volume_breakout',
  'rs_vs_index', 'rs_rank',
];
