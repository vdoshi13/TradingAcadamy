-- =====================================================================
-- TA Academy — database schema (Supabase / PostgreSQL)
-- Run this ONCE in Supabase: SQL Editor -> New query -> paste -> Run.
-- Then run seed.sql (course content). Re-running seed.sql is safe.
--
-- Security model
--   * public schema  = what the browser may touch (always through RLS).
--   * private schema = question bank + answer keys. Not exposed by the
--     Supabase Data API and not granted to anon/authenticated.
--   * Exams are built and graded by SECURITY DEFINER functions, so the
--     correct answers never reach the browser.
-- =====================================================================

create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------
-- Course structure (readable by signed-in learners)
-- ---------------------------------------------------------------------
create table if not exists public.levels (
  id             int primary key,
  title          text not null,
  summary        text not null,
  pass_mark      numeric not null default 0.8,   -- 0.8 = 80%
  exam_minutes   int not null default 45,        -- time to finish an exam
  cooldown_hours int not null default 24,        -- wait after a failed exam
  is_available   boolean not null default false  -- false = "coming soon"
);

create table if not exists public.objectives (
  id       text primary key,        -- e.g. 'L0-roles'
  level_id int not null references public.levels(id) on delete cascade,
  title    text not null
);

-- How each practice set / exam is assembled.
-- source = 'bank'          -> draw `count` questions for `objective`
-- source = 'gen:<kind>'    -> generate `count` fresh items of that kind
create table if not exists public.blueprints (
  id        bigserial primary key,
  level_id  int not null references public.levels(id) on delete cascade,
  mode      text not null check (mode in ('practice','exam')),
  source    text not null,
  objective text not null references public.objectives(id) on delete cascade,
  count     int not null check (count > 0)
);

-- ---------------------------------------------------------------------
-- Learner data
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  xp           int not null default 0,
  created_at   timestamptz not null default now()
);

create table if not exists public.progress (
  user_id           uuid not null references auth.users(id) on delete cascade,
  level_id          int  not null references public.levels(id) on delete cascade,
  passed            boolean not null default false,
  passed_at         timestamptz,
  best_exam_score   numeric,
  exam_attempts     int not null default 0,
  practice_sessions int not null default 0,
  primary key (user_id, level_id)
);

create table if not exists public.attempts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  level_id     int  not null references public.levels(id) on delete cascade,
  mode         text not null check (mode in ('practice','exam')),
  items        jsonb not null,               -- what the learner sees (no answers)
  question_ids text[] not null default '{}', -- bank items served (for variety)
  started_at   timestamptz not null default now(),
  expires_at   timestamptz,                  -- exams only
  submitted_at timestamptz,
  correct      int,
  total        int,
  score        numeric,
  passed       boolean,
  result       jsonb
);
create index if not exists attempts_user_level on public.attempts (user_id, level_id, mode, started_at desc);
-- Practice answers checked one at a time (locked once checked).
alter table public.attempts add column if not exists answers jsonb;

-- ---------------------------------------------------------------------
-- Private: question bank and answer keys
-- ---------------------------------------------------------------------
create table if not exists private.questions (
  id          text primary key,             -- stable id from content files
  level_id    int  not null references public.levels(id) on delete cascade,
  pool        text not null check (pool in ('practice','exam')),
  objective   text not null references public.objectives(id) on delete cascade,
  prompt      text not null,
  options     jsonb not null,               -- array of strings
  correct     int  not null,                -- 0-based index into options
  explanation text not null,
  active      boolean not null default true
);

create table if not exists private.attempt_keys (
  attempt_id uuid primary key references public.attempts(id) on delete cascade,
  keys       jsonb not null                 -- [{correct, objective, explanation}]
);

-- Chart questions built from price data by the weekly refresh job
-- (pipeline/run.mjs). Answers are computed from the data, never typed.
create table if not exists private.chart_items (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,
  level_id    int  not null references public.levels(id) on delete cascade,
  objective   text not null references public.objectives(id) on delete cascade,
  item        jsonb not null,               -- {prompt, options, chart}
  correct     int  not null,
  explanation text not null,
  shuffle     boolean not null default false,
  source      text not null default 'synthetic',
  batch       text,
  created_at  timestamptz not null default now()
);
create index if not exists chart_items_kind on private.chart_items (kind, created_at desc);

revoke all on all tables in schema private from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema private from anon, authenticated';
    execute 'revoke all on all tables in schema private from anon, authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.levels     enable row level security;
alter table public.objectives enable row level security;
alter table public.blueprints enable row level security;
alter table public.profiles   enable row level security;
alter table public.progress   enable row level security;
alter table public.attempts   enable row level security;

drop policy if exists levels_read on public.levels;
create policy levels_read on public.levels for select to authenticated using (true);

drop policy if exists objectives_read on public.objectives;
create policy objectives_read on public.objectives for select to authenticated using (true);
-- blueprints: no policy = not readable from the browser.

drop policy if exists profiles_own_read on public.profiles;
create policy profiles_own_read on public.profiles for select to authenticated
  using (user_id = auth.uid());
drop policy if exists profiles_own_name on public.profiles;
create policy profiles_own_name on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists progress_own_read on public.progress;
create policy progress_own_read on public.progress for select to authenticated
  using (user_id = auth.uid());

