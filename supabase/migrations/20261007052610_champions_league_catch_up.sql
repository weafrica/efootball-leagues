-- Catch-up file: the Champions League already exists in the live database
-- (live versions 20261007052610, 20261011013738, 20261011013816, 20261011013900)
-- but was never saved as a migration file in the repo. This file recreates it
-- for fresh databases (like the automatic test). Reading live, not changing it.
-- Safe to re-run: tables are "if not exists", functions are "or replace".

create table if not exists public.champions_league_editions (
  id uuid default gen_random_uuid() not null,
  edition_number integer not null,
  opens_at timestamp with time zone not null,
  entry_closes_at timestamp with time zone not null,
  group_phase_ends_at timestamp with time zone not null,
  knockout_ends_at timestamp with time zone not null,
  status text default 'open'::text not null,
  pool_balance bigint default 0 not null,
  organizer_user_id uuid references auth.users(id),
  champion_user_id uuid references auth.users(id),
  runner_up_user_id uuid references auth.users(id),
  prizes_paid_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint champions_league_editions_pkey primary key (id),
  constraint champions_league_editions_edition_number_key unique (edition_number),
  constraint champions_league_editions_pool_balance_check check (pool_balance >= 0),
  constraint champions_league_editions_status_check check (status = any (array['open'::text, 'group_stage'::text, 'knockout_stage'::text, 'completed'::text]))
);

create table if not exists public.champions_league_groups (
  id uuid default gen_random_uuid() not null,
  edition_id uuid not null references public.champions_league_editions(id) on delete cascade,
  group_number integer not null,
  status text default 'forming'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint champions_league_groups_pkey primary key (id),
  constraint champions_league_groups_edition_id_group_number_key unique (edition_id, group_number),
  constraint champions_league_groups_status_check check (status = any (array['forming'::text, 'active'::text, 'completed'::text, 'cancelled'::text]))
);

create table if not exists public.champions_league_group_fixtures (
  id uuid default gen_random_uuid() not null,
  group_id uuid not null references public.champions_league_groups(id) on delete cascade,
  home_user_id uuid not null references auth.users(id),
  away_user_id uuid not null references auth.users(id),
  leg smallint not null,
  status text default 'pending'::text not null,
  home_score integer,
  away_score integer,
  countdown_expires_at timestamp with time zone,
  played_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint champions_league_group_fixtures_pkey primary key (id),
  constraint champions_league_group_fixtures_status_check check (status = any (array['pending'::text, 'played'::text, 'forfeited'::text]))
);
create index if not exists champions_league_group_fixtures_group_idx on public.champions_league_group_fixtures using btree (group_id);

create table if not exists public.champions_league_group_memberships (
  id uuid default gen_random_uuid() not null,
  group_id uuid not null references public.champions_league_groups(id) on delete cascade,
  edition_id uuid not null references public.champions_league_editions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_fee_goats bigint not null,
  status text default 'active'::text not null,
  group_rank integer,
  group_points integer,
  group_gd integer,
  group_gf integer,
  knockout_seed integer,
  joined_at timestamp with time zone default now() not null,
  constraint champions_league_group_memberships_pkey primary key (id),
  constraint champions_league_group_memberships_edition_id_user_id_key unique (edition_id, user_id),
  constraint champions_league_group_memberships_entry_fee_goats_check check (entry_fee_goats > 0),
  constraint champions_league_group_memberships_group_id_user_id_key unique (group_id, user_id),
  constraint champions_league_group_memberships_status_check check (status = any (array['active'::text, 'promoted'::text, 'eliminated'::text, 'refunded'::text]))
);

create table if not exists public.champions_league_knockout_ties (
  id uuid default gen_random_uuid() not null,
  edition_id uuid not null references public.champions_league_editions(id) on delete cascade,
  round integer not null,
  tie_number integer not null,
  user_a uuid references auth.users(id),
  user_b uuid references auth.users(id),
  leg1_due_at timestamp with time zone,
  leg2_due_at timestamp with time zone,
  winner_user_id uuid references auth.users(id),
  status text default 'pending'::text not null,
  constraint champions_league_knockout_ties_pkey primary key (id),
  constraint champions_league_knockout_ties_edition_id_round_tie_number_key unique (edition_id, round, tie_number),
  constraint champions_league_knockout_ties_status_check check (status = any (array['pending'::text, 'decided'::text]))
);

create table if not exists public.champions_league_knockout_legs (
  id uuid default gen_random_uuid() not null,
  tie_id uuid not null references public.champions_league_knockout_ties(id) on delete cascade,
  leg smallint not null,
  home_user_id uuid not null references auth.users(id),
  away_user_id uuid not null references auth.users(id),
  status text default 'pending'::text not null,
  home_score integer,
  away_score integer,
  due_at timestamp with time zone,
  played_at timestamp with time zone,
  constraint champions_league_knockout_legs_pkey primary key (id),
  constraint champions_league_knockout_legs_leg_check check (leg = any (array[1, 2])),
  constraint champions_league_knockout_legs_status_check check (status = any (array['pending'::text, 'played'::text, 'forfeited'::text])),
  constraint champions_league_knockout_legs_tie_id_leg_key unique (tie_id, leg)
);

