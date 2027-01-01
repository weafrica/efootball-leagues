-- Cash Book: a private money record for each signed-in user.
-- Deleted entries are kept with deleted = true so other devices learn of it.

create table if not exists public.cash_book_entries (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('in', 'out', 'lent', 'got_back', 'borrowed', 'paid_back')),
  amount      numeric(12, 2) not null check (amount > 0),
  person      text not null default '' check (char_length(person) <= 80),
  note        text not null default '' check (char_length(note) <= 200),
  interest    numeric(6, 2) not null default 0 check (interest between 0 and 1000),
  entry_date  date not null,
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now()
);

create index if not exists cash_book_entries_user_idx on public.cash_book_entries (user_id, id);

alter table public.cash_book_entries enable row level security;

-- Only the owner can see or change a row. No admin access on purpose.
drop policy if exists cash_book_entries_owner on public.cash_book_entries;
create policy cash_book_entries_owner on public.cash_book_entries
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.cash_book_entries from anon, authenticated;
grant select, insert, update on public.cash_book_entries to authenticated;
