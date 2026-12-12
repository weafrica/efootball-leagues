-- Catch-up file: these Cash Ladder / Goats wallet helper functions already exist
-- in the live database but were never saved as a migration file, so a fresh
-- database was missing them (the Champions League and the top-up approval need
-- them). Recreates them exactly as live. Changes nothing live; safe to re-run.
--
-- Sorts right after 20260917080000 (the Goats wallet tables) on purpose.

CREATE OR REPLACE FUNCTION public._cash_ladder_current_max_tier_internal()
 RETURNS integer
 LANGUAGE sql
 STABLE
AS $function$
  select coalesce(max(tier), 1) from cash_ladder_leagues where status = 'active';
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_match_reward_for_tier(p_tier integer)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  select (4 + round(0.1 * (_cash_ladder_current_max_tier_internal() - p_tier)))::bigint;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_early_bonus_for_tier(p_tier integer)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  select round(0.25 * _cash_ladder_match_reward_for_tier(p_tier))::bigint;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_entry_fee_for_tier(p_tier integer)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  select case when _cash_ladder_current_max_tier_internal() - p_tier = 0 then 0::bigint
    else round(2 * _cash_ladder_match_reward_for_tier(p_tier))
  end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_streak_bonus_for_tier(p_tier integer, p_streak integer)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  select case when coalesce(p_streak, 0) < 2 then 0
    else round(_cash_ladder_match_reward_for_tier(p_tier) * 0.10)
  end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_goats_credit_internal(p_user_id uuid, p_amount bigint, p_reason text, p_note text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_new_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '_cash_ladder_goats_credit_internal: amount must be positive';
  end if;

  insert into cash_ladder_goats_wallet (user_id, balance)
  values (p_user_id, 0)
  on conflict (user_id) do nothing;

  update cash_ladder_goats_wallet
  set balance = balance + p_amount, updated_at = now()
  where user_id = p_user_id
  returning balance into v_new_balance;

  insert into cash_ladder_goats_transactions (user_id, amount, balance_after, reason, ref_type, ref_id)
  values (p_user_id, p_amount, v_new_balance, p_reason, p_ref_type, p_ref_id);

  return v_new_balance;
end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_goats_debit_internal(p_user_id uuid, p_amount bigint, p_reason text, p_note text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_current_balance bigint;
  v_new_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '_cash_ladder_goats_debit_internal: amount must be positive';
  end if;

  select balance into v_current_balance from cash_ladder_goats_wallet where user_id = p_user_id for update;
  if v_current_balance is null then
    v_current_balance := 0;
  end if;
  if v_current_balance < p_amount then
    raise exception '_cash_ladder_goats_debit_internal: insufficient balance for user % (have %, need %)',
      p_user_id, v_current_balance, p_amount;
  end if;

  insert into cash_ladder_goats_wallet (user_id, balance)
  values (p_user_id, 0)
  on conflict (user_id) do nothing;

  update cash_ladder_goats_wallet
  set balance = balance - p_amount, updated_at = now()
  where user_id = p_user_id
  returning balance into v_new_balance;

  insert into cash_ladder_goats_transactions (user_id, amount, balance_after, reason, ref_type, ref_id)
  values (p_user_id, -p_amount, v_new_balance, p_reason, p_ref_type, p_ref_id);

  return v_new_balance;
end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_pool_credit(p_amount bigint, p_reason text, p_user_id uuid DEFAULT NULL::uuid, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_new_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '_cash_ladder_pool_credit: amount must be positive';
  end if;

  update cash_ladder_pool
  set balance = balance + p_amount, updated_at = now()
  where id = true
  returning balance into v_new_balance;

  insert into cash_ladder_pool_transactions (amount, balance_after, reason, ref_type, ref_id, user_id)
  values (p_amount, v_new_balance, p_reason, p_ref_type, p_ref_id, p_user_id);

  return v_new_balance;
end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_pool_debit(p_amount bigint, p_reason text, p_user_id uuid DEFAULT NULL::uuid, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_current_balance bigint;
  v_new_balance bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '_cash_ladder_pool_debit: amount must be positive';
  end if;

  select balance into v_current_balance from cash_ladder_pool where id = true for update;
  if v_current_balance < p_amount then
    raise exception '_cash_ladder_pool_debit: insufficient pool balance (have %, need %)', v_current_balance, p_amount;
  end if;

  update cash_ladder_pool
  set balance = balance - p_amount, updated_at = now()
  where id = true
  returning balance into v_new_balance;

  insert into cash_ladder_pool_transactions (amount, balance_after, reason, ref_type, ref_id, user_id)
  values (-p_amount, v_new_balance, p_reason, p_ref_type, p_ref_id, p_user_id);

  return v_new_balance;
end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_pool_reward_debit(p_amount bigint, p_reason text, p_user_id uuid DEFAULT NULL::uuid, p_ref_type text DEFAULT NULL::text, p_ref_id text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_current_balance bigint;
  v_escrow_reserve bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '_cash_ladder_pool_reward_debit: amount must be positive';
  end if;

  select balance into v_current_balance from cash_ladder_pool where id = true for update;

  select coalesce(sum(amount), 0) into v_escrow_reserve
  from cash_ladder_bids
  where status = 'pending';

  if v_current_balance - p_amount < v_escrow_reserve then
    raise exception '_cash_ladder_pool_reward_debit: % (%) would drop the real-money pool to % - % = %, below its live bid escrow reserve of % — pool needs topping up',
      p_reason, p_amount, v_current_balance, p_amount, v_current_balance - p_amount, v_escrow_reserve;
  end if;

  return _cash_ladder_pool_debit(p_amount, p_reason, p_user_id, p_ref_type, p_ref_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._cash_ladder_approve_goats_topup_internal(p_topup_id uuid, p_reviewed_by uuid)
 RETURNS cash_ladder_goats_topups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_topup cash_ladder_goats_topups%rowtype;
  v_wallet_balance bigint;
  v_edition uuid;
begin
  select * into v_topup from cash_ladder_goats_topups where id = p_topup_id for update;
  if v_topup.id is null then raise exception '_cash_ladder_approve_goats_topup_internal: topup not found'; end if;
  if v_topup.payment_status <> 'pending_review' then
    raise exception '_cash_ladder_approve_goats_topup_internal: topup already %', v_topup.payment_status;
  end if;

  insert into cash_ladder_goats_wallet (user_id, balance) values (v_topup.user_id, v_topup.total_goats)
  on conflict (user_id) do update
    set balance = cash_ladder_goats_wallet.balance + v_topup.total_goats, updated_at = now()
  returning balance into v_wallet_balance;

  insert into cash_ladder_goats_transactions (user_id, amount, balance_after, reason, ref_type, ref_id)
  values (v_topup.user_id, v_topup.total_goats, v_wallet_balance, 'topup', 'cash_ladder_goats_topups', v_topup.id::text);

  v_edition := _champions_league_open_edition_id();
  if v_edition is not null and not exists (
    select 1 from champions_league_group_memberships m where m.edition_id = v_edition and m.user_id = v_topup.user_id
  ) then
    update cash_ladder_goats_wallet set balance = balance - v_topup.entry_fee_goats, updated_at = now()
    where user_id = v_topup.user_id returning balance into v_wallet_balance;

    insert into cash_ladder_goats_transactions (user_id, amount, balance_after, reason, ref_type, ref_id)
    values (v_topup.user_id, -v_topup.entry_fee_goats, v_wallet_balance, 'entry_fee', 'cash_ladder_goats_topups', v_topup.id::text);

    perform _champions_league_apply_paid_entry(v_topup.user_id, v_topup.entry_fee_goats, 'cash_ladder_goats_topups', v_topup.id::text);
  end if;

  update cash_ladder_goats_topups
  set payment_status = 'approved', admin_reviewed_by = p_reviewed_by, admin_reviewed_at = now()
  where id = p_topup_id returning * into v_topup;

  return v_topup;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_settle_cash_ladder_week(p_week_number integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin_id uuid := auth.uid();
begin
  if v_admin_id is null or not exists (select 1 from admins a where a.user_id = v_admin_id) then
    raise exception 'admin_settle_cash_ladder_week: admin only';
  end if;
  perform _cash_ladder_settle_week_fees_internal(p_week_number);
end;
$function$;

-- Internal helpers: callable only by other database functions (same as live).
revoke all on function public._cash_ladder_current_max_tier_internal() from public, anon, authenticated;
revoke all on function public._cash_ladder_match_reward_for_tier(integer) from public, anon, authenticated;
revoke all on function public._cash_ladder_early_bonus_for_tier(integer) from public, anon, authenticated;
revoke all on function public._cash_ladder_entry_fee_for_tier(integer) from public, anon, authenticated;
revoke all on function public._cash_ladder_streak_bonus_for_tier(integer, integer) from public, anon, authenticated;
revoke all on function public._cash_ladder_goats_credit_internal(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public._cash_ladder_goats_debit_internal(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public._cash_ladder_pool_credit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public._cash_ladder_pool_debit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public._cash_ladder_pool_reward_debit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public._cash_ladder_approve_goats_topup_internal(uuid, uuid) from public, anon, authenticated;
