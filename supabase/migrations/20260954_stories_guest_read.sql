-- Let signed-out visitors listen to stories from the guest quick actions.
-- Read-only: story list + content are already public-facing (audio lives in
-- public storage buckets). Progress stays per-user and authenticated-only.
--
-- game_stories / game_story_content were created directly in the live database
-- and are not in this migration history, so on a fresh database (CI, local
-- `supabase start`) the tables don't exist yet. Only add the policies when the
-- tables are there, and re-running is safe.
do $$
begin
  if to_regclass('public.game_stories') is not null then
    drop policy if exists "game_stories readable by anon" on public.game_stories;
    create policy "game_stories readable by anon" on public.game_stories
      for select to anon using (true);
  end if;
  if to_regclass('public.game_story_content') is not null then
    drop policy if exists "game_story_content readable by anon" on public.game_story_content;
    create policy "game_story_content readable by anon" on public.game_story_content
      for select to anon using (true);
  end if;
end
$$;