drop policy if exists attempts_own_read on public.attempts;
create policy attempts_own_read on public.attempts for select to authenticated
  using (user_id = auth.uid());

-- Learners may only change their display name; XP and progress are
-- written exclusively by the functions below.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke insert, update, delete on public.levels, public.objectives, public.blueprints, public.progress, public.attempts from anon, authenticated';
    execute 'revoke insert, delete, update on public.profiles from anon, authenticated';
    execute 'grant update (display_name) on public.profiles to authenticated';
    execute 'grant select on public.levels, public.objectives, public.profiles, public.progress, public.attempts to authenticated';
    execute 'revoke all on public.blueprints from anon, authenticated';
    execute 'revoke all on public.levels, public.objectives, public.profiles, public.progress, public.attempts from anon';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- New user -> profile row
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, split_part(coalesce(new.email, ''), '@', 1))
  on conflict (user_id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- =====================================================================
-- Helpers (private)
-- =====================================================================

-- Shuffle an options array; returns the new options and the new index
-- of the correct answer.
create or replace function private.shuffle_options(p_opts jsonb, p_correct int,
  out options jsonb, out correct int)
language plpgsql as $$
begin
  with t as (
    select e.elem, (e.ord - 1)::int as idx, random() as r
    from jsonb_array_elements(p_opts) with ordinality as e(elem, ord)
  ), s as (
    select elem, idx, (row_number() over (order by r) - 1)::int as pos from t
  )
  select jsonb_agg(elem order by pos), max(pos) filter (where idx = p_correct)
    into options, correct
  from s;
end $$;

create or replace function private.money(x numeric) returns text
language sql immutable as $$ select '$' || to_char(x, 'FM999,990.00') $$;

create or replace function private.pct(x numeric) returns text
language sql immutable as $$
  select case when x > 0 then '+' else '' end || to_char(x, 'FM9990.0') || '%'
$$;

-- Keep the first n distinct values (in order) of an array.
create or replace function private.first_distinct(p numeric[], n int) returns numeric[]
language plpgsql immutable as $$
declare v numeric; out_arr numeric[] := '{}';
begin
  foreach v in array p loop
    if not (v = any(out_arr)) then out_arr := out_arr || v; end if;
    exit when array_length(out_arr, 1) = n;
  end loop;
  return out_arr;
end $$;

-- Build an MCQ from numeric candidates (first = correct), sorted high->low.
create or replace function private.numeric_mcq(p_candidates numeric[], p_fmt text,
  out options jsonb, out correct int)
language plpgsql as $$
declare vals numeric[]; v_correct numeric := p_candidates[1];
begin
  vals := private.first_distinct(p_candidates, 4);
  if array_length(vals, 1) < 4 then options := null; correct := null; return; end if;
  select jsonb_agg(case p_fmt when 'money' then private.money(v)
                              when 'shares' then to_char(v, 'FM999,999,990') || ' shares'
                              when 'pctp' then to_char(v, 'FM9990.0') || '%'
                              else private.pct(v) end order by v desc)
    into options from unnest(vals) as v;
  select (count(*))::int into correct from unnest(vals) as v where v > v_correct;
end $$;

-- =====================================================================
-- Item generators. Each returns {item: {...}, key: {correct, objective, explanation}}
-- New random numbers every call, so no two exams are the same.
-- =====================================================================

-- One candle; ask for its open / high / low / close.
create or replace function private.gen_candle_part(p_objective text) returns jsonb
language plpgsql as $$
declare
  o numeric; c numeric; h numeric; l numeric; dir int; part text; target numeric;
  mcq record; up boolean;
begin
  o   := round((20 + random() * 180)::numeric, 2);
  dir := case when random() < 0.5 then 1 else -1 end;
  c   := round(o * (1 + dir * (0.01 + random() * 0.05))::numeric, 2);
  h   := round(greatest(o, c) * (1.005 + random() * 0.03)::numeric, 2);
  l   := round(least(o, c)   * (0.995 - random() * 0.03)::numeric, 2);
  up  := c > o;
  part := (array['open','high','low','close'])[1 + floor(random() * 4)::int];
  target := case part when 'open' then o when 'high' then h when 'low' then l else c end;
  select * into mcq from private.numeric_mcq(array[target, o, h, l, c], 'money');
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('Read this candle. What was the %s price for the period?', upper(part)),
      'options', mcq.options,
      'chart', jsonb_build_object('kind','candles','showPriceLines',true,
                 'candles', jsonb_build_array(jsonb_build_object('o',o,'h',h,'l',l,'c',c)))),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format(
        'This is a %s candle (%s). The body runs from the open (%s) to the close (%s); the top of the upper wick is the high (%s) and the bottom of the lower wick is the low (%s).',
        case when up then 'green' else 'red' end,
        case when up then 'price closed above where it opened' else 'price closed below where it opened' end,
        private.money(o), private.money(c), private.money(h), private.money(l))));
end $$;

-- Five daily candles; ask for the weekly open / high / low / close.
create or replace function private.gen_weekly_from_daily(p_objective text) returns jsonb
language plpgsql as $$
declare
  days text[] := array['Mon','Tue','Wed','Thu','Fri'];
  o numeric[] := '{}'; c numeric[] := '{}'; h numeric[] := '{}'; l numeric[] := '{}';
  p numeric; i int; part text; cand numeric[]; mcq record; candles jsonb := '[]'; rows jsonb := '[]';
  tries int := 0;
