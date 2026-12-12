-- Rewards: loyalty points + store credit.
--
--  * Points: earned on the cash a customer actually pays (not delivery, not
--    what a gift card / credit / points covered) once an order is paid; given
--    back to the ledger as a reversal if the order is later rejected, cancelled
--    or refunded. Redeemed at checkout as a rand discount.
--  * Store credit: a rand balance on the customer's account, added by the
--    shop (returns, goodwill, gifts) and spent at checkout.
--  * Both are append-only ledgers; balances are the sum. Shoppers can read only
--    their own rows and can never write; every change goes through the
--    functions below. The whole feature is OFF until the owner switches it on.
--  * Money-style rules mirror gift cards: taken in the same transaction as the
--    order, put back when the order is rejected/cancelled/refunded, taken again
--    if it is re-opened.

create table if not exists public.shop_loyalty_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  points_per_r100 int not null default 10 check (points_per_r100 between 0 and 1000),
  rand_per_100_points numeric(10,2) not null default 10 check (rand_per_100_points > 0 and rand_per_100_points <= 10000),
  min_redeem_points int not null default 100 check (min_redeem_points >= 1),
  max_redeem_percent int not null default 50 check (max_redeem_percent between 1 and 100)
);
insert into public.shop_loyalty_settings (id) values (true) on conflict do nothing;
alter table public.shop_loyalty_settings enable row level security;
drop policy if exists "loyalty settings read" on public.shop_loyalty_settings;
create policy "loyalty settings read" on public.shop_loyalty_settings for select using (true);
grant select on public.shop_loyalty_settings to anon, authenticated;

create table if not exists public.shop_points_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  delta int not null check (delta <> 0),
  reason text not null check (reason in ('earned', 'redeemed', 'restored', 'reversed', 'adjusted')),
  order_id uuid references public.shop_orders(id) on delete set null,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists shop_points_ledger_user_idx on public.shop_points_ledger (user_id, created_at desc);

create table if not exists public.shop_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  delta numeric(10,2) not null check (delta <> 0),
  reason text not null check (reason in ('issued', 'spent', 'refunded', 'adjusted')),
  order_id uuid references public.shop_orders(id) on delete set null,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists shop_credit_ledger_user_idx on public.shop_credit_ledger (user_id, created_at desc);

alter table public.shop_points_ledger enable row level security;
alter table public.shop_credit_ledger enable row level security;
drop policy if exists "points own read" on public.shop_points_ledger;
create policy "points own read" on public.shop_points_ledger for select using (user_id = auth.uid() or public.is_shop_admin());
drop policy if exists "credit own read" on public.shop_credit_ledger;
create policy "credit own read" on public.shop_credit_ledger for select using (user_id = auth.uid() or public.is_shop_admin());
revoke all on public.shop_points_ledger, public.shop_credit_ledger from anon;
revoke all on public.shop_points_ledger, public.shop_credit_ledger from authenticated;
grant select on public.shop_points_ledger, public.shop_credit_ledger to authenticated;

alter table public.shop_orders
  add column if not exists credit_amount numeric(10,2) not null default 0,
  add column if not exists points_redeemed int not null default 0,
  add column if not exists points_amount numeric(10,2) not null default 0,
  add column if not exists points_earned int not null default 0;

-- ── balances ───────────────────────────────────────────────────────────
create or replace function public.shop_points_balance(p_user uuid)
returns int language sql stable security definer set search_path = public as
$$ select coalesce(sum(delta), 0)::int from public.shop_points_ledger where user_id = p_user $$;
revoke all on function public.shop_points_balance(uuid) from public, anon, authenticated;

create or replace function public.shop_credit_balance(p_user uuid)
returns numeric language sql stable security definer set search_path = public as
$$ select coalesce(sum(delta), 0)::numeric(10,2) from public.shop_credit_ledger where user_id = p_user $$;
revoke all on function public.shop_credit_balance(uuid) from public, anon, authenticated;

