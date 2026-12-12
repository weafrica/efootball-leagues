// Champions League — player screen + home-screen card.
// Reads the champions_league_* tables and uses the existing database functions
// (join_champions_league_from_balance, submit_champions_league_result,
// respond_to_champions_league_result). Same conventions as CashLadder.jsx:
// takes `c` (theme) and `session` as props, Goats come from the Cash Ladder wallet.

import { useEffect, useState, useCallback, useMemo } from "react";
import { Trophy, ArrowLeft, Wallet, Users } from "lucide-react";
import { supabase } from "./supabaseClient";

const goats = (n) => `${Number(n || 0).toLocaleString("en-ZA")}G`;
const MIN_ENTRY = 19;
const PRESETS = [19, 50, 100, 200];
const STATUS_LABEL = {
  open: "Entries open",
  group_stage: "Group stage",
  knockout_stage: "Knockout stage",
  completed: "Completed",
};
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

function Panel({ c, title, children }) {
  return (
    <div className="rounded-2xl p-4 mb-4" style={{ background: c.bg, border: `1px solid ${c.border}` }}>
      {title && <h2 className="font-mono text-[10px] uppercase tracking-wider mb-3" style={{ color: c.textFaint }}>{title}</h2>}
      {children}
    </div>
  );
}

function Pill({ c, text }) {
  return (
    <span className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full" style={{ background: `${c.accent}22`, color: c.accent }}>
      {text}
    </span>
  );
}