begin
  loop
    tries := tries + 1;
    o := '{}'; c := '{}'; h := '{}'; l := '{}';
    p := round((20 + random() * 180)::numeric, 2);
    for i in 1..5 loop
      o := o || p;
      c := c || round(p * (1 + (random() - 0.5) * 0.06)::numeric, 2);
      h := h || round(greatest(o[i], c[i]) * (1.002 + random() * 0.02)::numeric, 2);
      l := l || round(least(o[i], c[i])   * (0.998 - random() * 0.02)::numeric, 2);
      p := c[i];
    end loop;
    part := (array['open','high','low','close'])[1 + floor(random() * 4)::int];
    cand := case part
      when 'open'  then array[o[1], o[5], c[1], c[5], o[3]]
      when 'close' then array[c[5], c[1], o[5], c[3], o[1]]
      when 'high'  then array[(select max(x) from unnest(h) x), (select max(x) from unnest(c) x), h[5], h[1], h[3]]
      else              array[(select min(x) from unnest(l) x), (select min(x) from unnest(c) x), l[5], l[1], l[3]]
    end;
    select * into mcq from private.numeric_mcq(cand, 'money');
    exit when mcq.options is not null or tries > 20;
  end loop;
  for i in 1..5 loop
    candles := candles || jsonb_build_object('o',o[i],'h',h[i],'l',l[i],'c',c[i],'label',days[i]);
    rows := rows || jsonb_build_array(jsonb_build_array(days[i], private.money(o[i]), private.money(h[i]), private.money(l[i]), private.money(c[i])));
  end loop;
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('These five daily candles make up one week. If you switch to a WEEKLY chart, what is the %s of the weekly candle?', upper(part)),
      'options', mcq.options,
      'chart', jsonb_build_object('kind','candles','candles',candles),
      'table', jsonb_build_object('columns', jsonb_build_array('Day','Open','High','Low','Close'), 'rows', rows)),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', 'A weekly candle opens at Monday''s open, closes at Friday''s close, and its high and low are the highest high and lowest low of the five days.'));
end $$;

-- Percentage change from A to B.
create or replace function private.gen_pct_change(p_objective text) returns jsonb
language plpgsql as $$
declare
  pcts   numeric[] := array[-60,-50,-40,-30,-25,-20,-15,-10,10,15,20,25,30,40,50,60,75,100,150,200];
  a numeric; pc numeric; b numeric; mcq record;
begin
  a  := 10 + floor(random() * 291);   -- whole-dollar start price, $10–$300
  pc := pcts[1 + floor(random() * array_length(pcts,1))::int];
  b  := round(a * (1 + pc / 100), 2);
  select * into mcq from private.numeric_mcq(array[
      pc, round((b - a) / b * 100, 1), round(b / a * 100, 1), round(pc * 2, 1), -pc, round(pc / 2, 1)], 'pct');
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('A stock moves from %s to %s. What is the percentage change?', private.money(a), private.money(b)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('%% change = (new − old) ÷ old × 100 = (%s − %s) ÷ %s × 100 = %s. Always divide by the starting price.',
        private.money(b), private.money(a), private.money(a), private.pct(pc))));
end $$;

-- Which move looks bigger on a log-scale chart?
create or replace function private.gen_log_compare(p_objective text) returns jsonb
language plpgsql as $$
declare
  pcts numeric[] := array[10,20,25,50,100];
  a1 numeric; a2 numeric; p1 numeric; p2 numeric; b1 numeric; b2 numeric; ans int;
begin
  a1 := (array[10,12,15,20,25,30])[1 + floor(random() * 6)::int];
  a2 := (array[100,120,150,200,250,300])[1 + floor(random() * 6)::int];
  p1 := pcts[1 + floor(random() * 5)::int];
  p2 := case when random() < 0.25 then p1 else pcts[1 + floor(random() * 5)::int] end;
  b1 := round(a1 * (1 + p1 / 100), 2);
  b2 := round(a2 * (1 + p2 / 100), 2);
  ans := case when p1 > p2 then 0 when p2 > p1 then 1 else 2 end;
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('Stock A rises from %s to %s. Stock B rises from %s to %s. On a LOG-scale chart, which rise looks taller?',
        private.money(a1), private.money(b1), private.money(a2), private.money(b2)),
      'options', jsonb_build_array('Stock A', 'Stock B', 'Both look the same height')),
    'key', jsonb_build_object('correct', ans, 'objective', p_objective,
      'explanation', format('A log scale draws equal percentage moves at equal height. Stock A gained %s (%s); Stock B gained %s (%s). The dollar gain does not matter on a log chart.',
        private.pct(p1), private.money(b1 - a1), private.pct(p2), private.money(b2 - a2))));
end $$;

-- Today's volume vs the recent average.
create or replace function private.gen_volume_ratio(p_objective text) returns jsonb
language plpgsql as $$
declare
  ks numeric[] := array[0.5, 1, 2, 3]; k_idx int; base numeric; vols numeric[] := '{}';
  i int; s numeric := 0; avg_v numeric; today numeric; bars jsonb := '[]';
