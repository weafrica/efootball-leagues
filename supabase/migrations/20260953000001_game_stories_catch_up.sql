-- Catch-up file: the story tables already exist in the live database but were
-- never saved as a migration file, so a fresh database (like the automatic
-- test) failed at 20260954_stories_guest_read.sql. Safe to re-run; changes
-- nothing on live. Sorts just before 20260954 on purpose.
-- (The signed-out read rules are added by 20260954, so they are not repeated.)

create table if not exists public.game_stories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  default_title text not null,
  emoji text,
  languages text[] not null default '{}'::text[],
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  series_slug text,
  season integer,
  episode_number integer,
  next_episode_slug text,
  audiobook_path text
);

create table if not exists public.game_story_content (
  story_id uuid not null references public.game_stories(id) on delete cascade,
  language text not null,
  title text not null,
  graph jsonb not null,
  primary key (story_id, language)
);

create table if not exists public.game_story_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  story_id uuid not null references public.game_stories(id) on delete cascade,
  language text not null,
  current_node_id text not null,
  completed boolean not null default false,
  ending_id text,
  updated_at timestamptz not null default now(),
  flags jsonb not null default '{}'::jsonb,
  primary key (user_id, story_id)
);

alter table public.game_stories enable row level security;
alter table public.game_story_content enable row level security;
alter table public.game_story_progress enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='game_stories' and policyname='game_stories readable by authenticated') then
    create policy "game_stories readable by authenticated" on public.game_stories for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='game_story_content' and policyname='game_story_content readable by authenticated') then
    create policy "game_story_content readable by authenticated" on public.game_story_content for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='game_story_progress' and policyname='own progress select') then
    create policy "own progress select" on public.game_story_progress for select to authenticated using (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='game_story_progress' and policyname='own progress insert') then
    create policy "own progress insert" on public.game_story_progress for insert to authenticated with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='game_story_progress' and policyname='own progress update') then
    create policy "own progress update" on public.game_story_progress for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
end
$$;
