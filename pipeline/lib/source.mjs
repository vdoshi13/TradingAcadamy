// Where daily price history comes from.
//  * Tiingo (free account, API key) — real, split/dividend-adjusted US data.
//  * Synthetic — realistic random markets, used when no API key is set
//    (and in tests), so the app works from day one.

/** Fetch adjusted daily bars for one ticker from Tiingo. */
export async function fetchTiingo(ticker, apiKey, startDate = '2000-01-01') {
  const url = `https://api.tiingo.com/tiingo/daily/${encodeURIComponent(ticker)}/prices?startDate=${startDate}&token=${apiKey}`;
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' } });
  if (!res.ok) throw new Error(`Tiingo ${ticker}: HTTP ${res.status} ${await res.text().catch(() => '')}`.slice(0, 300));
  const rows = await res.json();
  return rows
    .filter((r) => r.adjClose > 0 && r.adjHigh > 0 && r.adjLow > 0)
    .map((r) => ({
      date: r.date.slice(0, 10),
      o: r.adjOpen, h: r.adjHigh, l: r.adjLow, c: r.adjClose,
      v: r.adjVolume || r.volume || 0,
    }));
}

/** Business days from a start date. */
function businessDays(start, n) {
  const out = [];
  const d = new Date(start + 'T00:00:00Z');
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/**
 * A synthetic market: regime-switching random walk (bull / bear / range),
 * realistic intraday ranges and volume that rises on big moves.
 * `index` (optional) mixes in a market factor so stocks move partly together.
 */
export function syntheticSeries(rng, { days = 252 * 12, start = '2010-01-04', index = null, beta = 0.8 } = {}) {
  const regimes = [
    { mu: 0.35, vol: 0.22 },  // bull
    { mu: -0.40, vol: 0.32 }, // bear
    { mu: 0.0, vol: 0.16 },   // range
    { mu: 0.15, vol: 0.18 },  // slow grind up
  ];
  const dates = businessDays(start, days);
  let price = 20 + rng.next() * 180;
  let regime = rng.pick(regimes), left = rng.int(40, 180);
  let anchor = price; // ranges mean-revert to this
  const baseVol = 1e6 * (0.5 + rng.next() * 8);
  const bars = [];
  for (let i = 0; i < days; i++) {
    if (--left <= 0) { regime = rng.pick(regimes); left = rng.int(40, 180); anchor = price; }
    const dt = 1 / 252;
    let r = regime.mu * dt + regime.vol * Math.sqrt(dt) * rng.normal();
    if (regime.mu === 0) r += 0.02 * Math.log(anchor / price); // keep ranges ranging
    if (index && i > 0) r = beta * Math.log(index[i].c / index[i - 1].c) + (1 - beta) * r;
    const o = price * (1 + 0.004 * rng.normal());
    const c = price * Math.exp(r);
    const span = Math.abs(c - o) + price * regime.vol * Math.sqrt(dt) * (0.3 + rng.next());
    const h = Math.max(o, c) + span * rng.next() * 0.6;
    const l = Math.max(0.01, Math.min(o, c) - span * rng.next() * 0.6);
    const v = baseVol * Math.exp(0.35 * rng.normal()) * (1 + 25 * Math.abs(r));
    bars.push({ date: dates[i], o, h, l, c, v });
    price = c;
  }
  return bars;
}