begin
  base  := round((1 + random() * 8)::numeric, 1);     -- millions of shares
  k_idx := 1 + floor(random() * 4)::int;
  for i in 1..9 loop
    vols := vols || round(base * (0.7 + random() * 0.6)::numeric, 2);
    s := s + vols[i];
  end loop;
  avg_v := round(s / 9, 2);
  today := round(avg_v * ks[k_idx], 2);
  for i in 1..9 loop bars := bars || jsonb_build_object('v', vols[i]); end loop;
  bars := bars || jsonb_build_object('v', today, 'highlight', true);
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', 'The dashed line is the average volume of the previous 9 days. Roughly how does TODAY''s volume (the last, highlighted bar) compare?',
      'options', jsonb_build_array('About half of average (quiet day)', 'About average', 'About 2× average', 'About 3× average'),
      'chart', jsonb_build_object('kind','volume','bars',bars,'average',avg_v,'unit','M')),
    'key', jsonb_build_object('correct', k_idx - 1, 'objective', p_objective,
      'explanation', format('Average volume was about %sM shares; today traded about %sM, roughly %s× the average. Heavy volume on a big move shows strong conviction; light volume shows little interest.',
        to_char(avg_v,'FM990.0'), to_char(today,'FM990.0'), ks[k_idx])));
end $$;

-- ---------------------------------------------------------------------
-- Level 7: risk and position-sizing maths (exact answers)
-- ---------------------------------------------------------------------
create or replace function private.rand_pick(p numeric[]) returns numeric
language sql volatile as $$ select p[1 + floor(random() * array_length(p, 1))::int] $$;

create or replace function private.gen_position_size(p_objective text) returns jsonb
language plpgsql as $$
declare P numeric; r numeric; E numeric; S numeric; d numeric; risk numeric; n numeric; mcq record; tries int := 0;
begin
  loop
    tries := tries + 1;
    P := private.rand_pick(array[20000,25000,40000,50000,75000,100000,150000,250000]);
    r := private.rand_pick(array[0.5,1,1.5,2]);
    E := round((20 + random() * 280)::numeric, 2);
    d := private.rand_pick(array[0.05,0.06,0.08,0.10,0.12,0.15,0.20]);
    S := round(E * (1 - d), 2);
    risk := P * r / 100;
    n := floor(risk / (E - S));
    select * into mcq from private.numeric_mcq(array[n, floor(P / E), floor(risk / E), floor(2 * risk / (E - S)), floor(n / 2)], 'shares');
    exit when (mcq.options is not null and n >= 5) or tries > 30;
  end loop;
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('Your portfolio is %s and you risk %s%% of it on any one idea. You buy at %s and your invalidation (stop) level is %s. How many shares should you buy?',
        private.money(P), r, private.money(E), private.money(S)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('Money at risk = %s × %s%% = %s. Risk per share = %s − %s = %s. Shares = %s ÷ %s = %s (round down).',
        private.money(P), r, private.money(risk), private.money(E), private.money(S), private.money(E - S),
        private.money(risk), private.money(E - S), to_char(n, 'FM999,999,990'))));
end $$;

create or replace function private.gen_risk_dollars(p_objective text) returns jsonb
language plpgsql as $$
declare n numeric; E numeric; S numeric; c numeric; mcq record;
begin
  n := 10 * (5 + floor(random() * 196));
  E := round((20 + random() * 280)::numeric, 2);
  S := round(E * (1 - private.rand_pick(array[0.05,0.07,0.08,0.10,0.12,0.15])), 2);
  c := n * (E - S);
  select * into mcq from private.numeric_mcq(array[c, n * E, n * S, round(c / 2, 2), c * 2], 'money');
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('You own %s shares bought at %s. Your stop is %s. How much money do you lose if the stop is hit (ignoring gaps and fees)?',
        to_char(n, 'FM999,990'), private.money(E), private.money(S)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('Loss = shares × (entry − stop) = %s × (%s − %s) = %s. Know this number before you buy.',
        to_char(n, 'FM999,990'), private.money(E), private.money(S), private.money(c))));
end $$;

create or replace function private.gen_stop_pct(p_objective text) returns jsonb
language plpgsql as $$
declare E numeric; S numeric; c numeric; mcq record;
begin
  E := round((20 + random() * 280)::numeric, 2);
  S := round(E * (1 - (0.04 + random() * 0.2))::numeric, 2);
  c := round((E - S) / E * 100, 1);
  select * into mcq from private.numeric_mcq(array[c, round((E - S) / S * 100, 1), round(S / E * 100, 1), round(c / 2, 1), round(c * 2, 1)], 'pctp');
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('You buy at %s and set your stop at %s. How far below your entry is the stop, as a percentage of the entry price?',
        private.money(E), private.money(S)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('(Entry − stop) ÷ entry × 100 = (%s − %s) ÷ %s × 100 = %s%%. Always divide by the entry price.',
        private.money(E), private.money(S), private.money(E), to_char(c, 'FM9990.0'))));
end $$;