create table if not exists public.champions_league_fixture_result_submissions (
  id uuid default gen_random_uuid() not null,
  fixture_id uuid references public.champions_league_group_fixtures(id) on delete cascade,
  knockout_leg_id uuid references public.champions_league_knockout_legs(id) on delete cascade,
  submitted_by uuid not null references auth.users(id),
  home_score integer not null,
  away_score integer not null,
  proof_url text,
  status text default 'pending'::text not null,
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint champions_league_fixture_result_submissions_pkey primary key (id),
  constraint champions_league_fixture_result_submissions_check check ((((fixture_id is not null))::integer + ((knockout_leg_id is not null))::integer) = 1),
  constraint champions_league_fixture_result_submissions_status_check check (status = any (array['pending'::text, 'approved'::text, 'rejected'::text]))
);

create table if not exists public.champions_league_pool_transactions (
  id uuid default gen_random_uuid() not null,
  edition_id uuid not null references public.champions_league_editions(id) on delete cascade,
  user_id uuid references auth.users(id),
  amount bigint not null,
  balance_after bigint not null,
  reason text not null,
  ref_type text,
  ref_id text,
  created_at timestamp with time zone default now() not null,
  constraint champions_league_pool_transactions_pkey primary key (id)
);

alter table public.champions_league_editions enable row level security;
alter table public.champions_league_groups enable row level security;
alter table public.champions_league_group_fixtures enable row level security;
alter table public.champions_league_group_memberships enable row level security;
alter table public.champions_league_knockout_ties enable row level security;
alter table public.champions_league_knockout_legs enable row level security;
alter table public.champions_league_fixture_result_submissions enable row level security;
alter table public.champions_league_pool_transactions enable row level security;

-- Everyone signed in can read; only the database functions below can write.
drop policy if exists champions_league_editions_select on public.champions_league_editions;
create policy champions_league_editions_select on public.champions_league_editions for select to authenticated using (true);
drop policy if exists champions_league_groups_select on public.champions_league_groups;
create policy champions_league_groups_select on public.champions_league_groups for select to authenticated using (true);
drop policy if exists champions_league_group_fixtures_select on public.champions_league_group_fixtures;
create policy champions_league_group_fixtures_select on public.champions_league_group_fixtures for select to authenticated using (true);
drop policy if exists champions_league_group_memberships_select on public.champions_league_group_memberships;
create policy champions_league_group_memberships_select on public.champions_league_group_memberships for select to authenticated using (true);
drop policy if exists champions_league_knockout_ties_select on public.champions_league_knockout_ties;
create policy champions_league_knockout_ties_select on public.champions_league_knockout_ties for select to authenticated using (true);
drop policy if exists champions_league_knockout_legs_select on public.champions_league_knockout_legs;
create policy champions_league_knockout_legs_select on public.champions_league_knockout_legs for select to authenticated using (true);
drop policy if exists champions_league_fixture_result_submissions_select on public.champions_league_fixture_result_submissions;
create policy champions_league_fixture_result_submissions_select on public.champions_league_fixture_result_submissions for select to authenticated using (true);
drop policy if exists champions_league_pool_transactions_select on public.champions_league_pool_transactions;
create policy champions_league_pool_transactions_select on public.champions_league_pool_transactions for select to authenticated
  using ((user_id = auth.uid()) or (exists (select 1 from admins a where a.user_id = auth.uid())));

-- Same table access as live (signed-out visitors get none).
revoke all on public.champions_league_editions, public.champions_league_groups, public.champions_league_group_fixtures,
  public.champions_league_group_memberships, public.champions_league_knockout_ties, public.champions_league_knockout_legs,
  public.champions_league_fixture_result_submissions, public.champions_league_pool_transactions from anon, authenticated;
grant delete, insert, references, select, trigger, truncate, update on
  public.champions_league_editions, public.champions_league_groups, public.champions_league_group_fixtures,
  public.champions_league_group_memberships, public.champions_league_knockout_ties, public.champions_league_knockout_legs,
  public.champions_league_fixture_result_submissions, public.champions_league_pool_transactions to authenticated;

