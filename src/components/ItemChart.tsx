import type { Candle, Chart } from '../lib/api';
import { CompareChart, PriceChart } from './PriceCharts';

const money = (x: number) => '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function CandleChart({ candles, showPriceLines }: { candles: Candle[]; showPriceLines?: boolean }) {
  const W = 520, H = 260, padL = 16, padR = showPriceLines ? 96 : 24, padT = 16, padB = candles.some((c) => c.label) ? 32 : 16;
  const hi = Math.max(...candles.map((c) => c.h));
  const lo = Math.min(...candles.map((c) => c.l));
  const span = hi - lo || 1;
  const y = (p: number) => padT + ((hi - p) / span) * (H - padT - padB);
  const slot = (W - padL - padR) / candles.length;
  const bodyW = Math.min(46, slot * 0.55);

  // Price lines (single candle): label every level, nudging labels apart.
  const lines: { p: number; ly: number }[] = [];
  if (showPriceLines) {
    const c = candles[0];
    const ps = [c.h, Math.max(c.o, c.c), Math.min(c.o, c.c), c.l];
    let last = -Infinity;
    for (const p of ps) {
      const ly = Math.max(y(p), last + 16);
      lines.push({ p, ly });
      last = ly;
    }
  }

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Candlestick chart">
      {lines.map(({ p, ly }) => (
        <g key={p}>
          <line x1={padL} x2={W - padR + 6} y1={y(p)} y2={y(p)} className="price-line" />
          <text x={W - padR + 10} y={ly + 4} className="price-label">{money(p)}</text>
        </g>
      ))}
      {candles.map((c, i) => {
        const cx = padL + slot * i + slot / 2;
        const up = c.c >= c.o;
        const top = y(Math.max(c.o, c.c));
        const bot = y(Math.min(c.o, c.c));
        return (
          <g key={i} className={up ? 'candle up' : 'candle down'}>
            <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} className="wick" />
            <rect x={cx - bodyW / 2} y={top} width={bodyW} height={Math.max(2, bot - top)} rx={2} className="body" />
            {c.label && <text x={cx} y={H - 10} textAnchor="middle" className="axis-label">{c.label}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function VolumeChart({ bars, average, unit }: { bars: { v: number; highlight?: boolean }[]; average: number; unit: string }) {
  const W = 520, H = 220, padL = 16, padR = 110, padT = 12, padB = 24;
  const max = Math.max(...bars.map((b) => b.v), average) * 1.1;
  const y = (v: number) => padT + (1 - v / max) * (H - padT - padB);
  const slot = (W - padL - padR) / bars.length;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Volume chart">
      {bars.map((b, i) => (
        <rect key={i} x={padL + slot * i + slot * 0.15} y={y(b.v)} width={slot * 0.7} height={H - padB - y(b.v)}
          rx={2} className={b.highlight ? 'vol-bar today' : 'vol-bar'} />
      ))}
      <line x1={padL} x2={W - padR + 4} y1={y(average)} y2={y(average)} className="avg-line" />
      <text x={W - padR + 10} y={y(average) + 4} className="price-label">9-day average</text>
      <text x={padL + slot * (bars.length - 0.5)} y={H - 6} textAnchor="middle" className="axis-label">Today</text>
      <text x={padL} y={H - 6} className="axis-label">Shares traded ({unit})</text>
    </svg>
  );
}

export default function ItemChart({ chart }: { chart: Chart }) {
  switch (chart.kind) {
    case 'candles': return <CandleChart candles={chart.candles} showPriceLines={chart.showPriceLines} />;
    case 'volume': return <VolumeChart bars={chart.bars} average={chart.average} unit={chart.unit} />;
    case 'price': return <PriceChart {...chart} />;
    case 'compare': return <CompareChart series={chart.series} xLabel={chart.xLabel} />;
  }
}
