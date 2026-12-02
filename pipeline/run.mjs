// Weekly chart-question refresh.
//
//   node pipeline/run.mjs               fetch -> generate -> upload to Supabase
//   node pipeline/run.mjs --dry-run     generate only, print a summary
//   node pipeline/run.mjs --out f.json  also write the generated items to a file
//
// Environment (GitHub secrets in the refresh workflow):
//   SUPABASE_URL         your project URL (the same value as VITE_SUPABASE_URL)
//   SUPABASE_SECRET_KEY  sb_secret_... (only the workflow has it; never the app)
//   TIINGO_API_KEY       optional. Without it, realistic synthetic markets are used.
//   SEED                 optional number, makes a run reproducible
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng } from './lib/random.mjs';
import { fetchTiingo, syntheticSeries } from './lib/source.mjs';
import { generateForSeries, rsRank } from './lib/generators.mjs';
import { toWeekly } from './lib/indicators.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const env = process.env;
const rng = makeRng(Number(env.SEED) || Date.now());
const universe = JSON.parse(readFileSync(join(here, 'universe.json'), 'utf8'));

async function loadHistories() {
  if (env.TIINGO_API_KEY) {
    // Rotate through the universe: a different batch each week.
    const week = Math.floor(Date.now() / (7 * 864e5));
    const n = universe.tickers.length, k = universe.perRun;
    const start = (week * k) % n;
    const batch = Array.from({ length: k }, (_, i) => universe.tickers[(start + i) % n]);
    console.log(`Source: Tiingo (${batch.length} tickers this week, plus ${universe.index})`);
    const index = await fetchTiingo(universe.index, env.TIINGO_API_KEY);
    const stocks = [];
    for (const t of batch) {
      try {
        const bars = await fetchTiingo(t, env.TIINGO_API_KEY);
        if (bars.length > 600) stocks.push({ name: t, bars });
      } catch (e) {
        console.warn(`  skipped ${t}: ${e.message}`);
      }
    }
    return { source: 'tiingo', index, stocks };
  }
  console.log('Source: synthetic markets (add TIINGO_API_KEY to use real US data)');
  const index = syntheticSeries(rng, { beta: 0 });
  const stocks = Array.from({ length: 30 }, (_, i) => ({
    name: `SYN${i + 1}`,
    bars: syntheticSeries(rng, { index, beta: 0.3 + rng.next() * 0.4 }),
  }));
  return { source: 'synthetic', index, stocks };
}

async function upload(items, batch) {
  const { createClient } = await import('@supabase/supabase-js');
  const url = env.SUPABASE_URL, key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set (or use --dry-run).');
  const db = createClient(url.replace(/\/+$/, ''), key, { auth: { persistSession: false } });
  let total = 0;
  for (let i = 0; i < items.length; i += 200) {
    const chunk = items.slice(i, i + 200);
    const { data, error } = await db.rpc('ingest_chart_items', { p_items: chunk, p_batch: batch });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    total += data.inserted;
  }
  const { data: stats, error } = await db.rpc('ingest_chart_items', { p_items: [], p_batch: batch });
  if (error) throw new Error(error.message);
  return { total, pool: stats.pool };
}

const { source, index, stocks } = await loadHistories();
const items = [];
for (const s of stocks) items.push(...generateForSeries(rng, s.bars, index, 4).map((it) => ({ ...it, source })));
items.push(...rsRank(rng, stocks.map((s) => toWeekly(s.bars)), toWeekly(index), 40).map((it) => ({ ...it, source })));

const byKind = {};
for (const it of items) byKind[it.kind] = (byKind[it.kind] || 0) + 1;
console.log(`Generated ${items.length} questions:`);
for (const [k, n] of Object.entries(byKind).sort()) console.log(`  ${k.padEnd(18)} ${n}`);
if (outFile) writeFileSync(outFile, JSON.stringify(items));

if (!dryRun) {
  const batch = `${source}-${new Date().toISOString().slice(0, 10)}`;
  const res = await upload(items, batch);
  console.log(`Uploaded ${res.total} questions (batch ${batch}). Pool now:`);
  for (const [k, n] of Object.entries(res.pool || {}).sort()) console.log(`  ${k.padEnd(18)} ${n}`);
}
