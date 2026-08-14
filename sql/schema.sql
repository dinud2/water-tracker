-- ============================================================================
--  Water Tracker — Supabase schema
--  Paste this whole file into the Supabase SQL Editor and run it once.
--  At the end it prints your ACCESS TOKEN. Copy it — you need it for the
--  web app, the Shortcut, and the Lock Screen widget.
-- ============================================================================
--
--  SECURITY MODEL
--  --------------
--  RLS is enabled on every table with ZERO policies, so the public `anon`
--  key cannot read or write any table directly. All access goes through
--  SECURITY DEFINER functions that validate a secret token first. This means
--  leaking the anon key (which is public by design, and ends up in the widget
--  and the browser) does not let anyone touch your data.
--
--  Every function uses `SET search_path = ''`, so all relations are
--  schema-qualified (public.drinks, not drinks). This is required practice for
--  SECURITY DEFINER functions.
-- ============================================================================

-- Needed for gen_random_uuid(). Present by default on Supabase, but harmless.
create extension if not exists pgcrypto;


-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------

-- One row per logged drink. Negative amounts are allowed so a correction can
-- be recorded without deleting history.
create table if not exists public.drinks (
  id         bigint generated always as identity primary key,
  amount_ml  integer     not null check (amount_ml <> 0),
  source     text        not null default 'web' check (source in ('web', 'nfc', 'widget')),
  created_at timestamptz not null default now()
);

create index if not exists drinks_created_at_idx on public.drinks (created_at desc);

-- Singleton settings row. The check constraint makes a second row impossible.
create table if not exists public.settings (
  id         integer primary key default 1 check (id = 1),
  goal_ml    integer not null default 3600 check (goal_ml > 0),
  bottle_ml  integer not null default 1200 check (bottle_ml > 0),
  timezone   text    not null default 'America/Toronto',
  updated_at timestamptz not null default now()
);

insert into public.settings (id) values (1) on conflict (id) do nothing;

-- Shared secrets. The anon key alone is useless without one of these.
create table if not exists public.access_tokens (
  token      text primary key,
  label      text,
  created_at timestamptz not null default now()
);

insert into public.access_tokens (token, label)
select gen_random_uuid()::text, 'default'
where not exists (select 1 from public.access_tokens);


-- ----------------------------------------------------------------------------
-- Lock everything down. RLS on, no policies => anon has no direct table access.
-- ----------------------------------------------------------------------------

alter table public.drinks        enable row level security;
alter table public.settings      enable row level security;
alter table public.access_tokens enable row level security;

-- Belt and braces: projects created before the 2026 grants change may have
-- inherited blanket table grants. Strip them.
revoke all on public.drinks        from anon, authenticated;
revoke all on public.settings      from anon, authenticated;
revoke all on public.access_tokens from anon, authenticated;


-- ----------------------------------------------------------------------------
-- Internal helpers (never exposed to anon)
-- ----------------------------------------------------------------------------

-- Raises if the token is not recognised. Called at the top of every RPC.
create or replace function public.assert_token(tok text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tok is null or not exists (
    select 1 from public.access_tokens where token = tok
  ) then
    raise exception 'invalid access token' using errcode = '28000';
  end if;
end;
$$;

-- The current date in the user's configured timezone. Everything "daily"
-- keys off this, so the day rolls over at local midnight rather than UTC.
create or replace function public.local_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone (select timezone from public.settings where id = 1))::date;
$$;