// One match (group fixture or knockout leg) with score entry / confirmation.
function MatchRow({ c, kind, match, name, me, pending, busy, onSubmit, onRespond }) {
  const [hs, setHs] = useState("");
  const [awayS, setAwayS] = useState("");
  const mine = match.home_user_id === me || match.away_user_id === me;
  const played = match.status === "played";
  const forfeited = match.status === "forfeited";
  const waitingOnMe = pending && pending.submitted_by !== me && mine;
  const waitingOnOpp = pending && pending.submitted_by === me;

  return (
    <div className="rounded-xl p-3 mb-2" style={{ background: c.surfaceHover, border: `1px solid ${c.border}` }}>
      <div className="flex items-center justify-between font-body text-sm">
        <span className="font-semibold truncate" style={{ maxWidth: "38%" }}>{name(match.home_user_id)}</span>
        <span className="font-display font-extrabold px-2" style={{ color: c.accent }}>
          {played ? `${match.home_score} – ${match.away_score}` : forfeited ? "forfeit" : "vs"}
        </span>
        <span className="font-semibold truncate text-right" style={{ maxWidth: "38%" }}>{name(match.away_user_id)}</span>
      </div>
      {!played && !forfeited && (match.countdown_expires_at || match.due_at) && (
        <div className="font-mono text-[10px] mt-1" style={{ color: c.textFaint }}>
          play by {fmt(match.countdown_expires_at || match.due_at)}
        </div>
      )}
      {mine && !played && !forfeited && (
        <div className="mt-2">
          {waitingOnMe ? (
            <div className="flex items-center gap-2">
              <span className="font-body text-xs flex-1" style={{ color: c.textDim }}>
                Opponent says {pending.home_score} – {pending.away_score}
              </span>
              <button disabled={busy} onClick={() => onRespond(pending.id, true)} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full disabled:opacity-50" style={{ background: c.accent, color: c.accentText }}>Confirm</button>
              <button disabled={busy} onClick={() => onRespond(pending.id, false)} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full disabled:opacity-50" style={{ background: c.surfaceHover, color: c.text, border: `1px solid ${c.border}` }}>Reject</button>
            </div>
          ) : waitingOnOpp ? (
            <div className="font-body text-xs" style={{ color: c.textDim }}>
              You submitted {pending.home_score} – {pending.away_score}. Waiting for your opponent to confirm.
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input type="number" min="0" value={hs} onChange={(e) => setHs(e.target.value)} placeholder="home"
                className="w-16 rounded-lg px-2 py-1.5 font-body text-sm text-center" style={{ background: c.bg, border: `1px solid ${c.border}`, color: c.text }} />
              <span style={{ color: c.textFaint }}>–</span>
              <input type="number" min="0" value={awayS} onChange={(e) => setAwayS(e.target.value)} placeholder="away"
                className="w-16 rounded-lg px-2 py-1.5 font-body text-sm text-center" style={{ background: c.bg, border: `1px solid ${c.border}`, color: c.text }} />
              <button disabled={busy || hs === "" || awayS === ""} onClick={() => onSubmit(kind, match.id, Number(hs), Number(awayS))}
                className="font-body text-xs font-semibold px-3 py-1.5 rounded-full disabled:opacity-50 ml-auto" style={{ background: c.accent, color: c.accentText }}>
                Submit result
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ChampionsLeague({ session, c, onBack, isAdmin = false }) {
  const me = session?.user?.id;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [balance, setBalance] = useState(0);
  const [editions, setEditions] = useState([]);
  const [members, setMembers] = useState([]);
  const [fixtures, setFixtures] = useState([]);
  const [ties, setTies] = useState([]);
  const [legs, setLegs] = useState([]);
  const [subs, setSubs] = useState([]);
  const [profiles, setProfiles] = useState({});
  const [amount, setAmount] = useState(MIN_ENTRY);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const current = useMemo(() => editions.find((e) => e.status !== "completed") || editions[0] || null, [editions]);
  const past = useMemo(() => editions.filter((e) => e.status === "completed"), [editions]);
  const myMembership = members.find((m) => m.user_id === me && m.status !== "refunded") || null;

  const load = useCallback(async () => {
    if (!me) return;
    const [{ data: w }, { data: eds }] = await Promise.all([
      supabase.from("cash_ladder_goats_wallet").select("balance").eq("user_id", me).maybeSingle(),
      supabase.from("champions_league_editions").select("*").order("edition_number", { ascending: false }),
    ]);
    setBalance(w?.balance ?? 0);
    const list = eds || [];
    setEditions(list);
    const cur = list.find((e) => e.status !== "completed") || list[0];
    let ids = new Set();
    list.forEach((e) => { if (e.champion_user_id) ids.add(e.champion_user_id); if (e.runner_up_user_id) ids.add(e.runner_up_user_id); });
    if (cur) {
      const { data: mem } = await supabase.from("champions_league_group_memberships").select("*").eq("edition_id", cur.id);
      setMembers(mem || []);
      (mem || []).forEach((m) => ids.add(m.user_id));
      const mine = (mem || []).find((m) => m.user_id === me && m.status !== "refunded");
      if (mine) {
        const { data: fx } = await supabase.from("champions_league_group_fixtures").select("*").eq("group_id", mine.group_id).order("countdown_expires_at");
        setFixtures(fx || []);
      } else setFixtures([]);
      const { data: tz } = await supabase.from("champions_league_knockout_ties").select("*").eq("edition_id", cur.id).order("round").order("tie_number");
      setTies(tz || []);
      (tz || []).forEach((t) => { if (t.user_a) ids.add(t.user_a); if (t.user_b) ids.add(t.user_b); });
      const tieIds = (tz || []).map((t) => t.id);
      const { data: lg } = tieIds.length
        ? await supabase.from("champions_league_knockout_legs").select("*").in("tie_id", tieIds).order("leg")
        : { data: [] };
      setLegs(lg || []);
      const { data: sb } = await supabase.from("champions_league_fixture_result_submissions").select("*").eq("status", "pending");
      setSubs(sb || []);
    } else {
      setMembers([]); setFixtures([]); setTies([]); setLegs([]); setSubs([]);
    }
    if (ids.size) {
      const { data: pf } = await supabase.from("profiles").select("user_id, efootball_username").in("user_id", [...ids]);
      const map = {};
      (pf || []).forEach((p) => { map[p.user_id] = p.efootball_username; });
      setProfiles(map);
    }
    setLoading(false);
  }, [me]);

  useEffect(() => { load(); }, [load]);

  const name = (id) => (id ? (profiles[id] || "Player") : "TBD");

  const run = async (fn) => {
    setBusy(true); setMsg(null);
    const { error } = await fn();
    if (error) setMsg(error.message.replace(/^[a-z_]+: /i, ""));
    await load();
    setBusy(false);
  };

  const join = () => run(() => supabase.rpc("join_champions_league_from_balance", { p_entry_goats: Number(amount) }));
  const submit = (kind, id, h, a) => run(() => supabase.rpc("submit_champions_league_result", { p_kind: kind, p_match_id: id, p_home_score: h, p_away_score: a, p_proof_url: null }));
  const openEdition = async () => { setConfirmOpen(false); await run(() => supabase.rpc("admin_open_champions_league_edition")); };
  const payPrizes = (id) => run(() => supabase.rpc("admin_finalize_champions_league_edition", { p_edition_id: id, p_organizer_user_id: me }));
  const respond = (id, accept) => run(() => supabase.rpc("respond_to_champions_league_result", { p_submission_id: id, p_accept: accept }));

  const pendingFor = (kind, id) => subs.find((s) => (kind === "group" ? s.fixture_id === id : s.knockout_leg_id === id));

  // Standings for my group, worked out from played fixtures.
  const standings = useMemo(() => {
    if (!myMembership) return [];
    const mates = members.filter((m) => m.group_id === myMembership.group_id);
    const rows = Object.fromEntries(mates.map((m) => [m.user_id, { id: m.user_id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }]));
    fixtures.filter((f) => f.status === "played").forEach((f) => {
      const h = rows[f.home_user_id], a = rows[f.away_user_id];
      if (!h || !a) return;
      h.p++; a.p++; h.gf += f.home_score; h.ga += f.away_score; a.gf += f.away_score; a.ga += f.home_score;
      if (f.home_score > f.away_score) { h.w++; h.pts += 3; a.l++; }
      else if (f.home_score < f.away_score) { a.w++; a.pts += 3; h.l++; }
      else { h.d++; a.d++; h.pts++; a.pts++; }
    });
    return Object.values(rows).sort((x, y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf);
  }, [members, fixtures, myMembership]);

  const entrants = members.filter((m) => m.status !== "refunded").length;
  const canJoin = current && current.status === "open" && !myMembership && new Date() < new Date(current.entry_closes_at);

  return (
    <div className="px-4 pb-24 pt-4 max-w-xl mx-auto" style={{ color: c.text }}>
      <button onClick={onBack} className="flex items-center gap-1.5 font-body text-xs mb-4" style={{ color: c.textDim }}>
        <ArrowLeft size={14} /> Back
      </button>
      <div className="flex items-center gap-2.5 mb-4">
        <span className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ background: c.surfaceHover, border: `1px solid ${c.border}` }}>
          <Trophy size={17} style={{ color: c.accent }} />
        </span>
        <h1 className="font-extrabold uppercase tracking-tight text-xl">Champions League</h1>
      </div>

      {loading ? (
        <div className="font-body text-sm" style={{ color: c.textDim }}>Loading…</div>
      ) : !current ? (
        <Panel c={c}><p className="font-body text-sm" style={{ color: c.textDim }}>No Champions League edition yet. A new one opens on the 5th of each month.</p></Panel>
      ) : (
        <>
          <Panel c={c} title={`Edition ${current.edition_number}`}>
            <div className="flex items-center justify-between mb-3">
              <Pill c={c} text={STATUS_LABEL[current.status] || current.status} />
              <span className="font-display font-extrabold text-lg" style={{ color: c.accent }}>Prize pool {goats(current.pool_balance)}</span>
            </div>
            <div className="grid grid-cols-3 gap-2 font-mono text-[10px]" style={{ color: c.textFaint }}>
              <div>Entries close<div className="font-body text-xs mt-0.5" style={{ color: c.text }}>{fmt(current.entry_closes_at)}</div></div>
              <div>Groups end<div className="font-body text-xs mt-0.5" style={{ color: c.text }}>{fmt(current.group_phase_ends_at)}</div></div>
              <div>Final by<div className="font-body text-xs mt-0.5" style={{ color: c.text }}>{fmt(current.knockout_ends_at)}</div></div>
            </div>
            <div className="flex items-center gap-1.5 mt-3 font-body text-xs" style={{ color: c.textDim }}>
              <Users size={13} /> {entrants} {entrants === 1 ? "player" : "players"} entered · groups of 6, top 2 go through
            </div>
          </Panel>

          {msg && <div className="rounded-xl p-3 mb-4 font-body text-xs" style={{ background: "#ef444422", color: "#ef4444" }}>{msg}</div>}

          {canJoin && (
            <Panel c={c} title="Join this edition">
              <div className="flex items-center gap-2 mb-3 font-body text-xs" style={{ color: c.textDim }}>
                <Wallet size={13} style={{ color: c.accent }} /> Your Goats: <b style={{ color: c.text }}>{goats(balance)}</b>
              </div>
              <div className="grid grid-cols-4 gap-2 mb-3">
                {PRESETS.map((p) => (
                  <button key={p} onClick={() => setAmount(p)} className="rounded-xl py-2 font-body text-sm font-bold"
                    style={{ background: Number(amount) === p ? c.accent : c.surfaceHover, color: Number(amount) === p ? c.accentText : c.text, border: `1px solid ${Number(amount) === p ? c.accent : c.border}` }}>
                    {p}G
                  </button>
                ))}
              </div>
              <input type="number" min={MIN_ENTRY} value={amount} onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-lg px-3 py-2 font-body text-sm mb-3" style={{ background: c.surfaceHover, border: `1px solid ${c.border}`, color: c.text }} />
              <button disabled={busy || Number(amount) < MIN_ENTRY || balance < Number(amount)} onClick={join}
                className="w-full font-body text-sm font-extrabold py-3 rounded-2xl disabled:opacity-50" style={{ background: c.accent, color: c.accentText }}>
                {balance < Number(amount) ? "Not enough Goats" : `Join for ${goats(amount)}`}
              </button>
              <p className="font-mono text-[10px] mt-2" style={{ color: c.textFaint }}>
                Minimum {MIN_ENTRY}G. A bigger entry earns a bigger share if you win. If your group does not fill up, you are refunded.
              </p>
            </Panel>
          )}

          {myMembership && (
            <Panel c={c} title="Your group">
              {standings.length > 0 && (
                <table className="w-full font-body text-xs mb-3">
                  <thead><tr style={{ color: c.textFaint }}>
                    <th className="text-left font-normal pb-1">#</th><th className="text-left font-normal pb-1">Player</th>
                    <th className="font-normal pb-1">P</th><th className="font-normal pb-1">GD</th><th className="font-normal pb-1">Pts</th>
                  </tr></thead>
                  <tbody>
                    {standings.map((r, i) => (
                      <tr key={r.id} style={{ fontWeight: r.id === me ? 700 : 400, color: r.id === me ? c.accent : c.text }}>
                        <td className="py-0.5">{i + 1}</td><td className="py-0.5">{name(r.id)}</td>
                        <td className="text-center">{r.p}</td><td className="text-center">{r.gf - r.ga}</td><td className="text-center">{r.pts}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {fixtures.length === 0 ? (
                <p className="font-body text-xs" style={{ color: c.textDim }}>Your group is still filling up. Matches are drawn as soon as 6 players are in.</p>
              ) : (
                fixtures.filter((f) => f.home_user_id === me || f.away_user_id === me).map((f) => (
                  <MatchRow key={f.id} c={c} kind="group" match={f} name={name} me={me} pending={pendingFor("group", f.id)} busy={busy} onSubmit={submit} onRespond={respond} />
                ))
              )}
            </Panel>
          )}

          {ties.length > 0 && (
            <Panel c={c} title="Knockout stage">
              {[...new Set(ties.map((t) => t.round))].map((r) => (
                <div key={r} className="mb-3">
                  <div className="font-mono text-[10px] uppercase mb-1.5" style={{ color: c.textFaint }}>
                    {r === Math.max(...ties.map((t) => t.round)) ? "Final" : `Round ${r}`}
                  </div>
                  {ties.filter((t) => t.round === r).map((t) => (
                    <div key={t.id} className="mb-2">
                      <div className="font-body text-sm font-semibold mb-1">
                        {name(t.user_a)} <span style={{ color: c.textFaint }}>vs</span> {name(t.user_b)}
                        {t.winner_user_id && <span className="ml-2 font-mono text-[10px]" style={{ color: c.accent }}>→ {name(t.winner_user_id)}</span>}
                      </div>
                      {legs.filter((l) => l.tie_id === t.id).map((l) => (
                        <MatchRow key={l.id} c={c} kind="knockout" match={l} name={name} me={me} pending={pendingFor("knockout", l.id)} busy={busy} onSubmit={submit} onRespond={respond} />
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </Panel>
          )}
        </>
      )}

      {isAdmin && (
        <Panel c={c} title="Admin">
          {msg && !current && <div className="font-body text-xs mb-2" style={{ color: "#ef4444" }}>{msg}</div>}
          {!confirmOpen ? (
            <button disabled={busy} onClick={() => setConfirmOpen(true)}
              className="w-full font-body text-sm font-bold py-2.5 rounded-xl disabled:opacity-50" style={{ background: c.surfaceHover, color: c.text, border: `1px solid ${c.border}` }}>
              Open a new edition now
            </button>
          ) : (
            <div className="rounded-xl p-3" style={{ background: c.surfaceHover, border: `1px solid ${c.border}` }}>
              <p className="font-body text-xs mb-2" style={{ color: c.textDim }}>
                This opens entries for 3 days, then 9 days of group matches and 3 days of knockouts. Only one edition can be open for entry at a time.
              </p>
              <div className="flex gap-2">
                <button disabled={busy} onClick={openEdition} className="flex-1 font-body text-sm font-bold py-2 rounded-xl disabled:opacity-50" style={{ background: c.accent, color: c.accentText }}>Yes, open it</button>
                <button onClick={() => setConfirmOpen(false)} className="flex-1 font-body text-sm py-2 rounded-xl" style={{ background: c.bg, color: c.text, border: `1px solid ${c.border}` }}>Cancel</button>
              </div>
            </div>
          )}
          {past.filter((e) => !e.prizes_paid_at).map((e) => (
            <div key={e.id} className="mt-3 rounded-xl p-3" style={{ background: c.surfaceHover, border: `1px solid ${c.border}` }}>
              <div className="font-body text-sm font-semibold">Edition {e.edition_number} is finished, prizes not paid yet</div>
              <div className="font-body text-xs mt-1" style={{ color: c.textDim }}>
                Pool {goats(e.pool_balance)}. Winner and runner-up are paid from the pool, and 15% goes to the organizer, which is you.
              </div>
              <button disabled={busy} onClick={() => payPrizes(e.id)} className="mt-2 font-body text-xs font-semibold px-3 py-1.5 rounded-full disabled:opacity-50" style={{ background: c.accent, color: c.accentText }}>
                Pay prizes
              </button>
            </div>
          ))}
        </Panel>
      )}

      {past.length > 0 && (
        <Panel c={c} title="Completed editions">
          {past.map((e) => (
            <div key={e.id} className="flex items-center justify-between py-1.5 font-body text-sm" style={{ borderBottom: `1px solid ${c.border}` }}>
              <span className="font-mono text-[10px]" style={{ color: c.textFaint }}>Edition {e.edition_number}</span>
              <span className="text-right">
                <span className="font-semibold" style={{ color: c.accent }}>🏆 {name(e.champion_user_id)}</span>
                {e.runner_up_user_id && <span className="block text-xs" style={{ color: c.textDim }}>2nd: {name(e.runner_up_user_id)}</span>}
              </span>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}

// Card for the Home screen, sits under the League Ladder (Cash Rewards) card.
export function ChampionsLeagueHomeSection({ session, c, onOpenChampionsLeague }) {
  const [edition, setEdition] = useState(null);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    if (!session?.user?.id) return;
    supabase.from("champions_league_editions").select("id, edition_number, status, pool_balance, entry_closes_at")
      .order("edition_number", { ascending: false }).limit(5)
      .then(async ({ data }) => {
        const cur = (data || []).find((e) => e.status !== "completed") || (data || [])[0] || null;
        setEdition(cur);
        if (cur) {
          const { data: m } = await supabase.from("champions_league_group_memberships").select("id")
            .eq("edition_id", cur.id).eq("user_id", session.user.id).neq("status", "refunded").maybeSingle();
          setJoined(!!m);
        }
      });
  }, [session?.user?.id]);

  const open = edition && edition.status === "open" && new Date() < new Date(edition.entry_closes_at);

  return (
    <section className="mt-8">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: c.surfaceHover, border: `1px solid ${c.border}` }}>
            <Trophy size={15} style={{ color: c.accent }} />
          </span>
          <div className="font-extrabold uppercase tracking-tight text-base leading-tight">Champions League</div>
        </div>
        <button onClick={onOpenChampionsLeague} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.accent, color: c.accentText }}>
          {joined ? "View" : open ? "Join" : "Open"}
        </button>
      </div>
      <div className="rounded-2xl p-4" style={{ background: c.bg, border: `1px solid ${c.border}` }}>
        <p className="font-body text-xs" style={{ color: c.textDim }}>
          {!edition
            ? "Groups of 6, then knockouts, for a Goats prize pool. A new edition opens on the 5th of each month."
            : joined
            ? `You\u2019re in edition ${edition.edition_number} \u2014 tap View for your matches.`
            : open
            ? `Edition ${edition.edition_number} is open for entry \u2014 prize pool ${Number(edition.pool_balance || 0)}G so far.`
            : `Edition ${edition.edition_number} is under way. Tap to follow it.`}
        </p>
      </div>
    </section>
  );
}

// ── Home hero ─────────────────────────────────────────────────────────────
// The big card at the very top of Home: the face of the app.
function nextFifthUtc() {
  const now = new Date();
  let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 5, 15, 0, 0));
  if (d <= now) d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 5, 15, 0, 0));
  return d;
}

function countdownParts(target, now) {
  const ms = Math.max(0, target - now);
  const s = Math.floor(ms / 1000);
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

export function ChampionsLeagueHero({ session, c, onOpenChampionsLeague }) {
  const [edition, setEdition] = useState(null);
  const [joined, setJoined] = useState(false);
  const [entrants, setEntrants] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid) return;
    let alive = true;
    supabase.from("champions_league_editions").select("id, edition_number, status, pool_balance, entry_closes_at, group_phase_ends_at, knockout_ends_at")
      .order("edition_number", { ascending: false }).limit(5)
      .then(async ({ data }) => {
        const cur = (data || []).find((e) => e.status !== "completed") || null;
        if (!alive) return;
        setEdition(cur);
        if (cur) {
          const { data: mem } = await supabase.from("champions_league_group_memberships").select("user_id, status").eq("edition_id", cur.id);
          if (!alive) return;
          const live = (mem || []).filter((m) => m.status !== "refunded");
          setEntrants(live.length);
          setJoined(live.some((m) => m.user_id === uid));
        }
      });
    return () => { alive = false; };
  }, [session?.user?.id]);

  const phase = !edition ? "none"
    : edition.status === "open" && now < new Date(edition.entry_closes_at) ? "open"
    : edition.status === "knockout_stage" ? "knockout"
    : "groups";
  const target = phase === "open" ? new Date(edition.entry_closes_at)
    : phase === "groups" ? new Date(edition.group_phase_ends_at)
    : phase === "knockout" ? new Date(edition.knockout_ends_at)
    : nextFifthUtc();
  const label = { open: "Entries close in", groups: "Group stage ends in", knockout: "Final decided in", none: "Next edition opens in" }[phase];
  const cd = countdownParts(target, now);
  const cta = joined ? "My matches" : phase === "open" ? "Join now" : phase === "none" ? "See past winners" : "Follow along";

  return (
    <section onClick={onOpenChampionsLeague} className="relative mt-1 mb-5 rounded-3xl overflow-hidden cursor-pointer"
      style={{ background: `linear-gradient(135deg, ${c.accent}40, ${c.surface} 60%, ${c.bg})`, border: `1px solid ${c.accent}66`, boxShadow: `0 10px 40px -12px ${c.accent}66` }}>
      <Trophy size={190} strokeWidth={1} className="absolute -right-6 -bottom-8 pointer-events-none" style={{ color: c.accent, opacity: 0.13 }} />
      <div className="relative px-5 pt-5 pb-4">
        <div className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.22em] uppercase" style={{ color: c.accent }}>
          <Trophy size={12} /> {edition ? `Edition ${edition.edition_number}` : "Monthly tournament"}
        </div>
        <h2 className="font-display font-extrabold uppercase tracking-tight leading-none mt-1.5" style={{ fontSize: 30 }}>Champions League</h2>
        <p className="font-body text-xs mt-1.5" style={{ color: c.textDim }}>
          Groups of 6 · top 2 go through · knockouts decide the champion
        </p>

        <div className="flex items-end justify-between mt-4 gap-3">
          <div>
            <div className="font-mono text-[9px] uppercase tracking-wider" style={{ color: c.textFaint }}>Prize pool</div>
            <div className="font-display font-extrabold leading-none" style={{ color: c.accent, fontSize: 34 }}>
              {goats(edition ? edition.pool_balance : 0)}
            </div>
            {edition && <div className="font-mono text-[10px] mt-1" style={{ color: c.textFaint }}>{entrants} {entrants === 1 ? "player" : "players"} in</div>}
          </div>
          <div className="text-right">
            <div className="font-mono text-[9px] uppercase tracking-wider mb-1" style={{ color: c.textFaint }}>{label}</div>
            <div className="flex gap-1.5 justify-end">
              {[["d", cd.d], ["h", cd.h], ["m", cd.m], ["s", cd.s]].map(([u, v]) => (
                <div key={u} className="rounded-lg px-2 py-1 text-center" style={{ background: `${c.bg}cc`, border: `1px solid ${c.border}`, minWidth: 38 }}>
                  <div className="font-display font-extrabold text-base leading-none">{String(v).padStart(2, "0")}</div>
                  <div className="font-mono text-[8px] uppercase mt-0.5" style={{ color: c.textFaint }}>{u}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <button onClick={(e) => { e.stopPropagation(); onOpenChampionsLeague(); }}
          className="w-full mt-4 font-body text-sm font-extrabold py-3 rounded-2xl" style={{ background: c.accent, color: c.accentText }}>
          {cta}
        </button>
      </div>
    </section>
  );
}