-- ── earning / reversing points for one order (internal) ────────────────
create or replace function public.shop_award_points(p_order_id uuid)
returns int language plpgsql security definer set search_path = public as
$$
declare
  s public.shop_loyalty_settings;
  o public.shop_orders;
  v_cash numeric;
  v_pts int;
begin
  select * into s from public.shop_loyalty_settings where id;
  if not found or not s.enabled then return 0; end if;
  select * into o from public.shop_orders where id = p_order_id for update;
  if not found or o.user_id is null or o.points_earned > 0 then return 0; end if;
  v_cash := o.subtotal - o.discount_amount - o.gift_card_amount - o.credit_amount - o.points_amount;
  if v_cash <= 0 then return 0; end if;
  v_pts := floor(v_cash / 100 * s.points_per_r100)::int;
  if v_pts <= 0 then return 0; end if;
  insert into public.shop_points_ledger (user_id, delta, reason, order_id) values (o.user_id, v_pts, 'earned', o.id);
  update public.shop_orders set points_earned = v_pts where id = o.id;
  return v_pts;
end;
$$;
revoke all on function public.shop_award_points(uuid) from public, anon, authenticated;

create or replace function public.shop_reverse_points(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as
$$
declare o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order_id for update;
  if not found or o.user_id is null or o.points_earned <= 0 then return; end if;
  insert into public.shop_points_ledger (user_id, delta, reason, order_id) values (o.user_id, -o.points_earned, 'reversed', o.id);
  update public.shop_orders set points_earned = 0 where id = o.id;
end;
$$;
revoke all on function public.shop_reverse_points(uuid) from public, anon, authenticated;

-- ── what the shopper sees ──────────────────────────────────────────────
create or replace function public.shop_my_rewards()
returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare
  s public.shop_loyalty_settings;
  v_uid uuid := auth.uid();
begin
  select * into s from public.shop_loyalty_settings where id;
  if v_uid is null then
    return jsonb_build_object('signed_in', false, 'enabled', coalesce(s.enabled, false));
  end if;
  return jsonb_build_object(
    'signed_in', true,
    'enabled', s.enabled,
    'points', public.shop_points_balance(v_uid),
    'credit', greatest(0, public.shop_credit_balance(v_uid)),
    'points_per_r100', s.points_per_r100,
    'rand_per_100_points', s.rand_per_100_points,
    'min_redeem_points', s.min_redeem_points,
    'max_redeem_percent', s.max_redeem_percent,
    'history', coalesce((
      select jsonb_agg(x.h order by x.ts desc) from (
        select * from (
          select jsonb_build_object('kind', 'points', 'delta', l.delta, 'reason', l.reason, 'note', l.note, 'at', l.created_at) h, l.created_at ts
            from public.shop_points_ledger l where l.user_id = v_uid
          union all
          select jsonb_build_object('kind', 'credit', 'delta', l.delta, 'reason', l.reason, 'note', l.note, 'at', l.created_at), l.created_at
            from public.shop_credit_ledger l where l.user_id = v_uid
        ) u order by ts desc limit 60
      ) x), '[]'::jsonb));
end;
$$;
revoke all on function public.shop_my_rewards() from public, anon;
grant execute on function public.shop_my_rewards() to anon, authenticated;

-- ── admin tools ────────────────────────────────────────────────────────
create or replace function public.admin_save_loyalty_settings(p_enabled boolean, p_points_per_r100 int, p_rand_per_100_points numeric, p_min_redeem_points int, p_max_redeem_percent int)
returns void language plpgsql security definer set search_path = public as
$$
begin
  if not public.is_shop_admin() then raise exception 'Only a shop admin can change rewards settings.' using errcode = '42501'; end if;
  update public.shop_loyalty_settings set enabled = coalesce(p_enabled, false), points_per_r100 = p_points_per_r100,
    rand_per_100_points = p_rand_per_100_points, min_redeem_points = p_min_redeem_points, max_redeem_percent = p_max_redeem_percent where id;
  perform public.shop_log('rewards.settings', null, jsonb_build_object('enabled', p_enabled, 'points_per_r100', p_points_per_r100, 'rand_per_100_points', p_rand_per_100_points));
end;
$$;
revoke all on function public.admin_save_loyalty_settings(boolean, int, numeric, int, int) from public, anon;
grant execute on function public.admin_save_loyalty_settings(boolean, int, numeric, int, int) to authenticated;

create or replace function public.admin_find_shop_customer(p_email text)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare u record; v_e text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.is_shop_admin() then raise exception 'Only a shop admin can look up customers.' using errcode = '42501'; end if;
  if length(v_e) < 3 then raise exception 'Enter the customer''s email address.' using errcode = '22023'; end if;
  select id, email into u from auth.users where lower(email) = v_e limit 1;
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'user_id', u.id, 'email', u.email,
    'points', public.shop_points_balance(u.id), 'credit', public.shop_credit_balance(u.id));
