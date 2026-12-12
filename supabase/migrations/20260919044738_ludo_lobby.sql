-- Catch-up file: the first Ludo lobby (quick-match seats of 4) is live as
-- version 20260919044738 but was never saved in the repo. Safe to re-run.

create table if not exists ludo_lobbies (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'open' check (status in ('open', 'ready')),
  created_at timestamptz not null default now(),
  filled_at timestamptz,
  next_lobby_id uuid references ludo_lobbies(id)
);

create table if not exists ludo_lobby_players (
  id uuid primary key default gen_random_uuid(),
  lobby_id uuid not null references ludo_lobbies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  phone text,
  color text not null check (color in ('red', 'green', 'yellow', 'blue')),
  joined_at timestamptz not null default now(),
  unique (lobby_id, user_id),
  unique (lobby_id, color)
);

create index if not exists idx_ludo_lobbies_status on ludo_lobbies (status);
create index if not exists idx_ludo_lobby_players_lobby on ludo_lobby_players (lobby_id);

alter table ludo_lobbies enable row level security;
alter table ludo_lobby_players enable row level security;

drop policy if exists "ludo_lobbies readable by all signed-in users" on ludo_lobbies;
create policy "ludo_lobbies readable by all signed-in users"
  on ludo_lobbies for select
  using (auth.role() = 'authenticated');

drop policy if exists "ludo_lobby_players readable by all signed-in users" on ludo_lobby_players;
create policy "ludo_lobby_players readable by all signed-in users"
  on ludo_lobby_players for select
  using (auth.role() = 'authenticated');

create or replace function join_ludo_lobby()
returns ludo_lobbies
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lobby ludo_lobbies;
  v_next_lobby ludo_lobbies;
  v_player_count int;
  v_already_seated boolean;
  v_display_name text;
  v_phone text;
  v_color text;
begin
  loop
    select * into v_lobby
    from ludo_lobbies
    where status = 'open'
    order by created_at asc
    limit 1
    for update;

    if v_lobby.id is null then
      insert into ludo_lobbies default values returning * into v_lobby;
      exit;
    end if;

    select exists (
      select 1 from ludo_lobby_players
      where lobby_id = v_lobby.id and user_id = auth.uid()
    ) into v_already_seated;
    if v_already_seated then exit; end if;

    select count(*) into v_player_count
    from ludo_lobby_players
    where lobby_id = v_lobby.id;

    if v_lobby.status <> 'open' or v_player_count >= 4 then
      continue;
    end if;

    exit;
  end loop;

  select coalesce(p.efootball_username, 'Player ' || substr(auth.uid()::text, 1, 6)), p.phone
  into v_display_name, v_phone
  from profiles p
  where p.user_id = auth.uid();

  select c into v_color
  from unnest(array['red', 'green', 'yellow', 'blue']) as c
  where c <> all (
    coalesce(
      (select array_agg(color) from ludo_lobby_players where lobby_id = v_lobby.id),
      array[]::text[]
    )
  )
  limit 1;

  insert into ludo_lobby_players (lobby_id, user_id, display_name, phone, color)
  values (v_lobby.id, auth.uid(), coalesce(v_display_name, 'Player'), v_phone, v_color)
  on conflict (lobby_id, user_id) do nothing;

  select count(*) into v_player_count
  from ludo_lobby_players
  where lobby_id = v_lobby.id;

  if v_player_count >= 4 and v_lobby.status = 'open' then
    insert into ludo_lobbies default values returning * into v_next_lobby;

    update ludo_lobbies
    set status = 'ready', filled_at = now(), next_lobby_id = v_next_lobby.id
    where id = v_lobby.id
    returning * into v_lobby;
  end if;

  return v_lobby;
end;
$$;

grant execute on function join_ludo_lobby() to authenticated;
