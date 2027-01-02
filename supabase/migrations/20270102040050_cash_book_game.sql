-- Money Quest: jars for the Cash Book. Only adds things, so the old app keeps working.
alter table public.cash_book_entries
  add column if not exists cost   numeric(12, 2) not null default 0 check (cost >= 0),
  add column if not exists jar    text not null default '' check (char_length(jar) <= 40),
  add column if not exists family boolean not null default false;

create table if not exists public.cash_book_settings (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null check (octet_length(data::text) <= 8000),
  updated_at timestamptz not null default now()
);

alter table public.cash_book_settings enable row level security;

drop policy if exists cash_book_settings_owner on public.cash_book_settings;
create policy cash_book_settings_owner on public.cash_book_settings
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.cash_book_settings from anon, authenticated;
grant select, insert, update on public.cash_book_settings to authenticated;