create or replace function private.gen_tranche_avg(p_objective text) returns jsonb
language plpgsql as $$
declare n1 numeric; n2 numeric; n3 numeric; p1 numeric; p2 numeric; p3 numeric; c numeric; mcq record; tries int := 0;
begin
  loop
    tries := tries + 1;
    n1 := 10 * (5 + floor(random() * 26)); n2 := 10 * (5 + floor(random() * 26)); n3 := 10 * (5 + floor(random() * 26));
    p1 := round((20 + random() * 180)::numeric, 2);
    p2 := round(p1 * (0.85 + random() * 0.13)::numeric, 2);
    p3 := round(p2 * (0.85 + random() * 0.2)::numeric, 2);
    c := round((n1 * p1 + n2 * p2 + n3 * p3) / (n1 + n2 + n3), 2);
    select * into mcq from private.numeric_mcq(array[c, round((p1 + p2 + p3) / 3, 2), p3, p1, round((p1 + p3) / 2, 2)], 'money');
    exit when (mcq.options is not null and abs(c - round((p1 + p2 + p3) / 3, 2)) >= 0.05) or tries > 30;
  end loop;
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('You buy in three tranches: %s shares at %s, %s shares at %s, and %s shares at %s. What is your average cost per share?',
        to_char(n1,'FM990'), private.money(p1), to_char(n2,'FM990'), private.money(p2), to_char(n3,'FM990'), private.money(p3)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('Average cost = total spent ÷ total shares = %s ÷ %s = %s. It is weighted by shares, so it is not the simple average of the three prices.',
        private.money(n1 * p1 + n2 * p2 + n3 * p3), to_char(n1 + n2 + n3, 'FM999,990'), private.money(c))));
end $$;

create or replace function private.gen_position_weight(p_objective text) returns jsonb
language plpgsql as $$
declare P numeric; n numeric; x numeric; c numeric; mcq record; tries int := 0;
begin
  loop
    tries := tries + 1;
    P := private.rand_pick(array[25000,40000,50000,80000,100000,200000]);
    x := round((20 + random() * 280)::numeric, 2);
    n := 10 * (1 + floor(random() * (P * 0.2 / x / 10)));
    c := round(n * x / P * 100, 1);
    select * into mcq from private.numeric_mcq(array[c, round(c * 2, 1), round(c / 2, 1), round(c * 10, 1), round(x / P * 100, 1)], 'pctp');
    exit when (mcq.options is not null and c >= 1) or tries > 30;
  end loop;
  return jsonb_build_object(
    'item', jsonb_build_object(
      'prompt', format('Your portfolio is worth %s. You hold %s shares of one stock priced at %s. What percentage of your portfolio is that position?',
        private.money(P), to_char(n, 'FM999,990'), private.money(x)),
      'options', mcq.options),
    'key', jsonb_build_object('correct', mcq.correct, 'objective', p_objective,
      'explanation', format('Position value = %s × %s = %s. Weight = %s ÷ %s × 100 = %s%%. Compare it with your maximum per stock.',
        to_char(n, 'FM999,990'), private.money(x), private.money(n * x), private.money(n * x), private.money(P), to_char(c, 'FM9990.0'))));
end $$;

create or replace function private.generate_item(p_kind text, p_objective text) returns jsonb
language plpgsql as $$
begin
  return case p_kind
    when 'candle_part'       then private.gen_candle_part(p_objective)
    when 'weekly_from_daily' then private.gen_weekly_from_daily(p_objective)
    when 'pct_change'        then private.gen_pct_change(p_objective)
    when 'log_compare'       then private.gen_log_compare(p_objective)
    when 'volume_ratio'      then private.gen_volume_ratio(p_objective)
    when 'position_size'     then private.gen_position_size(p_objective)
    when 'risk_dollars'      then private.gen_risk_dollars(p_objective)
    when 'stop_pct'          then private.gen_stop_pct(p_objective)
    when 'tranche_avg'       then private.gen_tranche_avg(p_objective)
    when 'position_weight'   then private.gen_position_weight(p_objective)
    else null end;
end $$;

-- =====================================================================
-- Public API (called from the web app with supabase.rpc)
-- =====================================================================

-- Is this level open to the current learner?
create or replace function private.level_unlocked(p_user uuid, p_level int) returns boolean
language sql stable as $$
  select exists (select 1 from public.levels where id = p_level and is_available)
     and (p_level = (select min(id) from public.levels)
          or exists (select 1 from public.progress
                     where user_id = p_user and level_id = p_level - 1 and passed));
$$;

-- Close any exam whose time ran out (counts as a failed attempt).
create or replace function private.expire_exams(p_user uuid) returns void
language plpgsql as $$
declare a record;
begin
  for a in select * from public.attempts
           where user_id = p_user and mode = 'exam' and submitted_at is null and expires_at < now()
  loop
    update public.attempts
       set submitted_at = a.expires_at, correct = 0, total = jsonb_array_length(a.items),
           score = 0, passed = false,
           result = jsonb_build_object('expired', true)
     where id = a.id;
    insert into public.progress (user_id, level_id, exam_attempts) values (p_user, a.level_id, 1)
      on conflict (user_id, level_id) do update set exam_attempts = public.progress.exam_attempts + 1;
  end loop;
end $$;

