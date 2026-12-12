-- Closes a gap found 2026-12-05: three internal Cash Ladder helpers were still
-- callable by anyone (logged in or not) and have no admin check inside them.
--   _credit_cash_ladder_match_reward_internal  (pays Nets rewards for a match)
--   _admin_approve_cash_ladder_fixture_result_internal (approves a pending result)
--   _generate_cash_ladder_round_robin_fixtures_internal (rebuilds a week's fixtures)
-- The admin_* and player-facing wrappers stay open; they check who is calling.
-- Safe to re-run, and safe on a fresh test database (skips any that don't exist).

do $$
declare
  sig text;
  sigs text[] := array[
    'public._credit_cash_ladder_match_reward_internal(uuid)',
    'public._admin_approve_cash_ladder_fixture_result_internal(uuid, uuid)',
    'public._generate_cash_ladder_round_robin_fixtures_internal(uuid, integer, uuid[], timestamp with time zone, integer)'
  ];
begin
  foreach sig in array sigs loop
    if to_regprocedure(sig) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', sig);
    end if;
  end loop;
end
$$;
