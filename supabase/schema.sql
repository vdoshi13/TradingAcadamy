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
  select jsonb_agg(case p_fmt when 'money' then private.money(v) else private.pct(v) end order by v desc)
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

create or replace function private.generate_item(p_kind text, p_objective text) returns jsonb
language plpgsql as $$
begin
  return case p_kind
    when 'candle_part'       then private.gen_candle_part(p_objective)
    when 'weekly_from_daily' then private.gen_weekly_from_daily(p_objective)
    when 'pct_change'        then private.gen_pct_change(p_objective)
    when 'log_compare'       then private.gen_log_compare(p_objective)
    when 'volume_ratio'      then private.gen_volume_ratio(p_objective)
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

-- Only signed-in learners may call the API; helpers stay private.
revoke all on all functions in schema private from public;
revoke execute on function public.my_levels(), public.my_summary(),
  public.start_attempt(int, text), public.submit_attempt(uuid, jsonb), public.handle_new_user() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all functions in schema private from anon, authenticated';
    execute 'revoke execute on function public.handle_new_user() from anon, authenticated';
    execute 'revoke execute on function public.my_levels(), public.my_summary(), public.start_attempt(int, text), public.submit_attempt(uuid, jsonb) from anon';
    execute 'grant execute on function public.my_levels(), public.my_summary(), public.start_attempt(int, text), public.submit_attempt(uuid, jsonb) to authenticated';
  end if;
end $$;