-- Level map for the signed-in learner.
drop function if exists public.my_levels();
create function public.my_levels()
returns table (id int, title text, summary text, is_available boolean, unlocked boolean,
               passed boolean, best_exam_score numeric, exam_attempts int, practice_sessions int,
               pass_mark numeric, exam_minutes int, cooldown_hours int,
               next_exam_at timestamptz, open_exam uuid)
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Not signed in'; end if;
  perform private.expire_exams(uid);
  return query
  select l.id, l.title, l.summary, l.is_available,
         private.level_unlocked(uid, l.id),
         coalesce(p.passed, false), p.best_exam_score,
         coalesce(p.exam_attempts, 0), coalesce(p.practice_sessions, 0), l.pass_mark,
         l.exam_minutes, l.cooldown_hours,
         (select a.submitted_at + make_interval(hours => l.cooldown_hours)
            from public.attempts a
           where a.user_id = uid and a.level_id = l.id and a.mode = 'exam'
             and a.submitted_at is not null and a.passed = false
             and a.submitted_at + make_interval(hours => l.cooldown_hours) > now()
           order by a.submitted_at desc limit 1),
         (select a.id from public.attempts a
           where a.user_id = uid and a.level_id = l.id and a.mode = 'exam'
             and a.submitted_at is null limit 1)
    from public.levels l
    left join public.progress p on p.user_id = uid and p.level_id = l.id
   order by l.id;
end $$;

-- XP, weekly streak, levels passed.
create or replace function public.my_summary() returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w timestamptz; streak int := 0;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  w := date_trunc('week', now());
  if not exists (select 1 from attempts where user_id = uid and submitted_at >= w) then
    w := w - interval '1 week';
  end if;
  while exists (select 1 from attempts where user_id = uid
                  and submitted_at >= w and submitted_at < w + interval '1 week') loop
    streak := streak + 1;
    w := w - interval '1 week';
  end loop;
  return jsonb_build_object(
    'xp', coalesce((select xp from profiles where user_id = uid), 0),
    'display_name', (select display_name from profiles where user_id = uid),
    'weekly_streak', streak,
    'levels_passed', (select count(*) from progress where user_id = uid and passed));
end $$;

