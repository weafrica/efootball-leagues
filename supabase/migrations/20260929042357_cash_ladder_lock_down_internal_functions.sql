-- Catch-up file: records in the repo the lockdown already applied live
-- (live version 20260929042357). Safe to re-run: revoking twice changes nothing.
-- Internal Cash Ladder helpers must only be callable by other database
-- functions, never directly by logged-in or logged-out visitors.

revoke execute on function public._cash_ladder_apply_paid_entry(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_approve_goats_topup_internal(uuid, uuid) from public, anon, authenticated;
revoke execute on function public._cash_ladder_check_and_start_season_internal(uuid, integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_current_max_tier_internal() from public, anon, authenticated;
revoke execute on function public._cash_ladder_early_bonus_for_tier(integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_entry_fee_for_tier(integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_goats_credit_internal(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_goats_debit_internal(uuid, bigint, text, text, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_match_reward_for_tier(integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_pool_credit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_pool_debit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_pool_reward_debit(bigint, text, uuid, text, text) from public, anon, authenticated;
revoke execute on function public._cash_ladder_resolve_season_end_internal(uuid) from public, anon, authenticated;
revoke execute on function public._cash_ladder_settle_week_fees_internal(integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_streak_bonus_for_tier(integer, integer) from public, anon, authenticated;
revoke execute on function public._cash_ladder_target_league_and_week() from public, anon, authenticated;
