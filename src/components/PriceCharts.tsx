import type { Candle, Line } from '../lib/api';

const W = 560, PAD_L = 8, PAD_R = 64;
const money = (x: number) => (x >= 1000 ? '$' + Math.round(x).toLocaleString('en-US') : '$' + x.toFixed(x < 10 ? 2 : x < 100 ? 1 : 0));

/** Round tick steps (1, 2, 5 × 10^n) covering [lo, hi]. */
function ticks(lo: number, hi: number, count = 5) {
  const raw = (hi - lo) / count || 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

const pathOf = (vals: (number | null)[], x: (i: number) => number, y: (v: number) => number) => {
  let d = '', pen = false;
  vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
};

export function PriceChart(props: {
  style: 'candle' | 'line';
  candles?: Candle[];
  closes?: number[];
  lines?: Line[];
  volume?: number[];
  rsi?: (number | null)[];
  yAxis?: boolean;
  xLabel?: string;
}) {
  const { style, candles = [], closes = [], lines = [], volume, rsi, xLabel } = props;
  const n = style === 'candle' ? candles.length : closes.length;
  const mainTop = lines.length ? 26 : 10, mainH = 220;
  const volTop = mainTop + mainH + 10, volH = volume ? 60 : 0;
  const rsiTop = volTop + volH + (volume ? 10 : 0), rsiH = rsi ? 70 : 0;
  const H = rsiTop + rsiH + (rsi ? 10 : 0) + 22;

  const prices = [
    ...(style === 'candle' ? candles.flatMap((c) => [c.h, c.l]) : closes),
    ...lines.flatMap((l) => l.values.filter((v): v is number => v != null)),
  ];
  let hi = Math.max(...prices), lo = Math.min(...prices);
  const padP = (hi - lo) * 0.05 || 1;
  hi += padP; lo -= padP;
  const slot = (W - PAD_L - PAD_R) / Math.max(n, 1);
  const x = (i: number) => PAD_L + slot * i + slot / 2;
  const y = (p: number) => mainTop + ((hi - p) / (hi - lo)) * mainH;
  const bodyW = Math.max(1.5, Math.min(12, slot * 0.6));

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Price chart">
      {ticks(lo, hi).map((t) => (
        <g key={t}>
          <line x1={PAD_L} x2={W - PAD_R} y1={y(t)} y2={y(t)} className="grid" />
          <text x={W - PAD_R + 6} y={y(t) + 4} className="axis-label">{money(t)}</text>
        </g>
      ))}
      {style === 'candle'
        ? candles.map((c, i) => {
            const up = c.c >= c.o, top = y(Math.max(c.o, c.c)), bot = y(Math.min(c.o, c.c));
            return (
              <g key={i} className={up ? 'candle up' : 'candle down'}>
                <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} className="wick" />
                <rect x={x(i) - bodyW / 2} y={top} width={bodyW} height={Math.max(1, bot - top)} className="body" />
              </g>
            );
          })
        : <path d={pathOf(closes, x, y)} className="close-line" />}
      {lines.map((l, k) => (
        <path key={l.label} d={pathOf(l.values, x, y)} className={`ma-line ma-${k}${l.thick ? ' thick' : ''}`} />
      ))}
      {lines.length > 0 && (
        <g>
          {style === 'line' && (<><line x1={PAD_L} x2={PAD_L + 18} y1={12} y2={12} className="close-line" /><text x={PAD_L + 22} y={16} className="axis-label">Price</text></>)}
          {lines.map((l, k) => {
            const lx = PAD_L + (style === 'line' ? 80 : 0) + k * 130;
            return (
              <g key={l.label}>
                <line x1={lx} x2={lx + 18} y1={12} y2={12} className={`ma-line ma-${k}${l.thick ? ' thick' : ''}`} />
                <text x={lx + 22} y={16} className="axis-label">{l.label}</text>
              </g>
            );
          })}
        </g>
      )}

      {volume && (() => {
        const vmax = Math.max(...volume) || 1;
        return (
          <g>
            <text x={W - PAD_R + 6} y={volTop + 12} className="axis-label">Volume</text>
            {volume.map((v, i) => {
              const h = (v / vmax) * volH;
              return <rect key={i} x={x(i) - bodyW / 2} y={volTop + volH - h} width={bodyW} height={h}
                className={i === volume.length - 1 ? 'vol-bar today' : 'vol-bar'} />;
            })}
          </g>
        );
      })()}

      {rsi && (() => {
        const ry = (v: number) => rsiTop + ((100 - v) / 100) * rsiH;
        return (
          <g>
            <rect x={PAD_L} y={ry(70)} width={W - PAD_L - PAD_R} height={ry(30) - ry(70)} className="rsi-band" />
            {[30, 70].map((lv) => (
              <g key={lv}>
                <line x1={PAD_L} x2={W - PAD_R} y1={ry(lv)} y2={ry(lv)} className="rsi-level" />
                <text x={W - PAD_R + 6} y={ry(lv) + 4} className="axis-label">{lv}</text>
              </g>
            ))}
            <text x={W - PAD_R + 6} y={rsiTop + 10} className="axis-label">RSI</text>
            <path d={pathOf(rsi, x, ry)} className="rsi-line" />
          </g>
        );
      })()}

      {xLabel && <text x={PAD_L} y={H - 6} className="axis-label">{xLabel}</text>}
      <text x={W - PAD_R} y={H - 6} textAnchor="end" className="axis-label">Latest →</text>
    </svg>
  );
}

export function CompareChart({ series, xLabel }: {
  series: { label: string; values: number[]; emphasis?: boolean; dashed?: boolean }[];
  xLabel?: string;
}) {
  const top = 30, h = 230, H = top + h + 28;
  const all = series.flatMap((s) => s.values);
  let hi = Math.max(...all, 100), lo = Math.min(...all, 100);
  const pad = (hi - lo) * 0.06 || 2;
  hi += pad; lo -= pad;
  const n = Math.max(...series.map((s) => s.values.length));
  const slot = (W - PAD_L - PAD_R) / Math.max(n - 1, 1);
  const x = (i: number) => PAD_L + slot * i;
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * h;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Comparison chart">
      {ticks(lo, hi).map((t) => (
        <g key={t}>
          <line x1={PAD_L} x2={W - PAD_R} y1={y(t)} y2={y(t)} className={t === 100 ? 'baseline' : 'grid'} />
          <text x={W - PAD_R + 6} y={y(t) + 4} className="axis-label">{t}</text>
        </g>
      ))}
      {series.map((s, k) => (
        <path key={s.label} d={pathOf(s.values, x, y)}
          className={`cmp-line cmp-${k}${s.emphasis ? ' thick' : ''}${s.dashed ? ' dashed' : ''}`} />
      ))}
      {series.map((s, k) => {
        const lx = PAD_L + (k % 5) * 100;
        return (
          <g key={s.label}>
            <line x1={lx} x2={lx + 16} y1={12} y2={12} className={`cmp-line cmp-${k}${s.emphasis ? ' thick' : ''}${s.dashed ? ' dashed' : ''}`} />
            <text x={lx + 20} y={16} className="axis-label">{s.label}</text>
          </g>
        );
      })}
      {xLabel && <text x={PAD_L} y={H - 6} className="axis-label">{xLabel}</text>}
    </svg>
  );
}
