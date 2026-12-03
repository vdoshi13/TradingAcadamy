// Database tests: runs schema.sql + seed.sql in PGlite (Postgres in-process)
// with a small stand-in for Supabase's auth schema and roles.
// Usage: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { makeRng } from '../pipeline/lib/random.mjs';
import { syntheticSeries } from '../pipeline/lib/source.mjs';
import { generateForSeries, rsRank } from '../pipeline/lib/generators.mjs';
import { toWeekly } from '../pipeline/lib/indicators.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = new PGlite();
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

// ---- Supabase stand-ins -------------------------------------------------
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated;
`);
await db.exec(readFileSync(join(root, 'supabase/schema.sql'), 'utf8'));
await db.exec(readFileSync(join(root, 'supabase/seed.sql'), 'utf8'));
// Run the schema twice to prove it is re-runnable.
await db.exec(readFileSync(join(root, 'supabase/schema.sql'), 'utf8'));
await db.exec(readFileSync(join(root, 'supabase/seed.sql'), 'utf8'));
ok('schema.sql and seed.sql run cleanly (twice)');

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
await db.exec(`insert into auth.users values ('${ALICE}', 'alice@example.com'), ('${BOB}', 'bob@example.com')`);

const admin = async (sql, params) => (await db.query(sql, params)).rows;
async function as(user, sql, params) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);`);
  try { return (await db.query(sql, params)).rows; }
  finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const rpc = async (user, fn, args = '') => (await as(user, `select public.${fn}(${args}) as r`))[0].r;
const fails = async (fn, re) => {
  try { await fn(); } catch (e) { assert.match(e.message, re); return; }
  assert.fail('expected an error');
};

// ---- Sign-up -------------------------------------------------------------
const prof = await admin(`select * from public.profiles where user_id = $1`, [ALICE]);
assert.equal(prof[0].display_name, 'alice');
ok('sign-up creates a profile');

// ---- Level map -------------------------------------------------------------
let levels = await as(ALICE, 'select * from public.my_levels()');
assert.equal(levels.length, 9);
assert.equal(levels[0].unlocked, true);
assert.equal(levels[1].unlocked, false);
assert.equal(levels[2].is_available, true);
assert.equal(levels[8].is_available, false);
ok('level 0 open, level 1 locked, levels 2–7 available, level 8 coming soon');

// ---- Practice --------------------------------------------------------------
let r = await rpc(ALICE, 'start_attempt', '0, \'practice\'');
assert.equal(r.status, 'ok');
assert.equal(r.items.length, 8);
const itemsText = JSON.stringify(r.items);
assert.ok(!/correct|explanation|objective/.test(itemsText), 'answers must not reach the browser');
ok('practice set: 8 items, no answers or explanations in what the browser receives');

let res = await rpc(ALICE, 'submit_attempt', `'${r.attempt_id}', '[0,0,0,0,0,0,0,0]'::jsonb`);
assert.equal(res.mode, 'practice');
assert.equal(res.feedback.length, 8);
assert.ok(res.feedback.every((f) => typeof f.correct === 'number' && f.explanation));
ok('practice submit returns full feedback with explanations');
await fails(() => rpc(ALICE, 'submit_attempt', `'${r.attempt_id}', '[]'::jsonb`), /already submitted/);
ok('an attempt cannot be submitted twice');