end;
$$;
revoke all on function public.admin_find_shop_customer(text) from public, anon;
grant execute on function public.admin_find_shop_customer(text) to authenticated;

create or replace function public.admin_adjust_shop_credit(p_user uuid, p_amount numeric, p_note text default null)
returns numeric language plpgsql security definer set search_path = public as
$$
declare v_bal numeric;
begin
  if not public.is_shop_admin() then raise exception 'Only a shop admin can change store credit.' using errcode = '42501'; end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 50000 then raise exception 'Enter an amount (not zero) up to R50 000.' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'Customer not found.' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  v_bal := public.shop_credit_balance(p_user);
  if v_bal + p_amount < 0 then raise exception 'That would take the balance below zero (it is R%).', v_bal using errcode = '22023'; end if;
  insert into public.shop_credit_ledger (user_id, delta, reason, note, created_by)
  values (p_user, round(p_amount, 2), case when p_amount > 0 then 'issued' else 'adjusted' end, nullif(btrim(coalesce(p_note, '')), ''), auth.uid());
  perform public.shop_log('credit.adjusted', p_user::text, jsonb_build_object('amount', p_amount));
  return v_bal + round(p_amount, 2);
end;
$$;
revoke all on function public.admin_adjust_shop_credit(uuid, numeric, text) from public, anon;
grant execute on function public.admin_adjust_shop_credit(uuid, numeric, text) to authenticated;

create or replace function public.admin_adjust_shop_points(p_user uuid, p_points int, p_note text default null)
returns int language plpgsql security definer set search_path = public as
$$
declare v_bal int;
begin
  if not public.is_shop_admin() then raise exception 'Only a shop admin can change points.' using errcode = '42501'; end if;
  if p_points is null or p_points = 0 or abs(p_points) > 1000000 then raise exception 'Enter a number of points (not zero).' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'Customer not found.' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  v_bal := public.shop_points_balance(p_user);
  if v_bal + p_points < 0 then raise exception 'That would take the points below zero (they have %).', v_bal using errcode = '22023'; end if;
  insert into public.shop_points_ledger (user_id, delta, reason, note, created_by)
  values (p_user, p_points, 'adjusted', nullif(btrim(coalesce(p_note, '')), ''), auth.uid());
  perform public.shop_log('points.adjusted', p_user::text, jsonb_build_object('points', p_points));
  return v_bal + p_points;
end;
$$;
revoke all on function public.admin_adjust_shop_points(uuid, int, text) from public, anon;
grant execute on function public.admin_adjust_shop_points(uuid, int, text) to authenticated;

-- ── checkout / status / lookup: patch the existing functions ───────────
do $patch$
declare
  v text;
  v_old text;