-- Start a practice set or an exam.
-- Returns {status:'ok', attempt_id, mode, items, expires_at}
--      or {status:'locked'} / {status:'unavailable'} / {status:'cooldown', next_allowed_at}
create or replace function public.start_attempt(p_level int, p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  lvl public.levels;
  bp record; q record; g jsonb; sh record;
  items jsonb := '[]'; keys jsonb := '[]'; qids text[] := '{}'; recent text[];
  open_a public.attempts; last_fail timestamptz; new_id uuid; v_exp timestamptz;
  ci record; seen text[]; got int;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_mode not in ('practice','exam') then raise exception 'Unknown mode %', p_mode; end if;
  select * into lvl from levels where id = p_level;
  if not found or not lvl.is_available then return jsonb_build_object('status','unavailable'); end if;
  if not private.level_unlocked(uid, p_level) then return jsonb_build_object('status','locked'); end if;

  if p_mode = 'exam' then
    perform private.expire_exams(uid);
    -- Resume an exam already in progress (refreshing never gives a new form).
    select * into open_a from attempts
     where user_id = uid and level_id = p_level and mode = 'exam' and submitted_at is null
     order by started_at desc limit 1;
    if found then
      return jsonb_build_object('status','ok','attempt_id',open_a.id,'mode','exam',
                                'items',open_a.items,'expires_at',open_a.expires_at,'resumed',true);
    end if;
    -- Cool-down after a failed exam.
    select max(submitted_at) into last_fail from attempts
     where user_id = uid and level_id = p_level and mode = 'exam' and passed = false;
    if last_fail is not null and last_fail + make_interval(hours => lvl.cooldown_hours) > now() then
      return jsonb_build_object('status','cooldown',
        'next_allowed_at', last_fail + make_interval(hours => lvl.cooldown_hours));
    end if;
    -- Bank questions seen in the last 2 exams go to the back of the queue.
    select coalesce(array_agg(x), '{}') into recent from (
      select unnest(question_ids) x from (
        select question_ids from attempts
         where user_id = uid and level_id = p_level and mode = 'exam'
         order by started_at desc limit 2) r) s;
  else
    recent := '{}';
  end if;

  -- Chart questions this learner has already seen in this level go last.
  select coalesce(array_agg(x), '{}') into seen from (
    select unnest(question_ids) x from attempts where user_id = uid and level_id = p_level) s;

  for bp in select * from blueprints where level_id = p_level and mode = p_mode order by id loop
    if bp.source = 'bank' then
      for q in select * from private.questions
                where level_id = p_level and pool = p_mode and objective = bp.objective and active
                order by (id = any(recent)), random()
                limit bp.count loop
        select * into sh from private.shuffle_options(q.options, q.correct);
        items := items || jsonb_build_array(jsonb_build_object('prompt', q.prompt, 'options', sh.options));
        keys  := keys  || jsonb_build_array(jsonb_build_object('correct', sh.correct,
                   'objective', q.objective, 'explanation', q.explanation));
        qids  := qids || q.id;
      end loop;
    elsif bp.source like 'data:%' then
      got := 0;
      for ci in select * from private.chart_items
                 where kind = substr(bp.source, 6)
                 order by (('ci:' || id::text) = any(seen)), random()
                 limit bp.count loop
        if ci.shuffle then
          select * into sh from private.shuffle_options(ci.item->'options', ci.correct);
          items := items || jsonb_build_array(jsonb_set(ci.item, '{options}', sh.options));
          keys  := keys  || jsonb_build_array(jsonb_build_object('correct', sh.correct, 'objective', ci.objective, 'explanation', ci.explanation));
        else
          items := items || jsonb_build_array(ci.item);
          keys  := keys  || jsonb_build_array(jsonb_build_object('correct', ci.correct, 'objective', ci.objective, 'explanation', ci.explanation));
        end if;
        qids := qids || ('ci:' || ci.id::text);
        got := got + 1;
      end loop;
      -- No chart questions loaded yet: the weekly refresh has not run.
      if got = 0 then return jsonb_build_object('status', 'preparing'); end if;
    elsif bp.source like 'gen:%' then
      for i in 1..bp.count loop
        g := private.generate_item(substr(bp.source, 5), bp.objective);
        if g is null then raise exception 'Unknown generator %', bp.source; end if;
        items := items || jsonb_build_array(g->'item');
        keys  := keys  || jsonb_build_array(g->'key');
      end loop;
    end if;
  end loop;

  if jsonb_array_length(items) = 0 then raise exception 'No questions configured for level % (%)', p_level, p_mode; end if;

  -- Shuffle item order (keep items and keys aligned).
  with t as (
    select i.v as item, k.v as key, random() r
    from jsonb_array_elements(items) with ordinality i(v, n)
    join jsonb_array_elements(keys)  with ordinality k(v, n) using (n)
  )
  select jsonb_agg(item order by r), jsonb_agg(key order by r) into items, keys from t;

  v_exp := case when p_mode = 'exam' then now() + make_interval(mins => lvl.exam_minutes) end;
  insert into attempts (user_id, level_id, mode, items, question_ids, expires_at)
  values (uid, p_level, p_mode, items, qids, v_exp) returning id into new_id;
  insert into private.attempt_keys (attempt_id, keys) values (new_id, keys);

  return jsonb_build_object('status','ok','attempt_id',new_id,'mode',p_mode,'items',items,'expires_at',v_exp);
end $$;


-- Instant feedback for ONE practice question. The first answer checked is
-- locked in, so a learner cannot peek at the answer and then change it.
-- Exams never use this: their answers stay hidden until the end.
create or replace function public.check_answer(p_attempt uuid, p_index int, p_choice int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); a public.attempts; k jsonb; n int; locked int; v_correct int; v_title text;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  select * into a from attempts where id = p_attempt and user_id = uid for update;
  if not found then raise exception 'Attempt not found'; end if;
  if a.mode <> 'practice' then raise exception 'Instant feedback is only available in practice'; end if;
  if a.submitted_at is not null then raise exception 'Attempt already submitted'; end if;
  n := jsonb_array_length(a.items);
  if p_index is null or p_index < 0 or p_index >= n then raise exception 'Question % does not exist', p_index; end if;
  if p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(a.items->p_index->'options') then
    raise exception 'Choice % does not exist', p_choice;
  end if;

  if a.answers is null then a.answers := (select jsonb_agg(null::int) from generate_series(1, n)); end if;
  locked := (a.answers->>p_index)::int;
  if locked is null then
    locked := p_choice;
    update attempts set answers = jsonb_set(a.answers, array[p_index::text], to_jsonb(p_choice)) where id = a.id;
  end if;

  select keys->p_index into k from private.attempt_keys where attempt_id = a.id;
  v_correct := (k->>'correct')::int;
  select title into v_title from objectives where id = k->>'objective';
  return jsonb_build_object('index', p_index, 'chosen', locked, 'correct', v_correct,
                            'is_correct', locked = v_correct, 'explanation', k->>'explanation',
                            'topic', v_title, 'locked', locked <> p_choice);
end $$;

-- Grade an attempt. p_answers = JSON array of chosen option indexes (null = skipped).
-- Practice: full feedback with correct answers and explanations.
-- Exam: score, pass/fail and the objectives missed — never the answers.
create or replace function public.submit_attempt(p_attempt uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  a public.attempts; lvl public.levels; k jsonb;
  n int; i int; chosen int; ok boolean; n_correct int := 0;
  feedback jsonb := '[]'; by_obj jsonb := '{}'; obj text;
  v_score numeric; v_passed boolean; first_pass boolean := false; gained int := 0;
  missed jsonb; res jsonb; expired boolean := false;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  select * into a from attempts where id = p_attempt and user_id = uid for update;
  if not found then raise exception 'Attempt not found'; end if;
  if a.submitted_at is not null then raise exception 'Attempt already submitted'; end if;
  select * into lvl from levels where id = a.level_id;
  select keys into k from private.attempt_keys where attempt_id = a.id;
  n := jsonb_array_length(k);
  if a.mode = 'exam' and a.expires_at < now() then expired := true; end if;

  for i in 0..n-1 loop
    chosen := case when expired or p_answers is null or jsonb_typeof(p_answers->i) <> 'number'
                   then null else (p_answers->>i)::int end;
    -- Practice answers already checked one by one are locked in.
    if a.mode = 'practice' and a.answers is not null and jsonb_typeof(a.answers->i) = 'number' then
      chosen := (a.answers->>i)::int;
    end if;
    ok := chosen is not null and chosen = (k->i->>'correct')::int;
    if ok then n_correct := n_correct + 1; end if;
    obj := k->i->>'objective';
    by_obj := jsonb_set(by_obj, array[obj], jsonb_build_object(
      'total',  coalesce((by_obj->obj->>'total')::int, 0) + 1,
      'missed', coalesce((by_obj->obj->>'missed')::int, 0) + case when ok then 0 else 1 end));
    feedback := feedback || jsonb_build_array(jsonb_build_object(
      'chosen', chosen, 'correct', (k->i->>'correct')::int, 'is_correct', ok,
      'explanation', k->i->>'explanation'));
  end loop;

  v_score  := round(n_correct::numeric / greatest(n, 1), 4);
  v_passed := a.mode = 'exam' and v_score >= lvl.pass_mark;

  select coalesce(jsonb_agg(jsonb_build_object('objective', o.title, 'missed', (e.value->>'missed')::int,
                                               'total', (e.value->>'total')::int) order by o.title), '[]')
    into missed
    from jsonb_each(by_obj) e join objectives o on o.id = e.key
   where (e.value->>'missed')::int > 0;

  if a.mode = 'practice' then
    gained := 10 + 2 * n_correct;
    insert into progress (user_id, level_id, practice_sessions) values (uid, a.level_id, 1)
      on conflict (user_id, level_id) do update set practice_sessions = progress.practice_sessions + 1;
    res := jsonb_build_object('mode','practice','correct',n_correct,'total',n,'score',v_score,
                              'feedback',feedback,'weak_objectives',missed,'xp_gained',gained);
  else
    select not coalesce(passed, false) into first_pass from progress where user_id = uid and level_id = a.level_id;
    first_pass := coalesce(first_pass, true) and v_passed;
    gained := case when first_pass then 100 else 20 end;
    insert into progress (user_id, level_id, passed, passed_at, best_exam_score, exam_attempts)
    values (uid, a.level_id, v_passed, case when v_passed then now() end, v_score, 1)
    on conflict (user_id, level_id) do update set
      passed          = progress.passed or excluded.passed,
      passed_at       = coalesce(progress.passed_at, excluded.passed_at),
      best_exam_score = greatest(coalesce(progress.best_exam_score, 0), excluded.best_exam_score),
      exam_attempts   = progress.exam_attempts + 1;
    res := jsonb_build_object('mode','exam','correct',n_correct,'total',n,'score',v_score,
                              'pass_mark',lvl.pass_mark,'passed',v_passed,'first_pass',first_pass,
                              'expired',expired,'missed_objectives',missed,'xp_gained',gained,
                              'next_allowed_at', case when v_passed then null
                                 else now() + make_interval(hours => lvl.cooldown_hours) end);
  end if;

  update profiles set xp = xp + gained where user_id = uid;
  update attempts set submitted_at = now(), correct = n_correct, total = n, score = v_score,
         passed = case when a.mode = 'exam' then v_passed end, result = res
   where id = a.id;
  return res;
end $$;

-- ---------------------------------------------------------------------
-- Weekly refresh job: add chart questions and trim the pool.
-- Callable ONLY with the secret key (service_role), never from the app.
-- ---------------------------------------------------------------------
create or replace function public.ingest_chart_items(p_items jsonb, p_batch text default null, p_keep int default 800)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0; v_level int; pool jsonb;
begin
  for x in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    select level_id into v_level from objectives where id = x->>'objective';
    if v_level is null
       or jsonb_typeof(x->'item'->'options') is distinct from 'array'
       or (x->>'correct') is null
       or (x->>'correct')::int < 0
       or (x->>'correct')::int >= jsonb_array_length(x->'item'->'options') then
      continue;
    end if;
    insert into private.chart_items (kind, level_id, objective, item, correct, explanation, shuffle, source, batch)
    values (x->>'kind', v_level, x->>'objective', x->'item', (x->>'correct')::int,
            coalesce(x->>'explanation', ''), coalesce((x->>'shuffle')::boolean, false),
            coalesce(x->>'source', 'synthetic'), p_batch);
    n := n + 1;
  end loop;
  -- Once a kind has at least 100 real-data questions, drop its synthetic ones.
  delete from private.chart_items c
   where c.source = 'synthetic'
     and (select count(*) from private.chart_items r where r.kind = c.kind and r.source <> 'synthetic') >= 100;
  -- Keep the newest p_keep questions per kind.
  delete from private.chart_items c using (
    select id from (select id, row_number() over (partition by kind order by created_at desc, id) rn
                      from private.chart_items) r where rn > p_keep) old
   where c.id = old.id;
  select coalesce(jsonb_object_agg(kind, cnt), '{}'::jsonb) into pool
    from (select kind, count(*) cnt from private.chart_items group by kind) s;
  return jsonb_build_object('inserted', n, 'pool', pool);
end $$;

-- Only signed-in learners may call the API; helpers stay private.
revoke all on all functions in schema private from public;
revoke execute on function public.my_levels(), public.my_summary(),
  public.start_attempt(int, text), public.submit_attempt(uuid, jsonb), public.check_answer(uuid, int, int),
  public.handle_new_user() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all functions in schema private from anon, authenticated';
    execute 'revoke execute on function public.handle_new_user() from anon, authenticated';
    execute 'revoke execute on function public.my_levels(), public.my_summary(), public.start_attempt(int, text), public.submit_attempt(uuid, jsonb) from anon';
    execute 'grant execute on function public.my_levels(), public.my_summary(), public.start_attempt(int, text), public.submit_attempt(uuid, jsonb), public.check_answer(uuid, int, int) to authenticated';
    execute 'revoke execute on function public.check_answer(uuid, int, int) from anon';
    execute 'revoke execute on function public.ingest_chart_items(jsonb, text, int) from public, anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ingest_chart_items(jsonb, text, int) to service_role';
  end if;
end $$;
