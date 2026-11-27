-- One saved delivery address per signed-in shopper, used to pre-fill checkout.
create table if not exists public.shop_saved_addresses (
  user_id uuid primary key references auth.users(id) on delete cascade,
  street text not null default '',
  suburb text not null default '',
  city text not null default '',
  province text not null default '',
  postal_code text not null default '',
  phone text,
  updated_at timestamptz not null default now()
);
alter table public.shop_saved_addresses enable row level security;
drop policy if exists "own saved address" on public.shop_saved_addresses;
create policy "own saved address" on public.shop_saved_addresses for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.shop_saved_addresses to authenticated;
revoke all on public.shop_saved_addresses from anon;
