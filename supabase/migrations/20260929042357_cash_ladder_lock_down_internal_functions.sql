-- Catch-up file: records in the repo the lockdown already applied live
-- (live version 20260929042357). Safe to re-run, and safe on a fresh test
-- database: each function is only locked if it exists at this point in the
-- migration order, so the automatic database test cannot fail on a missing one.

do $$
declare
  sig text;
  sigs text[] := array[
    'public._cash_ladder_apply_paid_entry(uuid, bigint, text, text, text, text)',
    'public._cash_ladder_approve_goats_topup_internal(uuid, uuid)',
    'public._cash_ladder_check_and_start_season_internal(uuid, integer)',
    'public._cash_ladder_current_max_tier_internal()',
    'public._cash_ladder_early_bonus_for_tier(integer)',
    'public._cash_ladder_entry_fee_for_tier(integer)',
    'public._cash_ladder_goats_credit_internal(uuid, bigint, text, text, text, text)',
    'public._cash_ladder_goats_debit_internal(uuid, bigint, text, text, text, text)',
    'public._cash_ladder_match_reward_for_tier(integer)',
    'public._cash_ladder_pool_credit(bigint, text, uuid, text, text)',
    'public._cash_ladder_pool_debit(bigint, text, uuid, text, text)',
    'public._cash_ladder_pool_reward_debit(bigint, text, uuid, text, text)',
    'public._cash_ladder_resolve_season_end_internal(uuid)',
    'public._cash_ladder_settle_week_fees_internal(integer)',
    'public._cash_ladder_streak_bonus_for_tier(integer, integer)',
    'public._cash_ladder_target_league_and_week()'
  ];
begin
  foreach sig in array sigs loop
    if to_regprocedure(sig) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', sig);
    end if;
  end loop;
end
$$;
