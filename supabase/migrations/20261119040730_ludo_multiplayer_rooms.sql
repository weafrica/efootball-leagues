-- Ludo online multiplayer — step 1 of 2: ROOMS (create, invite, seat, bots).
-- Catch-up file: applied live as version 20261119040730 but never saved in the repo.
-- (Its own header pointed at a 20260957 file that was never saved either.)
-- Safe to re-run.

create table if not exists public.ludo_games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  status text not null default 'waiting'
    check (status in ('waiting', 'playing', 'finished', 'abandoned')),
  host_id uuid not null references auth.users(id),
  is_public boolean not null default false,
  max_players int not null default 4 check (max_players between 2 and 4),
  turn_seconds int not null default 45 check (turn_seconds between 15 and 180),
  seats jsonb not null default '[]'::jsonb,
  player_ids uuid[] not null default '{}',
  state jsonb,
  version int not null default 0,
  turn_deadline timestamptz,
  winner_user_id uuid references auth.users(id),
  winner_color text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint ludo_games_seats_is_array check (jsonb_typeof(seats) = 'array'),
  constraint ludo_games_seats_match_max check (jsonb_array_length(seats) = max_players)
);

create index if not exists idx_ludo_games_status on public.ludo_games (status, created_at desc);
create index if not exists idx_ludo_games_players on public.ludo_games using gin (player_ids);

alter table public.ludo_games enable row level security;

drop policy if exists "ludo_games readable by players or public lobby" on public.ludo_games;
create policy "ludo_games readable by players or public lobby"
  on public.ludo_games
  for select
  to authenticated
  using (auth.uid() = any (player_ids) or (status = 'waiting' and is_public));

revoke all on public.ludo_games from anon;
revoke insert, update, delete, truncate on public.ludo_games from authenticated;
grant select on public.ludo_games to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ludo_games'
  ) then
    alter publication supabase_realtime add table public.ludo_games;
  end if;
end $$;

create or replace function public._ludo_name_for(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(
    nullif((select btrim(efootball_username) from public.profiles where user_id = p_uid limit 1), ''),
    nullif(split_part(btrim(coalesce((select raw_user_meta_data ->> 'full_name' from auth.users where id = p_uid), '')), ' ', 1), ''),
    nullif(split_part(btrim(coalesce((select raw_user_meta_data ->> 'name' from auth.users where id = p_uid), '')), ' ', 1), ''),
    'Player'
  );
$$;

create or replace function public._ludo_new_code()
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_i int;
  v_tries int := 0;
begin
  loop
    v_code := '';
    for v_i in 1..5 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.ludo_games where code = v_code);
    v_tries := v_tries + 1;
    if v_tries > 25 then
      raise exception 'Could not allocate a room code — please try again';
    end if;
  end loop;
  return v_code;
end;
$$;

create or replace function public._ludo_open_seat()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object('kind', 'open', 'user_id', null, 'name', null, 'away', false, 'missed', 0, 'color', null);
$$;

create or replace function public.ludo_create_room(
  p_max_players int default 4,
  p_public boolean default false,
  p_turn_seconds int default 45
)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_seats jsonb;
  v_g public.ludo_games;
  v_i int;
  v_attempt int := 0;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if p_max_players is null or p_max_players not between 2 and 4 then
    raise exception 'A Ludo room seats 2 to 4 players';
  end if;
  if p_turn_seconds is null or p_turn_seconds not between 15 and 180 then
    raise exception 'Turn timer must be between 15 and 180 seconds';
  end if;

  update public.ludo_games
     set status = 'abandoned', finished_at = now(), updated_at = now(), version = version + 1
   where status = 'waiting' and created_at < now() - interval '3 hours';
  delete from public.ludo_games
   where status in ('finished', 'abandoned') and coalesce(finished_at, updated_at) < now() - interval '14 days';

  if (select count(*) from public.ludo_games
       where status in ('waiting', 'playing') and v_uid = any (player_ids)) >= 3 then
    raise exception 'You already have 3 open Ludo games — finish or leave one first';
  end if;

  v_seats := jsonb_build_array(jsonb_build_object(
    'kind', 'human', 'user_id', v_uid, 'name', public._ludo_name_for(v_uid),
    'away', false, 'missed', 0, 'color', null));
  for v_i in 2..p_max_players loop
    v_seats := v_seats || jsonb_build_array(public._ludo_open_seat());
  end loop;

  loop
    begin
      insert into public.ludo_games (code, host_id, is_public, max_players, turn_seconds, seats, player_ids)
      values (public._ludo_new_code(), v_uid, coalesce(p_public, false), p_max_players, p_turn_seconds, v_seats, array[v_uid])
      returning * into v_g;
      exit;
    exception when unique_violation then
      v_attempt := v_attempt + 1;
      if v_attempt >= 5 then raise; end if;
    end;
  end loop;
  return v_g;
end;
$$;

