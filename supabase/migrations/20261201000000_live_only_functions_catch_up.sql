-- Catch-up file: these functions, triggers and one column exist in the live
-- database but were created directly there, so no migration file in the repo
-- had them. They are copied exactly from live. Changes nothing live; safe to re-run.
--   * account tools (approve, reminders, delete, list all accounts)
--   * ladder challenge pause, auto-confirm of stale results, and point snapshots
--   * ladder cup first-contact / pool-contact / second-life response
--   * queued ladder reward payouts

alter table public.ladder_cup_entries add column if not exists first_contact_at timestamp with time zone;

CREATE OR REPLACE FUNCTION public._ladder_settle_queued_reward_payouts_internal()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row record;
  v_settled integer := 0;
begin
  for v_row in
    select * from ladder_reward_payout_queue where status = 'pending' order by queued_at
  loop
    begin
      perform _ladder_pool_reward_debit(v_row.amount, v_row.reason, v_row.user_id, v_row.ref_type, v_row.ref_id);
      perform _nets_credit_internal(v_row.user_id, v_row.amount, v_row.reason, null, v_row.ref_type, v_row.ref_id);
      update ladder_reward_payout_queue set status = 'paid', paid_at = now() where id = v_row.id;
      v_settled := v_settled + 1;
    exception when sqlstate 'LDR01' then
      -- still short — leave it queued, keep trying the rest (a later
      -- row might be smaller and clear even if this one doesn't)
      continue;
    end;
  end loop;
  return v_settled;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_clear_account_reminder(target_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'not authorized';
  end if;
  update public.profiles set wa_reminder_due_at = null where user_id = target_user_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_clear_all_account_reminders()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'not authorized';
  end if;
  update public.profiles set wa_reminder_due_at = null where wa_reminder_due_at is not null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_account(target_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Only platform admins may call this.
  if not exists (select 1 from public.admins a where a.user_id = auth.uid()) then
    raise exception 'Not authorized';
  end if;

  -- Can't delete your own account through this tool — avoids an admin
  -- accidentally locking themselves out with no one left to undo it.
  if target_user_id = auth.uid() then
    raise exception 'Cannot delete your own account here — ask another admin.';
  end if;

  -- Don't allow deleting another admin this way — demote them first
  -- (delete from the `admins` table), then delete the account.
  if exists (select 1 from public.admins a where a.user_id = target_user_id) then
    raise exception 'Cannot delete an admin account — remove their admin access first.';
  end if;

  -- Keep any leagues they created running rather than cascading a delete
  -- through the whole league (which would wipe fixtures/results for
  -- everyone else in it). The league just becomes admin-managed only.
  update public.leagues set created_by = null where created_by = target_user_id;

  -- If they ever reviewed a cash-league payment for someone else, clear
  -- that reference too — the payment decision (approved/rejected) itself
  -- stays on the member row, just without a reviewer attached.
  update public.members set payment_reviewed_by = null where payment_reviewed_by = target_user_id;

  -- Drop their own membership rows across every league. teams/fixtures are
  -- untouched (see note above) — this only removes the link between the
  -- account and a club, not the club's history.
  delete from public.members where user_id = target_user_id;

  -- Their profile (phone number, chosen username for future joins).
  delete from public.profiles where user_id = target_user_id;

  -- The actual login — removes their ability to sign back in. Supabase's
  -- own auth tables (sessions, refresh tokens, identities) clean themselves
  -- up automatically as a result of this.
  delete from auth.users where id = target_user_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_mark_account_reminded(target_user_id uuid, due_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'not authorized';
  end if;
  update public.profiles set wa_reminder_due_at = due_at where user_id = target_user_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_account_approved(target_user_id uuid, is_approved boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
begin
  if not exists (select 1 from admins where admins.user_id = auth.uid()) then
    raise exception 'Only admins can approve accounts';
  end if;
  update profiles set approved = is_approved where user_id = target_user_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ensure_ladder_cup_pool_sighting(p_league_id uuid, p_team_id uuid, p_opponent_team_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into ladder_cup_pool_sightings (league_id, team_id, opponent_team_id)
  values (p_league_id, p_team_id, p_opponent_team_id)
  on conflict (league_id, team_id, opponent_team_id) do nothing;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_all_accounts()
 RETURNS TABLE(user_id uuid, efootball_username text, phone text, email text, created_at timestamp with time zone, wa_reminder_due_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.user_id, p.efootball_username, p.phone, u.email, p.created_at, p.wa_reminder_due_at
  from public.profiles p
  join auth.users u on u.id = p.user_id
  where exists (select 1 from public.admins a where a.user_id = auth.uid())
  order by p.created_at desc;
$function$;

CREATE OR REPLACE FUNCTION public.list_challengeable_members()
 RETURNS TABLE(user_id uuid, username text, avatar_url text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.user_id, p.efootball_username, p.avatar_url
  from profiles p
  where p.user_id <> auth.uid()
  order by p.efootball_username asc;
$function$;

CREATE OR REPLACE FUNCTION public.mark_fixture_contact(p_fixture_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update fixtures
  set contact_made_at = coalesce(contact_made_at, now())
  where id = p_fixture_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.mark_ladder_cup_first_contact(p_league_id uuid, p_team_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update ladder_cup_entries
  set first_contact_at = coalesce(first_contact_at, now())
  where league_id = p_league_id and team_id = p_team_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.mark_ladder_cup_pool_contact(p_league_id uuid, p_team_id uuid, p_opponent_team_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into ladder_cup_pool_sightings (league_id, team_id, opponent_team_id, contacted_at)
  values (p_league_id, p_team_id, p_opponent_team_id, now())
  on conflict (league_id, team_id, opponent_team_id)
  do update set contacted_at = coalesce(ladder_cup_pool_sightings.contacted_at, now());
end;
$function$;

CREATE OR REPLACE FUNCTION public.process_stale_ladder_challenges()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
begin
  -- Rule 1 (accept timeout, was: auto-walkover after 7 days) and Rule 2
  -- (no-result-logged penalty after 7 days) are gone. A missed accept
  -- deadline is now handled by an admin from the app's admin queue
  -- (grant walkover / cancel) instead of resolving itself here.

  -- Rule 3 (anti-stalling): a score was reported but not confirmed for 2 days.
  for r in
    select * from public.challenges
    where is_ladder and status = 'accepted' and result_status = 'pending'
      and result_reported_at < now() - interval '2 days'
  loop
    update public.challenges
      set result_status = 'confirmed', result_confirmed_at = now(), ladder_expiry = 'auto_confirmed'
      where id = r.id;
    -- trg_resolve_ladder_challenge fires off this UPDATE automatically.
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.record_ladder_cup_second_life_response(p_entry_id uuid, p_league_id uuid, p_team_id uuid, p_response_type text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p_response_type not in ('accepted', 'declined', 'expired') then
    raise exception 'Invalid second-life response type: %', p_response_type;
  end if;

  if not exists (
    select 1 from ladder_cup_entries e where e.id = p_entry_id and e.league_id = p_league_id and e.team_id = p_team_id
  ) then
    raise exception 'Ladder cup entry % not found in league %', p_entry_id, p_league_id;
  end if;

  if not exists (
    select 1 from members m where m.user_id = auth.uid() and m.team_id = p_team_id
  ) and not exists (
    select 1 from leagues l where l.id = p_league_id and l.created_by = auth.uid()
  ) then
    raise exception 'Not authorized to respond for this ladder cup entry';
  end if;

  update ladder_cup_second_life_offers set
    responded_at = now(),
    response_type = p_response_type
  where league_id = p_league_id and team_id = p_team_id;

  -- Self-heal: the offer row can be missing if the entry moved into
  -- pending_second_life before this migration existed. Insert a
  -- best-effort record now rather than silently no-opping, so at least
  -- the response itself is captured going forward.
  if not found then
    insert into ladder_cup_second_life_offers (league_id, entry_id, team_id, offered_at, expires_at, responded_at, response_type)
    values (p_league_id, p_entry_id, p_team_id, now(), now(), now(), p_response_type)
    on conflict (league_id, team_id) do update set
      responded_at = excluded.responded_at,
      response_type = excluded.response_type;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_ladder_pause(paused boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update public.ladder_ranks
  set challenges_paused = paused
  where user_id = auth.uid();
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_block_paused_ladder_challenge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.is_ladder and exists (
    select 1 from public.ladder_ranks
    where user_id = new.opponent_id and challenges_paused = true
  ) then
    raise exception 'This player has paused ladder challenges.';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_resolve_ladder_challenge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.result_status = 'confirmed'
     and (old.result_status is distinct from new.result_status)
     and new.challenger_score is not null and new.opponent_score is not null then

    perform public.apply_ladder_result(
      'challenge', new.id,
      new.challenger_id, new.challenger_score, new.ladder_points_challenger_at_send,
      new.opponent_id, new.opponent_score, new.ladder_points_opponent_at_send
    );

  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_resolve_ladder_open_challenge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.result_status = 'confirmed'
     and (old.result_status is distinct from new.result_status)
     and new.creator_score is not null and new.accepted_by_score is not null
     and new.accepted_by is not null then

    perform public.apply_ladder_result(
      'open_challenge', new.id,
      new.creator_id, new.creator_score, new.ladder_points_creator_at_send,
      new.accepted_by, new.accepted_by_score, new.ladder_points_accepted_by_at_send
    );

  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_resolve_open_challenge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.result_status = 'confirmed'
     and (old.result_status is distinct from new.result_status)
     and new.creator_score is not null and new.accepted_by_score is not null
     and new.accepted_by is not null then

    if new.creator_score > new.accepted_by_score then
      update public.ladder_ranks set points = points + 3, wins = wins + 1, updated_at = now() where user_id = new.creator_id;
      update public.ladder_ranks set losses = losses + 1, updated_at = now() where user_id = new.accepted_by;
    elsif new.accepted_by_score > new.creator_score then
      update public.ladder_ranks set points = points + 3, wins = wins + 1, updated_at = now() where user_id = new.accepted_by;
      update public.ladder_ranks set losses = losses + 1, updated_at = now() where user_id = new.creator_id;
    else
      update public.ladder_ranks set points = points + 1, draws = draws + 1, updated_at = now() where user_id = new.creator_id;
      update public.ladder_ranks set points = points + 1, draws = draws + 1, updated_at = now() where user_id = new.accepted_by;
    end if;

    update public.ladder_ranks set rank_position = rank_position + 1000000 where user_id is not null;

    with ranked as (
      select user_id,
             row_number() over (order by points desc, wins desc, created_at asc) as new_rank
      from public.ladder_ranks
    )
    update public.ladder_ranks lr
    set rank_position = ranked.new_rank
    from ranked
    where lr.user_id = ranked.user_id;

  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_snapshot_challenge_points()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  select points into new.ladder_points_challenger_at_send from public.ladder_ranks where user_id = new.challenger_id;
  select points into new.ladder_points_opponent_at_send from public.ladder_ranks where user_id = new.opponent_id;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_snapshot_open_challenge_points()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.accepted_by is not null and old.accepted_by is null then
    select points into new.ladder_points_creator_at_send from public.ladder_ranks where user_id = new.creator_id;
    select points into new.ladder_points_accepted_by_at_send from public.ladder_ranks where user_id = new.accepted_by;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.trg_snapshot_result_submission_points()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_home_team uuid;
  v_away_team uuid;
  v_home_user uuid;
  v_away_user uuid;
begin
  select home_team_id, away_team_id into v_home_team, v_away_team from public.fixtures where id = new.fixture_id;
  select user_id into v_home_user from public.members where team_id = v_home_team limit 1;
  select user_id into v_away_user from public.members where team_id = v_away_team limit 1;
  select points into new.ladder_points_home_at_report from public.ladder_ranks where user_id = v_home_user;
  select points into new.ladder_points_away_at_report from public.ladder_ranks where user_id = v_away_user;
  return new;
end;
$function$;

-- Triggers (same as live). trg_resolve_ladder_challenge and trg_resolve_open_challenge
-- exist as functions in live but have no trigger attached, so none is created for them.
drop trigger if exists trg_block_paused_ladder_challenge on public.challenges;
CREATE TRIGGER trg_block_paused_ladder_challenge BEFORE INSERT ON public.challenges FOR EACH ROW EXECUTE FUNCTION trg_block_paused_ladder_challenge();
drop trigger if exists trg_snapshot_challenge_points on public.challenges;
CREATE TRIGGER trg_snapshot_challenge_points BEFORE INSERT ON public.challenges FOR EACH ROW EXECUTE FUNCTION trg_snapshot_challenge_points();
drop trigger if exists trg_resolve_ladder_open_challenge on public.open_challenges;
CREATE TRIGGER trg_resolve_ladder_open_challenge AFTER UPDATE ON public.open_challenges FOR EACH ROW EXECUTE FUNCTION trg_resolve_ladder_open_challenge();
drop trigger if exists trg_snapshot_open_challenge_points on public.open_challenges;
CREATE TRIGGER trg_snapshot_open_challenge_points BEFORE UPDATE ON public.open_challenges FOR EACH ROW EXECUTE FUNCTION trg_snapshot_open_challenge_points();
drop trigger if exists trg_snapshot_result_submission_points on public.result_submissions;
CREATE TRIGGER trg_snapshot_result_submission_points BEFORE INSERT ON public.result_submissions FOR EACH ROW EXECUTE FUNCTION trg_snapshot_result_submission_points();

-- The queued-payout settler is internal (same as live).
revoke all on function public._ladder_settle_queued_reward_payouts_internal() from public, anon, authenticated;

-- Schedule (same as live). Skipped quietly where the scheduler is not installed.
do $$
begin
  if to_regclass('cron.job') is not null then
    perform cron.schedule('process-stale-ladder-challenges', '* * * * *', 'select public.process_stale_ladder_challenges();');
  end if;
end
$$;
