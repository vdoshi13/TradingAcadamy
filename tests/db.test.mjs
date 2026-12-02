// Database tests: runs schema.sql + seed.sql in PGlite (Postgres in-process)
// with a small stand-in for Supabase's auth schema and roles.
// Usage: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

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
assert.equal(levels[2].is_available, false);
ok('level 0 open, level 1 locked, levels 2–8 coming soon');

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

// ---- Locks -------------------------------------------------------------------
r = await rpc(ALICE, 'start_attempt', '1, \'exam\'');
assert.equal(r.status, 'locked');
r = await rpc(ALICE, 'start_attempt', '2, \'practice\'');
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

const keyOf = async (id) => (await admin(`select keys from private.attempt_keys where attempt_id = $1`, [id]))[0].keys;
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

console.log(`\nAll ${passed} checks passed.`);
