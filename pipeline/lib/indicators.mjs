// Price-series helpers. A bar = { date: 'YYYY-MM-DD', o, h, l, c, v }.

/** Simple moving average; null until enough data. */
export function sma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** Wilder's RSI; null until enough data. */
export function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

const weekKey = (date) => {
  // Monday of the week, as a stable key.
  const d = new Date(date + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
};

function aggregate(bars, keyFn) {
  const out = [];
  let cur = null, key = null;
  for (const b of bars) {
    const k = keyFn(b.date);
    if (k !== key) {
      if (cur) out.push(cur);
      key = k;
      cur = { date: b.date, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
    } else {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
      cur.date = b.date; // last trading day of the period
    }
  }
  if (cur) out.push(cur);
  return out;
}

export const toWeekly = (bars) => aggregate(bars, weekKey);
export const toMonthly = (bars) => aggregate(bars, (d) => d.slice(0, 7));

export const closes = (bars) => bars.map((b) => b.c);
export const pct = (a, b) => (b / a - 1);