-- Shared shape returned by log_drink / undo_last / get_today.
--
-- Deliberately VOLATILE rather than STABLE: it is called immediately after the
-- INSERT in log_drink and the DELETE in undo_last, and volatile guarantees a
-- fresh snapshot that includes them.
create or replace function public.today_summary()
returns json
language sql
security definer
set search_path = ''
as $$
  with s as (
    select goal_ml, bottle_ml, timezone from public.settings where id = 1
  ),
  d as (
    select
      coalesce(sum(amount_ml), 0)::int as consumed_ml,
      count(*)::int                    as drink_count,
      max(created_at)                  as last_drink_at
    from public.drinks, s
    where (created_at at time zone s.timezone)::date = public.local_today()
  )
  select json_build_object(
    'consumed_ml',   greatest(d.consumed_ml, 0),
    'goal_ml',       s.goal_ml,
    'bottle_ml',     s.bottle_ml,
    'pct',           least(100, round(greatest(d.consumed_ml, 0)::numeric * 100 / s.goal_ml)::int),
    'drink_count',   d.drink_count,
    'last_drink_at', d.last_drink_at,
    'date',          public.local_today(),
    'timezone',      s.timezone
  )
  from d, s;
$$;


-- ----------------------------------------------------------------------------
-- Public RPCs — these are what the app, Shortcut, and widget call
-- ----------------------------------------------------------------------------