const keyOf = async (id) => (await admin(`select keys from private.attempt_keys where attempt_id = $1`, [id]))[0].keys;
// ---- Instant feedback in practice ----------------------------------------------
{
  const pr = await rpc(ALICE, 'start_attempt', '0, \'practice\'');
  const k = await keyOf(pr.attempt_id);
  const right = k[0].correct, wrong = (k[1].correct + 1) % pr.items[1].options.length;
  let f = await rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 0, ${right}`);
  assert.equal(f.is_correct, true);
  assert.equal(f.correct, right);
  assert.ok(f.explanation.length > 10 && f.topic);
  f = await rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 1, ${wrong}`);
  assert.equal(f.is_correct, false);
  assert.equal(f.chosen, wrong);
  assert.equal(f.correct, k[1].correct);
  ok('practice: each answer is checked instantly with right/wrong, the correct answer, explanation and topic');

  f = await rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 1, ${k[1].correct}`);
  assert.equal(f.chosen, wrong);
  assert.equal(f.is_correct, false);
  assert.equal(f.locked, true);
  ok('the first checked answer is locked in; changing it after seeing the answer does not count');

  await fails(() => rpc(BOB, 'check_answer', `'${pr.attempt_id}', 2, 0`), /not found/);
  await fails(() => rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 99, 0`), /does not exist/);
  await fails(() => rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 2, 9`), /does not exist/);
  ok('another learner, or a question or choice that does not exist, is refused');

  // Final score uses the locked answers, even if the browser sends others.
  const allRight = k.map((q) => q.correct);
  const res0 = await rpc(ALICE, 'submit_attempt', `'${pr.attempt_id}', '${JSON.stringify(allRight)}'::jsonb`);
  assert.equal(res0.correct, k.length - 1);
  ok('the final practice score uses the locked answers');
  await fails(() => rpc(ALICE, 'check_answer', `'${pr.attempt_id}', 3, 0`), /already submitted/);
}

// ---- Locks -------------------------------------------------------------------
r = await rpc(ALICE, 'start_attempt', '1, \'exam\'');
assert.equal(r.status, 'locked');
r = await rpc(ALICE, 'start_attempt', '2, \'practice\'');
assert.equal(r.status, 'locked');
r = await rpc(ALICE, 'start_attempt', '8, \'practice\'');
assert.equal(r.status, 'unavailable');
ok('locked and unavailable levels refuse to start');

// ---- Security ------------------------------------------------------------------
await fails(() => as(ALICE, 'select * from private.questions'), /permission denied/);
await fails(() => as(ALICE, 'select * from private.attempt_keys'), /permission denied/);
await fails(() => as(ALICE, 'select private.gen_candle_part(\'L1-candles\')'), /permission denied/);
await fails(() => as(ALICE, 'select * from public.blueprints'), /permission denied/);
ok('question bank, answer keys, generators and blueprints are not readable by learners');
assert.equal((await as(BOB, 'select * from public.attempts')).length, 0);
assert.equal((await as(BOB, 'select * from public.progress')).length, 0);
ok('a learner cannot see another learner\'s attempts or progress');
await fails(() => as(ALICE, `update public.profiles set xp = 99999 where user_id = '${ALICE}'`), /permission denied/);
await fails(() => as(ALICE, `insert into public.progress (user_id, level_id, passed) values ('${ALICE}', 0, true)`), /permission denied/);
await fails(() => as(ALICE, `update public.attempts set passed = true`), /permission denied/);
await as(ALICE, `update public.profiles set display_name = 'Alice T' where user_id = '${ALICE}'`);
assert.equal((await admin(`select display_name from public.profiles where user_id = $1`, [ALICE]))[0].display_name, 'Alice T');
ok('learners cannot write XP, progress or attempts; they can change their display name');
await fails(async () => {
  await db.exec(`set role anon;`);
  try { await db.query(`select public.start_attempt(0, 'exam')`); } finally { await db.exec('reset role'); }
}, /permission denied/);
ok('signed-out visitors cannot call the API');

// ---- Exam: resume, fail, cooldown ---------------------------------------------
const e1 = await rpc(ALICE, 'start_attempt', '0, \'exam\'');
assert.equal(e1.status, 'ok');
assert.equal(e1.items.length, 10);
assert.ok(e1.expires_at);
const e1again = await rpc(ALICE, 'start_attempt', '0, \'exam\'');
assert.equal(e1again.attempt_id, e1.attempt_id);
assert.equal(e1again.resumed, true);
ok('exam: 10 items, time limit set, refreshing resumes the same exam');
await fails(() => rpc(ALICE, 'check_answer', `'${e1.attempt_id}', 0, 0`), /only available in practice/);
ok('exams give no instant feedback: answers stay hidden until the end');

let keys = await keyOf(e1.attempt_id);
const wrong = keys.map((k) => (k.correct + 1) % 4);
res = await rpc(ALICE, 'submit_attempt', `'${e1.attempt_id}', '${JSON.stringify(wrong)}'::jsonb`);
assert.equal(res.passed, false);
assert.equal(res.score, 0);
assert.ok(!('feedback' in res), 'exam results must not include answers');
assert.ok(res.missed_objectives.length === 5);
assert.ok(res.next_allowed_at);
ok('failed exam: no answers revealed, missed objectives listed, cool-down time returned');

r = await rpc(ALICE, 'start_attempt', '0, \'exam\'');
assert.equal(r.status, 'cooldown');
ok('a new exam is refused during the 24-hour cool-down');
r = await rpc(ALICE, 'start_attempt', '0, \'practice\'');
assert.equal(r.status, 'ok');
ok('practice stays open during the cool-down');

// Move time forward: pretend the failed exam was 25 hours ago.
await admin(`update public.attempts set submitted_at = now() - interval '25 hours' where id = $1`, [e1.attempt_id]);
const e2 = await rpc(ALICE, 'start_attempt', '0, \'exam\'');
assert.equal(e2.status, 'ok');
assert.notEqual(e2.attempt_id, e1.attempt_id);
const q1 = (await admin(`select question_ids from public.attempts where id = $1`, [e1.attempt_id]))[0].question_ids;
const q2 = (await admin(`select question_ids from public.attempts where id = $1`, [e2.attempt_id]))[0].question_ids;
const overlap = q1.filter((x) => q2.includes(x)).length;
assert.equal(overlap, 0, 'second exam should avoid the first exam\'s questions while the pool allows');
ok(`after the cool-down a NEW exam form is built (0 of 10 questions repeated)`);

// Pass with 8/10 (exactly the pass mark).
keys = await keyOf(e2.attempt_id);
const eight = keys.map((k, i) => (i < 8 ? k.correct : (k.correct + 1) % 4));
res = await rpc(ALICE, 'submit_attempt', `'${e2.attempt_id}', '${JSON.stringify(eight)}'::jsonb`);
assert.equal(res.passed, true);
assert.equal(res.first_pass, true);
assert.equal(res.xp_gained, 100);
levels = await as(ALICE, 'select * from public.my_levels()');
assert.equal(levels[0].passed, true);
assert.equal(levels[1].unlocked, true);
ok('80% passes, awards 100 XP and unlocks level 1');

// ---- Level 1: generated items -----------------------------------------------
const p1 = await rpc(ALICE, 'start_attempt', '1, \'practice\'');
assert.equal(p1.items.length, 9);
const x1 = await rpc(ALICE, 'start_attempt', '1, \'exam\'');
assert.equal(x1.items.length, 15);
assert.ok(x1.items.some((i) => i.chart?.kind === 'candles'));
assert.ok(x1.items.some((i) => i.chart?.kind === 'volume'));
assert.ok(x1.items.some((i) => i.table));
ok('level 1: practice 9 items, exam 15 items with candle charts, volume charts and tables');

const kinds = ['candle_part', 'weekly_from_daily', 'pct_change', 'log_compare', 'volume_ratio'];
for (const kind of kinds) {
  const prompts = new Set();
  for (let n = 0; n < 150; n++) {
    const g = (await admin(`select private.generate_item($1, 'L1-candles') as g`, [kind]))[0].g;
    const opts = g.item.options;
    assert.ok(Array.isArray(opts) && opts.length >= 3, `${kind}: options missing`);
    assert.equal(new Set(opts).size, opts.length, `${kind}: duplicate options ${JSON.stringify(opts)}`);
    assert.ok(g.key.correct >= 0 && g.key.correct < opts.length, `${kind}: bad answer index`);
    prompts.add(JSON.stringify(g.item));
  }
  assert.ok(prompts.size > 100, `${kind}: not enough variety`);
}
ok('each generator: 150 runs, valid options, valid answer, >100 unique items');

// Check generator answers are actually right.
for (let n = 0; n < 100; n++) {
  const g = (await admin(`select private.gen_weekly_from_daily('L1-timeframes') as g`))[0].g;
  const c = g.item.chart.candles;
  const part = g.item.prompt.match(/what is the (\w+)/i)[1].toLowerCase();
  const want = { open: c[0].o, close: c[4].c, high: Math.max(...c.map((d) => d.h)), low: Math.min(...c.map((d) => d.l)) }[part];
  assert.equal(Number(g.item.options[g.key.correct].replace(/[$,]/g, '')), Number(want));
}
for (let n = 0; n < 100; n++) {
  const g = (await admin(`select private.gen_candle_part('L1-candles') as g`))[0].g;
  const k = g.item.chart.candles[0];
  const part = g.item.prompt.match(/What was the (\w+)/)[1].toLowerCase();
  const want = { open: k.o, close: k.c, high: k.h, low: k.l }[part];
  assert.equal(Number(g.item.options[g.key.correct].replace(/[$,]/g, '')), Number(want));
}
for (let n = 0; n < 100; n++) {
  const g = (await admin(`select private.gen_pct_change('L1-scales') as g`))[0].g;
  const [a, b] = g.item.prompt.match(/\$[\d,]+\.\d{2}/g).map((x) => Number(x.replace(/[$,]/g, '')));
  const want = ((b - a) / a) * 100;
  assert.ok(Math.abs(Number(g.item.options[g.key.correct].replace(/[%+]/g, '')) - want) < 0.06);
}
ok('generated answers verified independently (weekly candle, candle part, % change)');

// ---- Expiry -------------------------------------------------------------------
await admin(`update public.attempts set expires_at = now() - interval '1 minute' where id = $1`, [x1.attempt_id]);
levels = await as(ALICE, 'select * from public.my_levels()');
const a = (await admin(`select * from public.attempts where id = $1`, [x1.attempt_id]))[0];
assert.equal(a.passed, false);
assert.ok(a.result.expired);
assert.ok(levels[1].next_exam_at, 'cool-down applies after an expired exam');
ok('an exam left past its time limit counts as failed and starts the cool-down');

// ---- Summary ---------------------------------------------------------------------
const sum = await rpc(ALICE, 'my_summary');
assert.ok(sum.xp > 100);
assert.equal(sum.weekly_streak, 1);
assert.equal(Number(sum.levels_passed), 1);
ok(`summary: ${sum.xp} XP, weekly streak ${sum.weekly_streak}, ${sum.levels_passed} level passed`);


// ---- Levels 2–7: chart questions from the weekly refresh -------------------
await admin(`insert into public.progress (user_id, level_id, passed, passed_at) select $1, g, true, now() from generate_series(0, 6) g
             on conflict (user_id, level_id) do update set passed = true`, [ALICE]);
r = await rpc(ALICE, 'start_attempt', '2, \'practice\'');
assert.equal(r.status, 'preparing');
ok('before the first refresh, chart levels report "preparing" instead of a broken exam');

// The app (authenticated) must not be able to load questions.
await fails(() => as(ALICE, `select public.ingest_chart_items('[]'::jsonb)`), /permission denied/);
ok('learners cannot call the ingest function');

const rng = makeRng(11);
const idx = syntheticSeries(rng, { beta: 0 });
const stocks = Array.from({ length: 8 }, () => syntheticSeries(rng, { index: idx, beta: 0.5 }));
let gen = [];
for (const s of stocks) gen.push(...generateForSeries(rng, s, idx, 4));
gen.push(...rsRank(rng, stocks.map(toWeekly), toWeekly(idx), 20));
gen = gen.map((g) => ({ ...g, source: 'synthetic' }));
const bad = [{ ...gen[0], correct: 9 }, { ...gen[0], objective: 'nope' }];
async function ingest(items, keep) {
  await db.exec('set role service_role');
  try {
    return (await db.query(`select public.ingest_chart_items($1::jsonb, 'test', $2) r`, [JSON.stringify(items), keep ?? 800])).rows[0].r;
  } finally { await db.exec('reset role'); }
}
let ing = await ingest([...gen, ...bad]);
assert.equal(ing.inserted, gen.length, 'invalid items must be rejected');
ok(`the refresh job (service role) loaded ${ing.inserted} chart questions; 2 invalid ones were rejected`);

const levelSizes = { 2: [8, 12], 3: [8, 12], 4: [8, 12], 5: [8, 12], 6: [8, 12], 7: [9, 10] };
for (const [lv, [ps, es]] of Object.entries(levelSizes)) {
  const p = await rpc(ALICE, 'start_attempt', `${lv}, 'practice'`);
  assert.equal(p.status, 'ok', `level ${lv} practice: ${JSON.stringify(p)}`);
  assert.equal(p.items.length, ps, `level ${lv} practice size`);
  const pr = await rpc(ALICE, 'submit_attempt', `'${p.attempt_id}', '[]'::jsonb`);
  assert.equal(pr.feedback.length, ps);
  const x = await rpc(ALICE, 'start_attempt', `${lv}, 'exam'`);
  assert.equal(x.status, 'ok');
  assert.equal(x.items.length, es, `level ${lv} exam size`);
  assert.ok(!/correct|explanation/.test(JSON.stringify(x.items)), 'answers must not reach the browser');
  if (Number(lv) <= 6) assert.ok(x.items.filter((i) => i.chart).length >= es - 3, `level ${lv}: mostly chart questions`);
  const k = await keyOf(x.attempt_id);
  const res2 = await rpc(ALICE, 'submit_attempt', `'${x.attempt_id}', '${JSON.stringify(k.map((q) => q.correct))}'::jsonb`);
  assert.equal(res2.passed, true);
}
levels = await as(ALICE, 'select * from public.my_levels()');
assert.ok(levels.slice(0, 8).every((l) => l.passed));
assert.equal(levels[8].is_available, false);
ok('levels 2–7: practice and exams build, grade and unlock in order; level 8 stays "coming soon"');

// Seen chart questions go to the back of the queue.
const prev = (await admin(`select question_ids from public.attempts where user_id = $1 and level_id = 2`, [ALICE])).flatMap((x) => x.question_ids).filter((q) => q.startsWith('ci:'));
const p2 = await rpc(ALICE, 'start_attempt', `2, 'practice'`);
const now2 = (await admin(`select question_ids from public.attempts where id = $1`, [p2.attempt_id]))[0].question_ids.filter((q) => q.startsWith('ci:'));
assert.equal(now2.filter((q) => prev.includes(q)).length, 0);
ok('a learner never sees the same chart question twice while unseen ones remain');

// Level 7 maths answers verified independently.
const num = (t) => parseFloat(String(t).replace(/[^0-9.]/g, ''));
for (let n = 0; n < 60; n++) {
  const g = (await admin(`select private.gen_position_size('L7-sizing') g`))[0].g;
  const m = g.item.prompt.match(/portfolio is \$([\d,.]+) and you risk ([\d.]+)%.*buy at \$([\d,.]+).*level is \$([\d,.]+)/);
  const [P, rr, E, S] = m.slice(1).map(num);
  assert.equal(num(g.item.options[g.key.correct]), Math.floor((P * rr / 100) / (E - S) + 1e-9));
  const t = (await admin(`select private.gen_tranche_avg('L7-tranches') g`))[0].g;
  const parts = [...t.item.prompt.matchAll(/(\d+) shares at \$([\d,.]+)/g)].map((x) => [num(x[1]), num(x[2])]);
  const avg = parts.reduce((a, [q, pp]) => a + q * pp, 0) / parts.reduce((a, [q]) => a + q, 0);
  assert.ok(Math.abs(num(t.item.options[t.key.correct]) - avg) < 0.006);
  const sp = (await admin(`select private.gen_stop_pct('L7-risk') g`))[0].g;
  const [E2, S2] = [...sp.item.prompt.matchAll(/\$([\d,.]+)/g)].map((x) => num(x[1]));
  assert.ok(Math.abs(num(sp.item.options[sp.key.correct]) - ((E2 - S2) / E2) * 100) < 0.051);
}
ok('level 7 maths answers verified independently (position size, tranche average, stop %)');

// Pool management: keep newest N per kind; real data replaces synthetic.
ing = await ingest([], 5);
assert.ok(Object.values(ing.pool).every((c) => c <= 5));
const real = Array.from({ length: 120 }, (_, i) => ({ ...gen.find((g) => g.kind === 'stage'), source: 'tiingo' }));
ing = await ingest(real, 800);
const srcs = (await admin(`select distinct source from private.chart_items where kind = 'stage'`)).map((x) => x.source);
assert.deepEqual(srcs, ['tiingo']);
ok('the pool is trimmed to the newest questions, and real data replaces synthetic once enough exists');

console.log(`\nAll ${passed} checks passed.`);