create or replace function public.ludo_peek_room(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_g from public.ludo_games where code = v_code;
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object(
    'found', true,
    'code', v_g.code,
    'status', v_g.status,
    'is_public', v_g.is_public,
    'max_players', v_g.max_players,
    'filled', (select count(*) from jsonb_array_elements(v_g.seats) e where e ->> 'kind' <> 'open'),
    'host_name', (select e ->> 'name' from jsonb_array_elements(v_g.seats) e where (e ->> 'user_id')::uuid = v_g.host_id limit 1),
    'already_in', v_uid = any (v_g.player_ids),
    'joinable', v_g.status = 'waiting'
                and exists (select 1 from jsonb_array_elements(v_g.seats) e where e ->> 'kind' = 'open')
  );
end;
$$;

create or replace function public.ludo_join_room(p_code text)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_idx int;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;

  select * into v_g from public.ludo_games where code = v_code for update;
  if not found then raise exception 'Room not found — check the code'; end if;

  if v_uid = any (v_g.player_ids) then
    if v_g.status = 'playing' then
      update public.ludo_games g
         set seats = (
               select jsonb_agg(
                        case when e ->> 'user_id' = v_uid::text and (e ->> 'away')::boolean
                             then e || jsonb_build_object('kind', 'human', 'away', false, 'missed', 0)
                             else e end
                        order by ord)
                 from jsonb_array_elements(g.seats) with ordinality as s(e, ord)),
             version = g.version + 1, updated_at = now()
       where g.id = v_g.id
       returning * into v_g;
    end if;
    return v_g;
  end if;

  if v_g.status <> 'waiting' then raise exception 'That game has already started'; end if;

  select (ord - 1)::int into v_idx
    from jsonb_array_elements(v_g.seats) with ordinality as s(e, ord)
   where e ->> 'kind' = 'open'
   order by ord limit 1;
  if v_idx is null then raise exception 'That room is full'; end if;

  update public.ludo_games
     set seats = jsonb_set(seats, array[v_idx::text], jsonb_build_object(
           'kind', 'human', 'user_id', v_uid, 'name', public._ludo_name_for(v_uid),
           'away', false, 'missed', 0, 'color', null)),
         player_ids = array_append(player_ids, v_uid),
         version = version + 1, updated_at = now()
   where id = v_g.id
   returning * into v_g;
  return v_g;
end;
$$;

create or replace function public.ludo_leave_room(p_game uuid)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_seats jsonb;
  v_new_host uuid;
  v_humans int;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_g from public.ludo_games where id = p_game for update;
  if not found then raise exception 'Room not found'; end if;
  if not (v_uid = any (v_g.player_ids)) then raise exception 'You are not in that room'; end if;

  if v_g.status = 'waiting' then
    v_seats := (
      select jsonb_agg(
               case when e ->> 'user_id' = v_uid::text then public._ludo_open_seat() else e end
               order by ord)
        from jsonb_array_elements(v_g.seats) with ordinality as s(e, ord));
    v_new_host := v_g.host_id;
    if v_uid = v_g.host_id then
      select (e ->> 'user_id')::uuid into v_new_host
        from jsonb_array_elements(v_seats) with ordinality as s(e, ord)
       where e ->> 'kind' = 'human'
       order by ord limit 1;
    end if;
    select count(*) into v_humans from jsonb_array_elements(v_seats) e where e ->> 'kind' = 'human';

    update public.ludo_games
       set seats = v_seats,
           player_ids = array_remove(player_ids, v_uid),
           host_id = coalesce(v_new_host, host_id),
           status = case when v_humans = 0 then 'abandoned' else status end,
           finished_at = case when v_humans = 0 then now() else finished_at end,
           version = version + 1, updated_at = now()
     where id = v_g.id
     returning * into v_g;
    return v_g;
  end if;

  if v_g.status = 'playing' then
    v_seats := (
      select jsonb_agg(
               case when e ->> 'user_id' = v_uid::text
                    then e || jsonb_build_object('kind', 'bot', 'away', true)
                    else e end
               order by ord)
        from jsonb_array_elements(v_g.seats) with ordinality as s(e, ord));
    select count(*) into v_humans
      from jsonb_array_elements(v_seats) e where e ->> 'kind' = 'human';
    update public.ludo_games
       set seats = v_seats,
           status = case when v_humans = 0 then 'abandoned' else status end,
           finished_at = case when v_humans = 0 then now() else finished_at end,
           version = version + 1, updated_at = now()
     where id = v_g.id
     returning * into v_g;
    return v_g;
  end if;

  return v_g;
end;
$$;

create or replace function public.ludo_set_bot(p_game uuid, p_seat int, p_on boolean)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_kind text;
  v_n int;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_g from public.ludo_games where id = p_game for update;
  if not found then raise exception 'Room not found'; end if;
  if v_g.host_id <> v_uid then raise exception 'Only the host can change the seats'; end if;
  if v_g.status <> 'waiting' then raise exception 'The game has already started'; end if;
  if p_seat is null or p_seat < 0 or p_seat >= v_g.max_players then raise exception 'No such seat'; end if;

  v_kind := v_g.seats -> p_seat ->> 'kind';
  if coalesce(p_on, false) then
    if v_kind <> 'open' then raise exception 'That seat is taken'; end if;
    select count(*) + 1 into v_n from jsonb_array_elements(v_g.seats) e where e ->> 'kind' = 'bot';
    update public.ludo_games
       set seats = jsonb_set(seats, array[p_seat::text], jsonb_build_object(
             'kind', 'bot', 'user_id', null, 'name', 'Bot ' || v_n, 'away', false, 'missed', 0, 'color', null)),
           version = version + 1, updated_at = now()
     where id = v_g.id returning * into v_g;
  else
    if v_kind <> 'bot' then raise exception 'There is no bot in that seat'; end if;
    update public.ludo_games
       set seats = jsonb_set(seats, array[p_seat::text], public._ludo_open_seat()),
           version = version + 1, updated_at = now()
     where id = v_g.id returning * into v_g;
  end if;
  return v_g;
end;
$$;

create or replace function public.ludo_kick(p_game uuid, p_seat int)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_target uuid;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_g from public.ludo_games where id = p_game for update;
  if not found then raise exception 'Room not found'; end if;
  if v_g.host_id <> v_uid then raise exception 'Only the host can remove players'; end if;
  if v_g.status <> 'waiting' then raise exception 'The game has already started'; end if;
  if p_seat is null or p_seat < 0 or p_seat >= v_g.max_players then raise exception 'No such seat'; end if;

  v_target := (v_g.seats -> p_seat ->> 'user_id')::uuid;
  if v_target is null or v_g.seats -> p_seat ->> 'kind' <> 'human' then raise exception 'There is nobody in that seat'; end if;
  if v_target = v_uid then raise exception 'Use Leave to leave your own room'; end if;

  update public.ludo_games
     set seats = jsonb_set(seats, array[p_seat::text], public._ludo_open_seat()),
         player_ids = array_remove(player_ids, v_target),
         version = version + 1, updated_at = now()
   where id = v_g.id returning * into v_g;
  return v_g;
end;
$$;

create or replace function public.ludo_update_room(
  p_game uuid,
  p_public boolean default null,
  p_max_players int default null,
  p_turn_seconds int default null
)
returns public.ludo_games
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.ludo_games;
  v_max int;
  v_turn int;
  v_taken jsonb;
  v_n int;
  v_seats jsonb;
  v_i int;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_g from public.ludo_games where id = p_game for update;
  if not found then raise exception 'Room not found'; end if;
  if v_g.host_id <> v_uid then raise exception 'Only the host can change the room'; end if;
  if v_g.status <> 'waiting' then raise exception 'The game has already started'; end if;

  v_max := coalesce(p_max_players, v_g.max_players);
  v_turn := coalesce(p_turn_seconds, v_g.turn_seconds);
  if v_max not between 2 and 4 then raise exception 'A Ludo room seats 2 to 4 players'; end if;
  if v_turn not between 15 and 180 then raise exception 'Turn timer must be between 15 and 180 seconds'; end if;

  v_seats := v_g.seats;
  if v_max <> v_g.max_players then
    select coalesce(jsonb_agg(e order by ord), '[]'::jsonb), count(*) into v_taken, v_n
      from jsonb_array_elements(v_g.seats) with ordinality as s(e, ord)
     where e ->> 'kind' <> 'open';
    if v_n > v_max then raise exception 'Remove a player or bot first — more are seated than that size allows'; end if;
    v_seats := v_taken;
    for v_i in (v_n + 1)..v_max loop
      v_seats := v_seats || jsonb_build_array(public._ludo_open_seat());
    end loop;
  end if;

  update public.ludo_games
     set is_public = coalesce(p_public, is_public),
         max_players = v_max, turn_seconds = v_turn, seats = v_seats,
         version = version + 1, updated_at = now()
   where id = v_g.id returning * into v_g;
  return v_g;
end;
$$;

revoke all on function public._ludo_name_for(uuid) from public, anon, authenticated;
revoke all on function public._ludo_new_code() from public, anon, authenticated;
revoke all on function public._ludo_open_seat() from public, anon, authenticated;

revoke all on function public.ludo_create_room(int, boolean, int) from public, anon;
revoke all on function public.ludo_peek_room(text) from public, anon;
revoke all on function public.ludo_join_room(text) from public, anon;
revoke all on function public.ludo_leave_room(uuid) from public, anon;
revoke all on function public.ludo_set_bot(uuid, int, boolean) from public, anon;
revoke all on function public.ludo_kick(uuid, int) from public, anon;
revoke all on function public.ludo_update_room(uuid, boolean, int, int) from public, anon;

grant execute on function public.ludo_create_room(int, boolean, int) to authenticated;
grant execute on function public.ludo_peek_room(text) to authenticated;
grant execute on function public.ludo_join_room(text) to authenticated;
grant execute on function public.ludo_leave_room(uuid) to authenticated;
grant execute on function public.ludo_set_bot(uuid, int, boolean) to authenticated;
grant execute on function public.ludo_kick(uuid, int) to authenticated;
grant execute on function public.ludo_update_room(uuid, boolean, int, int) to authenticated;