-- Log a drink. Passing null for amount uses the configured bottle size, so
-- changing bottle_ml in settings automatically changes what an NFC tap logs.
create or replace function public.log_drink(
  tok       text,
  amount_ml integer default null,
  source    text    default 'web'
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  amt integer;
begin
  perform public.assert_token(tok);

  select coalesce(amount_ml, s.bottle_ml) into amt
  from public.settings s where s.id = 1;

  if amt = 0 then
    raise exception 'amount must not be zero' using errcode = '22023';
  end if;

  -- Guard against a stuck NFC tag or a fat-fingered request draining the day.
  if abs(amt) > 5000 then
    raise exception 'amount out of range (max 5000 ml)' using errcode = '22023';
  end if;

  insert into public.drinks (amount_ml, source)
  values (amt, coalesce(source, 'web'));

  return public.today_summary();
end;
$$;


-- Remove the most recent drink logged today. Returns the updated summary.
create or replace function public.undo_last(tok text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_id bigint;
  tz        text;
begin
  perform public.assert_token(tok);

  select timezone into tz from public.settings where id = 1;

  select id into target_id
  from public.drinks
  where (created_at at time zone tz)::date = public.local_today()
  order by created_at desc, id desc
  limit 1;

  if target_id is not null then
    delete from public.drinks where id = target_id;
  end if;

  return public.today_summary();
end;
$$;


-- Today's progress. This is the hot path — the widget calls it on every refresh.
-- Not marked STABLE, because it delegates to the volatile today_summary().
create or replace function public.get_today(tok text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_token(tok);
  return public.today_summary();
end;
$$;


-- Daily totals for the last N days, gap-filled so days with no drinks appear
-- as zeroes rather than missing from the chart.
create or replace function public.get_history(tok text, days integer default 30)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result json;
  tz     text;
  goal   integer;
  n      integer := least(greatest(coalesce(days, 30), 1), 365);
begin
  perform public.assert_token(tok);

  select timezone, goal_ml into tz, goal from public.settings where id = 1;

  select coalesce(json_agg(h order by h.day), '[]'::json) into result
  from (
    select
      d.day::date                            as day,
      coalesce(sum(dr.amount_ml), 0)::int    as total_ml,
      coalesce(sum(dr.amount_ml), 0) >= goal as hit
    from generate_series(
           public.local_today() - (n - 1),
           public.local_today(),
           interval '1 day'
         ) as d(day)
    left join public.drinks dr
      on (dr.created_at at time zone tz)::date = d.day::date
    group by d.day
  ) as h;

  return json_build_object('goal_ml', goal, 'days', result);
end;
$$;


-- Streaks and lifetime aggregates.
--
-- The current streak counts consecutive goal-hitting days backwards. It starts
-- at today if today is already hit, otherwise at yesterday — so an unfinished
-- morning doesn't read as a broken streak.
create or replace function public.get_stats(tok text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tz             text;
  goal           integer;
  today_hit      boolean;
  current_streak integer := 0;
  best_streak    integer := 0;
  run            integer := 0;
  prev_day       date    := null;
  days_tracked   integer := 0;
  avg_ml         integer := 0;
  streak_cursor  date;
  r              record;
begin
  perform public.assert_token(tok);

  select timezone, goal_ml into tz, goal from public.settings where id = 1;

  -- Best streak: walk goal-hitting days oldest-first, breaking the run whenever
  -- there is a calendar gap.
  for r in
    select (created_at at time zone tz)::date as day, sum(amount_ml) as total
    from public.drinks
    group by 1
    having sum(amount_ml) >= goal
    order by 1
  loop
    if prev_day is not null and r.day = prev_day + 1 then
      run := run + 1;
    else
      run := 1;
    end if;
    best_streak := greatest(best_streak, run);
    prev_day := r.day;
  end loop;

  -- Current streak: step backwards day by day until one misses the goal.
  select coalesce((
    select sum(amount_ml) from public.drinks
    where (created_at at time zone tz)::date = public.local_today()
  ), 0) >= goal into today_hit;

  streak_cursor := case when today_hit then public.local_today()
                        else public.local_today() - 1 end;

  loop
    exit when coalesce((
      select sum(amount_ml) from public.drinks
      where (created_at at time zone tz)::date = streak_cursor
    ), 0) < goal;
    current_streak := current_streak + 1;
    streak_cursor  := streak_cursor - 1;
  end loop;

  select count(distinct (created_at at time zone tz)::date)::int
    into days_tracked
  from public.drinks;

  if days_tracked > 0 then
    select (sum(amount_ml) / days_tracked)::int into avg_ml from public.drinks;
  end if;

  return json_build_object(
    'current_streak', current_streak,
    'best_streak',    greatest(best_streak, current_streak),
    'days_tracked',   days_tracked,
    'avg_ml',         coalesce(avg_ml, 0),
    'goal_ml',        goal
  );
end;
$$;


-- Update the goal and/or bottle size. Nulls leave the existing value alone.
create or replace function public.update_settings(
  tok       text,
  goal_ml   integer default null,
  bottle_ml integer default null,
  timezone  text    default null
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_token(tok);

  update public.settings s set
    goal_ml    = coalesce(update_settings.goal_ml,   s.goal_ml),
    bottle_ml  = coalesce(update_settings.bottle_ml, s.bottle_ml),
    timezone   = coalesce(update_settings.timezone,  s.timezone),
    updated_at = now()
  where s.id = 1;

  return public.today_summary();
end;
$$;


-- ----------------------------------------------------------------------------
-- Grants
--
-- Supabase projects created after 2026-05-30 no longer auto-expose the Data
-- API — without these explicit grants every call returns a confusing 404 from
-- PostgREST. Only the RPCs are granted; the tables stay unreachable.
-- ----------------------------------------------------------------------------

-- Revoke the PUBLIC default first so the grants below are the whole story.
revoke all on function public.assert_token(text)                              from public;
revoke all on function public.local_today()                                   from public;
revoke all on function public.today_summary()                                 from public;
revoke all on function public.log_drink(text, integer, text)                  from public;
revoke all on function public.undo_last(text)                                 from public;
revoke all on function public.get_today(text)                                 from public;
revoke all on function public.get_history(text, integer)                      from public;
revoke all on function public.get_stats(text)                                 from public;
revoke all on function public.update_settings(text, integer, integer, text)   from public;

grant execute on function public.log_drink(text, integer, text)                to anon, authenticated;
grant execute on function public.undo_last(text)                               to anon, authenticated;
grant execute on function public.get_today(text)                               to anon, authenticated;
grant execute on function public.get_history(text, integer)                    to anon, authenticated;
grant execute on function public.get_stats(text)                               to anon, authenticated;
grant execute on function public.update_settings(text, integer, integer, text) to anon, authenticated;

-- assert_token, local_today and today_summary are deliberately NOT granted.


-- ============================================================================
--  Your access token — copy this now.
-- ============================================================================
select token as "ACCESS TOKEN — copy this into the app, Shortcut, and widget"
from public.access_tokens
order by created_at
limit 1;