begin
  -- place_shop_order: p_use_credit, p_use_points
  v := pg_get_functiondef('public.place_shop_order(jsonb,text,text,text,text,text,text,jsonb,text,text)'::regprocedure);

  v_old := 'p_gift_code text DEFAULT NULL::text)';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 1 failed'; end if;
  v := replace(v, v_old, 'p_gift_code text DEFAULT NULL::text, p_use_credit boolean DEFAULT false, p_use_points integer DEFAULT 0)');

  v_old := E'  v_due numeric;\n';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 2 failed'; end if;
  v := replace(v, v_old, v_old || E'  v_rs public.shop_loyalty_settings;\n  v_rem numeric;\n  v_pts int := 0;\n  v_ptsamt numeric := 0;\n  v_cap numeric;\n  v_credit numeric := 0;\n');

  v_old := E'  v_due := v_total - v_discount + v_fee - v_gift;\n';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 3 failed'; end if;
  v := replace(v, v_old, E'  v_rem := v_total - v_discount + v_fee - v_gift;\n'
    || E'  if (coalesce(p_use_points, 0) > 0 or coalesce(p_use_credit, false)) and auth.uid() is null then\n'
    || E'    raise exception ''Sign in to use points or store credit.'' using errcode = ''P0001'';\n  end if;\n'
    || E'  if coalesce(p_use_points, 0) > 0 or coalesce(p_use_credit, false) then\n'
    || E'    perform pg_advisory_xact_lock(hashtext(auth.uid()::text));\n  end if;\n'
    || E'  if coalesce(p_use_points, 0) > 0 then\n'
    || E'    select * into v_rs from public.shop_loyalty_settings where id;\n'
    || E'    if not found or not v_rs.enabled then raise exception ''Points are not switched on.'' using errcode = ''P0001''; end if;\n'
    || E'    if p_use_points > public.shop_points_balance(auth.uid()) then raise exception ''You do not have that many points.'' using errcode = ''P0001''; end if;\n'
    || E'    v_cap := floor(v_rem * v_rs.max_redeem_percent / 100 * 100) / 100;\n'
    || E'    v_pts := least(p_use_points, floor(v_cap / v_rs.rand_per_100_points * 100)::int);\n'
    || E'    if v_pts < v_rs.min_redeem_points then raise exception ''You need at least % points to redeem (and an order big enough to use them).'', v_rs.min_redeem_points using errcode = ''P0001''; end if;\n'
    || E'    v_ptsamt := round(v_pts * v_rs.rand_per_100_points / 100, 2);\n'
    || E'    if v_ptsamt > v_rem then v_ptsamt := v_rem; end if;\n'
    || E'    v_rem := v_rem - v_ptsamt;\n  end if;\n'
    || E'  if coalesce(p_use_credit, false) then\n'
    || E'    v_credit := greatest(0, least(public.shop_credit_balance(auth.uid()), v_rem));\n'
    || E'    v_rem := v_rem - v_credit;\n  end if;\n'
    || E'  v_due := v_rem;\n');

  v_old := E'discount_code, discount_amount, gift_card_id, gift_card_code, gift_card_amount\n  ) values (';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 4 failed'; end if;
  v := replace(v, v_old, E'discount_code, discount_amount, gift_card_id, gift_card_code, gift_card_amount,\n    credit_amount, points_redeemed, points_amount\n  ) values (');

  v_old := E'v_card.code else null end, v_gift\n  ) returning * into v_order;';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 5 failed'; end if;
  v := replace(v, v_old, E'v_card.code else null end, v_gift,\n    v_credit, v_pts, v_ptsamt\n  ) returning * into v_order;');

  v_old := E'  for v_line in select * from jsonb_array_elements(v_lines) loop';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 6 failed'; end if;
  v := replace(v, v_old, E'  if v_credit > 0 then\n    insert into public.shop_credit_ledger (user_id, delta, reason, order_id) values (auth.uid(), -v_credit, ''spent'', v_order.id);\n  end if;\n'
    || E'  if v_pts > 0 then\n    insert into public.shop_points_ledger (user_id, delta, reason, order_id) values (auth.uid(), -v_pts, ''redeemed'', v_order.id);\n  end if;\n'
    || E'  if v_order.status = ''paid'' then\n    perform public.shop_award_points(v_order.id);\n  end if;\n' || v_old);

  v_old := E'    ''amount_due'', v_order.subtotal - v_order.discount_amount + v_order.delivery_fee - v_order.gift_card_amount,';
  if position(v_old in v) = 0 then raise exception 'place_shop_order rewards patch 7 failed'; end if;
  v := replace(v, v_old, E'    ''credit'', v_order.credit_amount,\n    ''points_discount'', v_order.points_amount,\n    ''amount_due'', v_order.subtotal - v_order.discount_amount + v_order.delivery_fee - v_order.gift_card_amount - v_order.credit_amount - v_order.points_amount,');

  execute v;
  drop function public.place_shop_order(jsonb, text, text, text, text, text, text, jsonb, text, text);
  grant execute on function public.place_shop_order(jsonb, text, text, text, text, text, text, jsonb, text, text, boolean, integer) to anon, authenticated;

  -- admin_set_shop_order_status: give back / take again, earn / reverse points
  v := pg_get_functiondef('public.admin_set_shop_order_status(uuid,text)'::regprocedure);

  v_old := E'values (v_order.gift_card_id, v_order.id, v_order.gift_card_amount, ''refunded'');\n    end if;';
  if position(v_old in v) = 0 then raise exception 'admin_set_shop_order_status rewards patch 1 failed'; end if;
  v := replace(v, v_old, v_old || E'\n    if v_order.credit_amount > 0 and v_order.user_id is not null then\n      insert into public.shop_credit_ledger (user_id, delta, reason, order_id) values (v_order.user_id, v_order.credit_amount, ''refunded'', v_order.id);\n    end if;\n    if v_order.points_redeemed > 0 and v_order.user_id is not null then\n      insert into public.shop_points_ledger (user_id, delta, reason, order_id) values (v_order.user_id, v_order.points_redeemed, ''restored'', v_order.id);\n    end if;');

  v_old := E'-v_order.gift_card_amount, ''redeemed'');\n    end if;';
  if position(v_old in v) = 0 then raise exception 'admin_set_shop_order_status rewards patch 2 failed'; end if;
  v := replace(v, v_old, v_old || E'\n    if v_order.credit_amount > 0 and v_order.user_id is not null then\n      insert into public.shop_credit_ledger (user_id, delta, reason, order_id) values (v_order.user_id, -v_order.credit_amount, ''spent'', v_order.id);\n    end if;\n    if v_order.points_redeemed > 0 and v_order.user_id is not null then\n      insert into public.shop_points_ledger (user_id, delta, reason, order_id) values (v_order.user_id, -v_order.points_redeemed, ''redeemed'', v_order.id);\n    end if;');

  v_old := E'  update public.shop_orders\n  set status = p_status,';
  if position(v_old in v) = 0 then raise exception 'admin_set_shop_order_status rewards patch 3 failed'; end if;
  v := replace(v, v_old, E'  if p_status = any (v_restock) then\n    perform public.shop_reverse_points(p_order_id);\n  elsif p_status in (''paid'', ''packed'', ''shipped'', ''delivered'', ''fulfilled'') then\n    perform public.shop_award_points(p_order_id);\n  end if;\n' || v_old);
  execute v;

  -- lookup_shop_order: show what was applied
  v := pg_get_functiondef('public.lookup_shop_order(text,text)'::regprocedure);
  v_old := '''gift_card_amount'', v_order.gift_card_amount,';
  if position(v_old in v) = 0 then raise exception 'lookup_shop_order rewards patch 1 failed'; end if;
  v := replace(v, v_old, v_old || E'\n    ''credit_amount'', v_order.credit_amount,\n    ''points_amount'', v_order.points_amount,');
  execute v;
end
$patch$;