CREATE OR REPLACE FUNCTION public._champions_league_advance_winner_internal(p_tie_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tie champions_league_knockout_ties%rowtype;
  v_final_round integer;
  v_next_number integer;
  v_next_id uuid;
begin
  select * into v_tie from champions_league_knockout_ties where id = p_tie_id;
  select max(round) into v_final_round from champions_league_knockout_ties where edition_id = v_tie.edition_id;

  if v_tie.round = v_final_round then
    update champions_league_editions
    set status = 'completed',
        champion_user_id = v_tie.winner_user_id,
        runner_up_user_id = case when v_tie.winner_user_id = v_tie.user_a then v_tie.user_b else v_tie.user_a end
    where id = v_tie.edition_id;
    return;
  end if;

  v_next_number := (v_tie.tie_number + 1) / 2;

  if v_tie.tie_number % 2 = 1 then
    update champions_league_knockout_ties set user_a = v_tie.winner_user_id
    where edition_id = v_tie.edition_id and round = v_tie.round + 1 and tie_number = v_next_number
    returning id into v_next_id;
  else
    update champions_league_knockout_ties set user_b = v_tie.winner_user_id
    where edition_id = v_tie.edition_id and round = v_tie.round + 1 and tie_number = v_next_number
    returning id into v_next_id;
  end if;

  perform _champions_league_open_tie_internal(v_next_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_apply_paid_entry(p_user_id uuid, p_entry_goats bigint, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS champions_league_group_memberships
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_edition champions_league_editions%rowtype;
  v_group champions_league_groups%rowtype;
  v_row champions_league_group_memberships%rowtype;
  v_count integer;
  v_next_number integer;
  v_pool bigint;
begin
  if p_entry_goats is null or p_entry_goats <= 0 then
    raise exception '_champions_league_apply_paid_entry: entry must be positive';
  end if;

  select * into v_edition from champions_league_editions
  where status = 'open' and now() >= opens_at and now() < entry_closes_at
  order by opens_at desc limit 1 for update;

  if v_edition.id is null then
    raise exception '_champions_league_apply_paid_entry: no edition is open for entry';
  end if;

  if exists (select 1 from champions_league_group_memberships m where m.edition_id = v_edition.id and m.user_id = p_user_id) then
    raise exception '_champions_league_apply_paid_entry: already entered in this edition';
  end if;

  select * into v_group from champions_league_groups
  where edition_id = v_edition.id and status = 'forming'
  order by group_number limit 1 for update;

  if v_group.id is null then
    select coalesce(max(group_number), 0) + 1 into v_next_number
    from champions_league_groups where edition_id = v_edition.id;
    insert into champions_league_groups (edition_id, group_number)
    values (v_edition.id, v_next_number) returning * into v_group;
  end if;

  insert into champions_league_group_memberships (group_id, edition_id, user_id, entry_fee_goats)
  values (v_group.id, v_edition.id, p_user_id, p_entry_goats)
  returning * into v_row;

  update champions_league_editions set pool_balance = pool_balance + p_entry_goats
  where id = v_edition.id returning pool_balance into v_pool;

  insert into champions_league_pool_transactions (edition_id, user_id, amount, balance_after, reason, ref_type, ref_id)
  values (v_edition.id, p_user_id, p_entry_goats, v_pool, 'entry_fee', p_ref_type, p_ref_id);

  select count(*) into v_count from champions_league_group_memberships m where m.group_id = v_group.id;
  if v_count >= 6 then
    update champions_league_groups set status = 'active' where id = v_group.id;
    perform _champions_league_generate_group_fixtures(v_group.id, v_edition.group_phase_ends_at);
  end if;

  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_apply_submission_internal(p_submission_id uuid, p_reviewer uuid)
 RETURNS champions_league_fixture_result_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub champions_league_fixture_result_submissions%rowtype;
  v_fx champions_league_group_fixtures%rowtype;
  v_leg champions_league_knockout_legs%rowtype;
begin
  select * into v_sub from champions_league_fixture_result_submissions where id = p_submission_id for update;
  if v_sub.id is null then raise exception 'result submission not found'; end if;
  if v_sub.status <> 'pending' then raise exception 'this result has already been resolved'; end if;

  if v_sub.fixture_id is not null then
    select * into v_fx from champions_league_group_fixtures where id = v_sub.fixture_id for update;
    if v_fx.status <> 'pending' then
      update champions_league_fixture_result_submissions set status = 'rejected', reviewed_by = p_reviewer, reviewed_at = now()
      where id = p_submission_id returning * into v_sub;
      return v_sub;
    end if;
    update champions_league_group_fixtures
    set home_score = v_sub.home_score, away_score = v_sub.away_score, status = 'played', played_at = now()
    where id = v_fx.id;
  else
    select * into v_leg from champions_league_knockout_legs where id = v_sub.knockout_leg_id for update;
    if v_leg.status <> 'pending' then
      update champions_league_fixture_result_submissions set status = 'rejected', reviewed_by = p_reviewer, reviewed_at = now()
      where id = p_submission_id returning * into v_sub;
      return v_sub;
    end if;
    update champions_league_knockout_legs
    set home_score = v_sub.home_score, away_score = v_sub.away_score, status = 'played', played_at = now()
    where id = v_leg.id;
  end if;

  update champions_league_fixture_result_submissions
  set status = 'approved', reviewed_by = p_reviewer, reviewed_at = now()
  where id = p_submission_id returning * into v_sub;

  if v_sub.knockout_leg_id is not null then
    perform _champions_league_try_decide_tie(v_leg.tie_id, false);
  end if;

  return v_sub;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_build_bracket_internal(p_edition_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_users uuid[];
  v_q integer;
  v_b integer := 1;
  v_rounds integer := 0;
  v_order integer[];
  v_new integer[];
  v_size integer;
  v_x integer;
  v_r integer;
  v_k integer;
  v_ties_in_round integer;
  v_sa integer;
  v_sb integer;
  v_ua uuid;
  v_ub uuid;
  v_i integer;
  rec record;
begin
  select array_agg(user_id order by group_rank asc, group_points desc, group_gd desc, group_gf desc, user_id)
  into v_users
  from champions_league_group_memberships where edition_id = p_edition_id and status = 'promoted';

  v_q := coalesce(array_length(v_users, 1), 0);

  if v_q = 0 then
    update champions_league_editions set status = 'completed' where id = p_edition_id;
    return 0;
  end if;
  if v_q = 1 then
    update champions_league_editions set status = 'completed', champion_user_id = v_users[1] where id = p_edition_id;
    return 1;
  end if;

  for v_i in 1 .. v_q loop
    update champions_league_group_memberships set knockout_seed = v_i
    where edition_id = p_edition_id and user_id = v_users[v_i];
  end loop;

  while v_b < v_q loop
    v_b := v_b * 2;
    v_rounds := v_rounds + 1;
  end loop;

  -- standard seeded bracket order: 1 v B, 4 v B-3, ... best seeds meet last, top seeds get the byes
  v_order := array[1];
  v_size := 1;
  while v_size < v_b loop
    v_new := '{}';
    foreach v_x in array v_order loop
      v_new := v_new || v_x || (v_size * 2 + 1 - v_x);
    end loop;
    v_order := v_new;
    v_size := v_size * 2;
  end loop;

  for v_r in 1 .. v_rounds loop
    v_ties_in_round := v_b / (1 << v_r);
    for v_k in 1 .. v_ties_in_round loop
      if v_r = 1 then
        v_sa := v_order[2 * v_k - 1];
        v_sb := v_order[2 * v_k];
        v_ua := case when v_sa <= v_q then v_users[v_sa] end;
        v_ub := case when v_sb <= v_q then v_users[v_sb] end;
        insert into champions_league_knockout_ties (edition_id, round, tie_number, user_a, user_b)
        values (p_edition_id, 1, v_k, v_ua, v_ub);
      else
        insert into champions_league_knockout_ties (edition_id, round, tie_number)
        values (p_edition_id, v_r, v_k);
      end if;
    end loop;
  end loop;

  update champions_league_editions set status = 'knockout_stage' where id = p_edition_id;

  for rec in
    select id, user_a, user_b from champions_league_knockout_ties
    where edition_id = p_edition_id and round = 1 order by tie_number
  loop
    if rec.user_b is null then
      update champions_league_knockout_ties set winner_user_id = rec.user_a, status = 'decided' where id = rec.id;
      perform _champions_league_advance_winner_internal(rec.id);
    else
      perform _champions_league_open_tie_internal(rec.id);
    end if;
  end loop;

  return v_q;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_close_group_stage_internal(p_edition_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_group record;
begin
  update champions_league_group_fixtures set status = 'forfeited'
  where status = 'pending'
    and group_id in (select id from champions_league_groups where edition_id = p_edition_id);

  for v_group in select id from champions_league_groups where edition_id = p_edition_id and status = 'active' loop
    with contrib as (
      select home_user_id as user_id,
             case when home_score > away_score then 3 when home_score = away_score then 1 else 0 end as pts,
             home_score as gf, away_score as ga
      from champions_league_group_fixtures where group_id = v_group.id and status = 'played'
      union all
      select away_user_id,
             case when away_score > home_score then 3 when away_score = home_score then 1 else 0 end,
             away_score, home_score
      from champions_league_group_fixtures where group_id = v_group.id and status = 'played'
    ), agg as (
      select m.user_id,
             coalesce(sum(c.pts), 0)::int as pts,
             coalesce(sum(c.gf), 0)::int as gf,
             coalesce(sum(c.ga), 0)::int as ga
      from champions_league_group_memberships m
      left join contrib c on c.user_id = m.user_id
      where m.group_id = v_group.id and m.status = 'active'
      group by m.user_id
    ), ranked as (
      select user_id, pts, gf, (gf - ga) as gd,
             row_number() over (order by pts desc, (gf - ga) desc, gf desc, user_id) as rnk
      from agg
    )
    update champions_league_group_memberships m
    set group_rank = r.rnk, group_points = r.pts, group_gd = r.gd, group_gf = r.gf,
        status = case when r.rnk <= 2 then 'promoted' else 'eliminated' end
    from ranked r
    where m.group_id = v_group.id and m.user_id = r.user_id;

    update champions_league_groups set status = 'completed' where id = v_group.id;
  end loop;

  perform _champions_league_build_bracket_internal(p_edition_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_create_edition_internal()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_num integer;
begin
  select coalesce(max(edition_number), 0) + 1 into v_num from champions_league_editions;
  insert into champions_league_editions (edition_number, opens_at, entry_closes_at, group_phase_ends_at, knockout_ends_at)
  values (v_num, now(), now() + interval '3 days', now() + interval '12 days', now() + interval '15 days')
  returning id into v_id;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_generate_group_fixtures(p_group_id uuid, p_window_end timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ids uuid[];
  v_n integer := 6;
  v_rounds_total integer := 10;
  v_window_hours numeric;
  v_step_hours numeric;
  v_r integer;
  v_i integer;
  v_home uuid;
  v_away uuid;
  v_last uuid;
  v_leg2 boolean;
  v_inserted integer := 0;
begin
  select array_agg(user_id order by joined_at, user_id) into v_ids
  from champions_league_group_memberships where group_id = p_group_id;

  if coalesce(array_length(v_ids, 1), 0) <> 6 then
    raise exception '_champions_league_generate_group_fixtures: group needs exactly 6 players';
  end if;

  delete from champions_league_group_fixtures where group_id = p_group_id and status = 'pending';

  v_window_hours := greatest(extract(epoch from (p_window_end - now())) / 3600.0, 48);
  v_step_hours := v_window_hours / v_rounds_total;

  for v_r in 0 .. v_rounds_total - 1 loop
    v_leg2 := v_r >= 5;
    for v_i in 1 .. 3 loop
      if v_leg2 then
        v_home := v_ids[v_n - v_i + 1];
        v_away := v_ids[v_i];
      else
        v_home := v_ids[v_i];
        v_away := v_ids[v_n - v_i + 1];
      end if;
      insert into champions_league_group_fixtures (group_id, home_user_id, away_user_id, leg, countdown_expires_at)
      values (p_group_id, v_home, v_away, case when v_leg2 then 2 else 1 end,
              now() + ((v_r + 1) * v_step_hours) * interval '1 hour');
      v_inserted := v_inserted + 1;
    end loop;
    v_last := v_ids[v_n];
    for v_i in reverse v_n .. 3 loop
      v_ids[v_i] := v_ids[v_i - 1];
    end loop;
    v_ids[2] := v_last;
  end loop;

  return v_inserted;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_open_edition_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select id from champions_league_editions
  where status = 'open' and now() >= opens_at and now() < entry_closes_at
  order by opens_at desc limit 1;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_open_new_internal()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if exists (select 1 from champions_league_editions where opens_at > now() - interval '24 hours') then
    return null;
  end if;
  return _champions_league_create_edition_internal();
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_open_tie_internal(p_tie_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tie champions_league_knockout_ties%rowtype;
  v_ed champions_league_editions%rowtype;
  v_rounds integer;
  v_slot interval;
  v_start timestamptz;
  v_due1 timestamptz;
  v_due2 timestamptz;
begin
  select * into v_tie from champions_league_knockout_ties where id = p_tie_id for update;
  if v_tie.id is null or v_tie.user_a is null or v_tie.user_b is null or v_tie.status <> 'pending' then
    return;
  end if;
  if exists (select 1 from champions_league_knockout_legs where tie_id = p_tie_id) then
    return;
  end if;

  select * into v_ed from champions_league_editions where id = v_tie.edition_id;
  select max(round) into v_rounds from champions_league_knockout_ties where edition_id = v_tie.edition_id;

  v_slot := (v_ed.knockout_ends_at - v_ed.group_phase_ends_at) / v_rounds;
  v_start := v_ed.group_phase_ends_at + (v_tie.round - 1) * v_slot;
  v_due1 := v_start + v_slot / 2;
  v_due2 := v_start + v_slot;

  -- the better seed (user_a) hosts the second leg
  insert into champions_league_knockout_legs (tie_id, leg, home_user_id, away_user_id, due_at)
  values (p_tie_id, 1, v_tie.user_b, v_tie.user_a, v_due1),
         (p_tie_id, 2, v_tie.user_a, v_tie.user_b, v_due2);

  update champions_league_knockout_ties set leg1_due_at = v_due1, leg2_due_at = v_due2 where id = p_tie_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_refund_incomplete_groups_internal(p_edition_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec record;
  v_pool bigint;
begin
  for rec in
    select m.id as membership_id, m.user_id, m.entry_fee_goats
    from champions_league_group_memberships m
    join champions_league_groups g on g.id = m.group_id
    where g.edition_id = p_edition_id and g.status = 'forming'
  loop
    perform _cash_ladder_goats_credit_internal(
      rec.user_id, rec.entry_fee_goats, 'champions_entry_refund', null, 'champions_league_edition', p_edition_id::text
    );
    update champions_league_editions set pool_balance = pool_balance - rec.entry_fee_goats
    where id = p_edition_id returning pool_balance into v_pool;
    insert into champions_league_pool_transactions (edition_id, user_id, amount, balance_after, reason, ref_type, ref_id)
    values (p_edition_id, rec.user_id, -rec.entry_fee_goats, v_pool, 'entry_refund', 'champions_league_edition', p_edition_id::text);
    update champions_league_group_memberships set status = 'refunded' where id = rec.membership_id;
  end loop;

  update champions_league_groups set status = 'cancelled' where edition_id = p_edition_id and status = 'forming';
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_sweep_internal()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ed record;
  v_tie_id uuid;
begin
  for v_ed in select id from champions_league_editions where status = 'open' and now() >= entry_closes_at order by opens_at loop
    perform _champions_league_refund_incomplete_groups_internal(v_ed.id);
    update champions_league_editions set status = 'group_stage' where id = v_ed.id;
  end loop;

  for v_ed in select id from champions_league_editions where status = 'group_stage' and now() >= group_phase_ends_at order by opens_at loop
    perform _champions_league_close_group_stage_internal(v_ed.id);
  end loop;

  for v_ed in select id, knockout_ends_at from champions_league_editions where status = 'knockout_stage' loop
    loop
      v_tie_id := null;
      select t.id into v_tie_id
      from champions_league_knockout_ties t
      where t.edition_id = v_ed.id and t.status = 'pending'
        and t.user_a is not null and t.user_b is not null
        and (now() >= t.leg2_due_at or now() >= v_ed.knockout_ends_at)
      order by t.round, t.tie_number limit 1;
      exit when v_tie_id is null;
      perform _champions_league_try_decide_tie(v_tie_id, true);
    end loop;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._champions_league_try_decide_tie(p_tie_id uuid, p_force boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tie champions_league_knockout_ties%rowtype;
  v_leg record;
  v_a_goals integer := 0;
  v_b_goals integer := 0;
  v_a_away integer := 0;
  v_b_away integer := 0;
  v_seed_a integer;
  v_seed_b integer;
  v_winner uuid;
begin
  select * into v_tie from champions_league_knockout_ties where id = p_tie_id for update;
  if v_tie.id is null or v_tie.status = 'decided' or v_tie.user_a is null or v_tie.user_b is null then
    return;
  end if;

  if not p_force and (select count(*) from champions_league_knockout_legs where tie_id = p_tie_id and status = 'played') < 2 then
    return;
  end if;

  if p_force then
    update champions_league_knockout_legs set status = 'forfeited' where tie_id = p_tie_id and status = 'pending';
  end if;

  for v_leg in select * from champions_league_knockout_legs where tie_id = p_tie_id and status = 'played' loop
    if v_leg.home_user_id = v_tie.user_a then
      v_a_goals := v_a_goals + v_leg.home_score;
      v_b_goals := v_b_goals + v_leg.away_score;
      v_b_away := v_b_away + v_leg.away_score;
    else
      v_a_goals := v_a_goals + v_leg.away_score;
      v_b_goals := v_b_goals + v_leg.home_score;
      v_a_away := v_a_away + v_leg.away_score;
    end if;
  end loop;

  select knockout_seed into v_seed_a from champions_league_group_memberships where edition_id = v_tie.edition_id and user_id = v_tie.user_a;
  select knockout_seed into v_seed_b from champions_league_group_memberships where edition_id = v_tie.edition_id and user_id = v_tie.user_b;

  v_winner := case
    when v_a_goals > v_b_goals then v_tie.user_a
    when v_b_goals > v_a_goals then v_tie.user_b
    when v_a_away > v_b_away then v_tie.user_a
    when v_b_away > v_a_away then v_tie.user_b
    when coalesce(v_seed_a, 9999) <= coalesce(v_seed_b, 9999) then v_tie.user_a
    else v_tie.user_b
  end;

  update champions_league_knockout_ties set winner_user_id = v_winner, status = 'decided' where id = p_tie_id;
  perform _champions_league_advance_winner_internal(p_tie_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_approve_champions_league_result(p_submission_id uuid)
 RETURNS champions_league_fixture_result_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_admin uuid := auth.uid();
begin
  if v_admin is null or not exists (select 1 from admins a where a.user_id = v_admin) then
    raise exception 'admin_approve_champions_league_result: admin only';
  end if;
  return _champions_league_apply_submission_internal(p_submission_id, v_admin);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_finalize_champions_league_edition(p_edition_id uuid, p_organizer_user_id uuid DEFAULT NULL::uuid)
 RETURNS champions_league_editions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_ed champions_league_editions%rowtype;
  v_org uuid;
  v_e1 bigint;
  v_e2 bigint;
  v_max bigint;
  v_org_cut bigint;
  v_winners bigint;
  v_w1 numeric;
  v_w2 numeric;
  v_p1 bigint;
  v_p2 bigint;
  v_pool bigint;
begin
  if v_admin is null or not exists (select 1 from admins a where a.user_id = v_admin) then
    raise exception 'admin_finalize_champions_league_edition: admin only';
  end if;

  select * into v_ed from champions_league_editions where id = p_edition_id for update;
  if v_ed.id is null then raise exception 'edition not found'; end if;
  if v_ed.status <> 'completed' then raise exception 'this edition is not finished yet'; end if;
  if v_ed.prizes_paid_at is not null then raise exception 'prizes already paid for this edition'; end if;

  v_org := coalesce(p_organizer_user_id, v_ed.organizer_user_id);
  if v_org is null then raise exception 'choose who receives the organizer share'; end if;

  if v_ed.pool_balance <= 0 or v_ed.champion_user_id is null then
    update champions_league_editions set prizes_paid_at = now(), organizer_user_id = v_org where id = p_edition_id returning * into v_ed;
    return v_ed;
  end if;

  v_pool := v_ed.pool_balance;
  select coalesce(max(entry_fee_goats), 0) into v_max
  from champions_league_group_memberships where edition_id = p_edition_id and status <> 'refunded';
  select coalesce(entry_fee_goats, 0) into v_e1 from champions_league_group_memberships
  where edition_id = p_edition_id and user_id = v_ed.champion_user_id;
  select coalesce(entry_fee_goats, 0) into v_e2 from champions_league_group_memberships
  where edition_id = p_edition_id and user_id = v_ed.runner_up_user_id;

  v_org_cut := floor(v_pool * 0.15)::bigint;
  v_winners := v_pool - v_org_cut;

  if v_ed.runner_up_user_id is null then
    v_p1 := v_winners; v_p2 := 0;
  else
    if v_max > 0 then
      v_w1 := 0.60 * v_e1::numeric / v_max;
      v_w2 := 0.25 * v_e2::numeric / v_max;
    else
      v_w1 := 0.60; v_w2 := 0.25;
    end if;
    if v_w1 + v_w2 <= 0 then v_w1 := 0.60; v_w2 := 0.25; end if;
    v_p1 := floor(v_winners * v_w1 / (v_w1 + v_w2))::bigint;
    v_p2 := v_winners - v_p1;
  end if;

  if v_p1 > 0 then
    perform _cash_ladder_goats_credit_internal(v_ed.champion_user_id, v_p1, 'champions_prize_1st', null, 'champions_league_edition', p_edition_id::text);
    insert into champions_league_pool_transactions (edition_id, user_id, amount, balance_after, reason)
    values (p_edition_id, v_ed.champion_user_id, -v_p1, v_pool - v_p1, 'prize_1st');
  end if;
  if v_p2 > 0 then
    perform _cash_ladder_goats_credit_internal(v_ed.runner_up_user_id, v_p2, 'champions_prize_2nd', null, 'champions_league_edition', p_edition_id::text);
    insert into champions_league_pool_transactions (edition_id, user_id, amount, balance_after, reason)
    values (p_edition_id, v_ed.runner_up_user_id, -v_p2, v_pool - v_p1 - v_p2, 'prize_2nd');
  end if;
  if v_org_cut > 0 then
    perform _cash_ladder_goats_credit_internal(v_org, v_org_cut, 'champions_prize_organizer', null, 'champions_league_edition', p_edition_id::text);
    insert into champions_league_pool_transactions (edition_id, user_id, amount, balance_after, reason)
    values (p_edition_id, v_org, -v_org_cut, v_pool - v_p1 - v_p2 - v_org_cut, 'prize_organizer');
  end if;

  update champions_league_editions
  set pool_balance = v_pool - v_p1 - v_p2 - v_org_cut, prizes_paid_at = now(), organizer_user_id = v_org
  where id = p_edition_id returning * into v_ed;

  return v_ed;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_open_champions_league_edition()
 RETURNS champions_league_editions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_id uuid;
  v_row champions_league_editions%rowtype;
begin
  if v_admin is null or not exists (select 1 from admins a where a.user_id = v_admin) then
    raise exception 'admin_open_champions_league_edition: admin only';
  end if;
  if exists (select 1 from champions_league_editions where status = 'open') then
    raise exception 'admin_open_champions_league_edition: an edition is already open for entry';
  end if;
  v_id := _champions_league_create_edition_internal();
  select * into v_row from champions_league_editions where id = v_id;
  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.join_champions_league_from_balance(p_entry_goats bigint)
 RETURNS champions_league_group_memberships
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_edition uuid;
  v_balance bigint;
  v_row champions_league_group_memberships%rowtype;
begin
  if v_uid is null then raise exception 'join_champions_league_from_balance: must be signed in'; end if;
  v_edition := _champions_league_open_edition_id();
  if v_edition is null then
    raise exception 'join_champions_league_from_balance: entries are closed right now - the next edition opens on the 5th at 17:00';
  end if;
  if exists (select 1 from champions_league_group_memberships m where m.edition_id = v_edition and m.user_id = v_uid) then
    raise exception 'join_champions_league_from_balance: you are already in this edition';
  end if;
  if p_entry_goats is null or p_entry_goats < 19 then
    raise exception 'join_champions_league_from_balance: the minimum entry is 19G';
  end if;
  select balance into v_balance from cash_ladder_goats_wallet where user_id = v_uid;
  if coalesce(v_balance, 0) < p_entry_goats then
    raise exception 'join_champions_league_from_balance: not enough Goats in your wallet';
  end if;

  perform _cash_ladder_goats_debit_internal(v_uid, p_entry_goats, 'entry_fee', null, 'champions_league_edition', v_edition::text);
  select * into v_row from _champions_league_apply_paid_entry(v_uid, p_entry_goats, 'champions_league_wallet', null);
  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.respond_to_champions_league_result(p_submission_id uuid, p_accept boolean)
 RETURNS champions_league_fixture_result_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_sub champions_league_fixture_result_submissions%rowtype;
  v_home uuid;
  v_away uuid;
begin
  if v_uid is null then raise exception 'respond_to_champions_league_result: must be signed in'; end if;

  select * into v_sub from champions_league_fixture_result_submissions where id = p_submission_id for update;
  if v_sub.id is null then raise exception 'respond_to_champions_league_result: not found'; end if;
  if v_sub.status <> 'pending' then raise exception 'respond_to_champions_league_result: already resolved'; end if;

  if v_sub.fixture_id is not null then
    select home_user_id, away_user_id into v_home, v_away from champions_league_group_fixtures where id = v_sub.fixture_id;
  else
    select home_user_id, away_user_id into v_home, v_away from champions_league_knockout_legs where id = v_sub.knockout_leg_id;
  end if;

  if v_uid not in (v_home, v_away) then raise exception 'respond_to_champions_league_result: not a player in this match'; end if;
  if v_uid = v_sub.submitted_by then
    raise exception 'respond_to_champions_league_result: you cannot confirm your own result - waiting on your opponent';
  end if;

  if p_accept then
    return _champions_league_apply_submission_internal(p_submission_id, v_uid);
  end if;

  update champions_league_fixture_result_submissions
  set status = 'rejected', reviewed_by = v_uid, reviewed_at = now()
  where id = p_submission_id returning * into v_sub;
  return v_sub;
end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_champions_league_result(p_kind text, p_match_id uuid, p_home_score integer, p_away_score integer, p_proof_url text DEFAULT NULL::text)
 RETURNS champions_league_fixture_result_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_admin boolean;
  v_home uuid;
  v_away uuid;
  v_status text;
  v_ed_status text;
  v_row champions_league_fixture_result_submissions%rowtype;
begin
  if v_uid is null then raise exception 'submit_champions_league_result: must be signed in'; end if;
  if p_home_score is null or p_away_score is null or p_home_score < 0 or p_away_score < 0 then
    raise exception 'submit_champions_league_result: scores must be non-negative';
  end if;
  v_is_admin := exists (select 1 from admins a where a.user_id = v_uid);

  if p_kind = 'group' then
    select f.home_user_id, f.away_user_id, f.status, e.status
    into v_home, v_away, v_status, v_ed_status
    from champions_league_group_fixtures f
    join champions_league_groups g on g.id = f.group_id
    join champions_league_editions e on e.id = g.edition_id
    where f.id = p_match_id for update of f;
    if v_home is null then raise exception 'submit_champions_league_result: match not found'; end if;
    if v_ed_status not in ('open', 'group_stage') then raise exception 'submit_champions_league_result: the group stage is over'; end if;
  elsif p_kind = 'knockout' then
    select l.home_user_id, l.away_user_id, l.status, e.status
    into v_home, v_away, v_status, v_ed_status
    from champions_league_knockout_legs l
    join champions_league_knockout_ties t on t.id = l.tie_id
    join champions_league_editions e on e.id = t.edition_id
    where l.id = p_match_id for update of l;
    if v_home is null then raise exception 'submit_champions_league_result: match not found'; end if;
    if v_ed_status <> 'knockout_stage' then raise exception 'submit_champions_league_result: knockout stage is not running'; end if;
  else
    raise exception 'submit_champions_league_result: kind must be group or knockout';
  end if;

  if v_status <> 'pending' then raise exception 'submit_champions_league_result: match is not pending'; end if;
  if not v_is_admin and v_uid not in (v_home, v_away) then
    raise exception 'submit_champions_league_result: not a player in this match';
  end if;

  if exists (
    select 1 from champions_league_fixture_result_submissions s
    where s.status = 'pending'
      and ((p_kind = 'group' and s.fixture_id = p_match_id) or (p_kind = 'knockout' and s.knockout_leg_id = p_match_id))
  ) then
    raise exception 'submit_champions_league_result: a result is already awaiting confirmation';
  end if;

  insert into champions_league_fixture_result_submissions (fixture_id, knockout_leg_id, submitted_by, home_score, away_score, proof_url)
  values (case when p_kind = 'group' then p_match_id end, case when p_kind = 'knockout' then p_match_id end,
          v_uid, p_home_score, p_away_score, p_proof_url)
  returning * into v_row;

  return v_row;
end;
$function$;

-- Who may call what (same as live): the underscore helpers are for other
-- database functions only; players and admins get the rest when signed in.
do $$
declare s text;
begin
  for s in
    select p.oid::regprocedure::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' and p.proname like '%champions\_league%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', s);
  end loop;
end
$$;
grant execute on function public.admin_approve_champions_league_result(uuid) to authenticated;
grant execute on function public.admin_finalize_champions_league_edition(uuid, uuid) to authenticated;
grant execute on function public.admin_open_champions_league_edition() to authenticated;
grant execute on function public.join_champions_league_from_balance(bigint) to authenticated;
grant execute on function public.respond_to_champions_league_result(uuid, boolean) to authenticated;
grant execute on function public.submit_champions_league_result(text, uuid, integer, integer, text) to authenticated;

-- Schedules (same as live). Skipped quietly where the scheduler is not installed.
do $$
begin
  if to_regclass('cron.job') is not null then
    perform cron.schedule('champions-league-open', '0 15 5 * *', 'select _champions_league_open_new_internal();');
    perform cron.schedule('champions-league-sweep', '*/10 * * * *', 'select _champions_league_sweep_internal();');
  end if;
end
$$;
