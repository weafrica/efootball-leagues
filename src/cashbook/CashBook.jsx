import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Wallet, Plus, Minus, Download, Upload, Trash2, CloudOff, Cloud, Smartphone, X, Volume2, VolumeX, Settings } from "lucide-react";
import { supabase } from "../supabaseClient";
import { KINDS, loadEntries, saveEntries, syncEntries, summarise, newId, today, parseAmount, toCsv } from "./store.js";
import { gameState, engine, splitIcon } from "./game.js";
import { loadConfig, saveConfig, syncConfig } from "./config.js";
import { cheer, isMuted, setMuted } from "./voice.js";
import { money, allJars, LevelBar, Jars, JarSettings } from "./GameBits.jsx";

const GREEN = "#22c55e";
const RED = "#ef4444";
const CURRENCY_KEY = "wa_cashbook_currency";
const CURRENCIES = ["R", "$", "€", "£", "KSh", "₦"];

const readCurrency = () => { try { return localStorage.getItem(CURRENCY_KEY) || "R"; } catch { return "R"; } };

// The small card on the front page.
export function CashBookWidget({ userId, onOpen, c }) {
  const [entries, setEntries] = useState(() => loadEntries(userId));
  useEffect(() => {
    setEntries(loadEntries(userId));
    // Signed in: fetch what was added on other devices. Offline is fine.
    if (userId) syncEntries(supabase, userId).then(setEntries).catch(() => {});
  }, [userId]);
  const [cur] = useState(readCurrency);
  const [config, setConfig] = useState(() => loadConfig(userId));
  useEffect(() => {
    setConfig(loadConfig(userId));
    if (userId) syncConfig(supabase, userId).then(setConfig).catch(() => {});
  }, [userId]);
  const game = gameState(entries, config, today());
  return (
    <section className="mt-4 rounded-2xl p-4 font-body" style={{ background: c.surface, border: `1px solid ${c.border}` }}>
      <button onClick={() => onOpen(null)} className="w-full flex items-center gap-3 text-left" aria-label="Open Cash Book">
        <span className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{ background: c.surfaceHover }}><Wallet size={18} style={{ color: c.accent }} /></span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold" style={{ color: c.text }}>Money Quest 🎮</span>
          <span className="block text-[11px]" style={{ color: c.textDim }}>Your Cash Book. Earn XP, grow your money</span>
        </span>
        <span className="text-right">
          <span className="block font-mono font-bold text-sm" style={{ color: game.jars.cash < 0 ? RED : c.text }}>{money(cur, game.jars.cash)}</span>
          <span className="block text-[10px]" style={{ color: c.textFaint }}>cash at hand</span>
        </span>
      </button>
      <div className="mt-3"><LevelBar state={game} c={c} /></div>
      <div className="mt-2"><Jars config={config} balances={game.jars} cur={cur} c={c} scroll /></div>
      <div className="grid grid-cols-2 gap-2 mt-3">
        <button onClick={() => onOpen("in")} className="flex items-center justify-center gap-1 rounded-full py-2 text-xs font-semibold" style={{ border: `1px solid ${GREEN}`, color: GREEN }}><Plus size={13} /> Money in</button>
        <button onClick={() => onOpen("out")} className="flex items-center justify-center gap-1 rounded-full py-2 text-xs font-semibold" style={{ border: `1px solid ${RED}`, color: RED }}><Minus size={13} /> Money out</button>
      </div>
    </section>
  );
}

export default function CashBook({ userId, initialKind, onBack, onSignIn, c }) {
  const [entries, setEntries] = useState(() => loadEntries(userId));
  const [cur, setCur] = useState(readCurrency);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [form, setForm] = useState(() => (initialKind ? blank(initialKind) : null));
  const [status, setStatus] = useState(userId ? "syncing" : "device");
  const [message, setMessage] = useState("");
  const [guestCount, setGuestCount] = useState(() => (userId ? loadEntries(null).filter((e) => !e.deleted).length : 0));

  const [config, setConfig] = useState(() => loadConfig(userId));
  const [muted, setMute] = useState(isMuted);
  const [reward, setReward] = useState(null);
  const [editJars, setEditJars] = useState(false);
  const rewardTimer = useRef(null);
  useEffect(() => () => clearTimeout(rewardTimer.current), []);
  useEffect(() => {
    setConfig(loadConfig(userId));
    if (userId) syncConfig(supabase, userId).then(setConfig).catch(() => {});
  }, [userId]);

  // Tell the player what their entry just earned.
  const celebrate = (before, after, entry) => {
    const gained = after.xp - before.xp;
    const profit = entry.kind === "in" && !entry.jar ? entry.amount - entry.cost : 0;
    const lines = [];
    let tune = KINDS[entry.kind].sign > 0 ? "coin" : "spend";
    if (profit > 0) lines.push(`Nice! ${money(cur, profit)} profit`);
    else if (entry.kind === "got_back") lines.push(entry.family ? "Family paid you back" : `${entry.person} paid you back`);
    else if (entry.kind === "lent") lines.push("Your money is going to work");
    else if (entry.kind === "paid_back") lines.push("Debt going down");
    else if (entry.kind === "in") lines.push("Money in");
    else lines.push("Logged");
    if (after.level > before.level) { lines.push(`Level up! You are now a ${after.title}`); tune = "level"; }
    after.quests.forEach((q, i) => { if (q.done && !before.quests[i].done) { lines.push(`Quest complete: ${q.label}`); tune = "level"; } });
    if (after.jars.cash < config.ready && before.jars.cash >= config.ready) lines.push("Careful, your lending cash is low");
    setReward({ text: lines.join(". "), xp: gained, id: Date.now() });
    cheer(tune, `${lines.join(". ")}.${gained > 0 ? ` Plus ${gained} X P.` : ""}`);
    clearTimeout(rewardTimer.current);
    rewardTimer.current = setTimeout(() => setReward(null), 4500);
  };

  const sync = useCallback(async () => {
    if (!userId) return;
    setStatus("syncing");
    try { setEntries(await syncEntries(supabase, userId)); setStatus("synced"); }
    catch { setStatus("offline"); }
  }, [userId]);

  useEffect(() => {
    setEntries(loadEntries(userId));
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [userId, sync]);

  // Ask the browser not to clear this site's storage when space runs low.
  useEffect(() => { try { navigator.storage?.persist?.(); } catch { /* not supported */ } }, []);

  const write = (changes) => {
    const byId = new Map(loadEntries(userId).map((e) => [e.id, e]));
    const stamp = new Date().toISOString();
    for (const e of changes) byId.set(e.id, { ...e, updated_at: stamp, dirty: true });
    const next = [...byId.values()];
    const ok = saveEntries(userId, next);
    setEntries(next);
    setMessage(ok ? "" : "This phone could not save. Free some space, or turn off private browsing.");
    if (ok) sync();
    return ok;
  };

  // Entries typed before signing in are only moved when the person says so,
  // in case someone else used this phone as a guest.
  const claimGuestEntries = () => {
    const guest = loadEntries(null).filter((e) => !e.deleted);
    if (write(guest)) { saveEntries(null, []); setGuestCount(0); }
  };

  const submit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(form.amount);
    if (!(amount > 0) || amount > 999999999) return setMessage("Enter an amount bigger than 0.");
    if (KINDS[form.kind].debt && !form.person.trim()) return setMessage("Enter the person's name.");
    const interest = KINDS[form.kind].opens ? parseAmount(form.interest || "0") : 0;
    if (!(interest >= 0 && interest <= 1000)) return setMessage("Interest must be from 0 to 1000%.");
    const entry = {
      id: form.id || newId(), kind: form.kind, amount, interest,
      person: KINDS[form.kind].debt ? form.person.trim().slice(0, 80) : "",
      note: form.note.trim().slice(0, 200), entry_date: form.entry_date || today(), deleted: false,
      cost: 0, jar: form.kind === "out" ? form.jar || "spend" : form.kind === "in" ? form.jar : "",
      family: (form.kind === "lent" || form.kind === "got_back") && !!form.family,
    };
    if (form.kind === "in" && !form.jar) {
      const cost = parseAmount(form.cost || "0");
      if (!(cost >= 0 && cost <= 999999999)) return setMessage("Enter the cost as a number.");
      entry.cost = cost;
    }
    const before = gameState(loadEntries(userId), config, today());
    const isNew = !form.id;
    if (write([entry]) && isNew) celebrate(before, gameState(loadEntries(userId), config, today()), entry);
    setMonth(entry.entry_date.slice(0, 7));
    setForm(null);
  };

  const remove = () => {
    if (!window.confirm("Delete this entry?")) return;
    const found = entries.find((e) => e.id === form.id);
    if (found) write([{ ...found, deleted: true }]);
    setForm(null);
  };

  const download = (name, text, type) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const restore = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    try {
      const list = JSON.parse(await file.text());
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const good = list.filter((e) => uuid.test(e.id) && KINDS[e.kind] && e.amount > 0 && e.amount <= 999999999
        && /^\d{4}-\d{2}-\d{2}$/.test(e.entry_date) && !e.deleted);
      if (!good.length) return setMessage("No entries found in that file.");
      // New ids for a signed-in restore, so a file from another account can't clash.
      const have = new Set(entries.map((e) => e.id));
      write(good.map((e) => ({
        id: have.has(e.id) || !userId ? e.id : newId(), kind: e.kind, amount: Number(e.amount),
        interest: Math.min(Math.max(Number(e.interest) || 0, 0), 1000),
        person: String(e.person || "").slice(0, 80), note: String(e.note || "").slice(0, 200),
        cost: Math.max(Number(e.cost) || 0, 0), jar: String(e.jar || "").slice(0, 40), family: !!e.family,
        entry_date: e.entry_date, deleted: false,
      })));
    } catch { setMessage("That file is not a Cash Book backup."); }
  };

  const s = summarise(entries, month);
  const game = gameState(entries, config, today());
  const power = engine(game, config);
  const jarOptions = allJars(config).filter((j) => !["cash", "loans", "sales", "profit", "family"].includes(j.id));
  const list = entries.filter((e) => !e.deleted && KINDS[e.kind] && e.entry_date.startsWith(month))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || String(b.updated_at).localeCompare(String(a.updated_at)));
  const names = [...new Set(entries.filter((e) => !e.deleted && e.person).map((e) => e.person))];
  const field = { background: c.bg, border: `1px solid ${c.border}`, color: c.text };
  const card = { background: c.surface, border: `1px solid ${c.border}` };
  const chip = "flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold cursor-pointer";

  return (
    <div className="font-body pt-4 pb-8 max-w-xl mx-auto" style={{ color: c.text }}>
      <div className="flex items-center gap-2">
        <button onClick={onBack} aria-label="Back" className="w-9 h-9 rounded-full flex items-center justify-center" style={card}><ArrowLeft size={16} /></button>
        <h1 className="flex-1 text-xl font-bold">Money Quest</h1>
        <button onClick={() => { setMuted(!muted); setMute(!muted); }} aria-label={muted ? "Turn voice on" : "Turn voice off"} className="w-9 h-9 rounded-full flex items-center justify-center" style={card}>{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>
        <button onClick={() => setEditJars((v) => !v)} aria-label="Set up jars" className="w-9 h-9 rounded-full flex items-center justify-center" style={card}><Settings size={15} /></button>
        <select aria-label="Currency" value={cur} className="rounded-lg px-2 py-1.5 text-xs" style={field}
          onChange={(e) => { setCur(e.target.value); try { localStorage.setItem(CURRENCY_KEY, e.target.value); } catch { /* ignore */ } }}>
          {CURRENCIES.map((x) => <option key={x}>{x}</option>)}
        </select>
      </div>

      <div className="mt-3 rounded-xl px-3 py-2.5 flex items-center gap-2 text-xs" style={card}>
        {status === "device" ? <Smartphone size={15} /> : status === "offline" ? <CloudOff size={15} /> : <Cloud size={15} />}
        <span className="flex-1" style={{ color: c.textDim }}>
          {status === "device" && "Saved on this phone only. Deleting the app or clearing browser data erases it."}
          {status === "syncing" && "Saving to your account…"}
          {status === "synced" && "Saved to your account."}
          {status === "offline" && "Saved on this phone. Not yet saved to your account."}
        </span>
        {status === "device" && <button onClick={onSignIn} className="rounded-full px-3 py-1.5 font-semibold shrink-0" style={{ background: c.accent, color: c.accentText }}>Sign in with Google</button>}
        {status === "offline" && <button onClick={sync} className="font-semibold shrink-0" style={{ color: c.accent }}>Retry</button>}
      </div>

      {guestCount > 0 && (
        <div className="mt-2 rounded-xl px-3 py-2.5 flex items-center gap-2 text-xs" style={card}>
          <span className="flex-1">{guestCount} entries were added on this phone before signing in.</span>
          <button onClick={claimGuestEntries} className="rounded-full px-3 py-1.5 font-semibold shrink-0" style={{ background: c.accent, color: c.accentText }}>Add to my account</button>
        </div>
      )}

      {reward && (
        <div key={reward.id} role="status" className="fixed left-4 right-4 top-16 z-50 max-w-md mx-auto rounded-2xl p-3 text-center font-semibold text-sm shadow-lg animate-popover-in" style={{ background: c.accent, color: c.accentText }}>
          <div className="text-2xl animate-bounce">{reward.xp > 0 ? "🪙✨🪙" : "📝"}</div>
          {reward.text}{reward.xp > 0 ? ` · +${reward.xp} XP` : ""}
        </div>
      )}

      {editJars && <JarSettings config={config} cur={cur} c={c} onClose={() => setEditJars(false)}
        onSave={(next) => {
          if (!saveConfig(userId, next)) return setMessage("This phone could not save the jars.");
          setConfig(next); setEditJars(false);
          if (userId) syncConfig(supabase, userId).catch(() => setStatus("offline"));
        }} />}

      <div className="mt-3 rounded-2xl p-4" style={card}>
        <LevelBar state={game} c={c} />
        <div className="text-center mt-3">
          <div className="text-[11px] uppercase tracking-wider" style={{ color: c.textFaint }}>Cash at hand</div>
          <div className="font-mono font-bold text-3xl" style={{ color: game.jars.cash < 0 ? RED : c.text }}>{money(cur, game.jars.cash)}</div>
        </div>
        <div className="mt-2 flex justify-between text-[11px]" style={{ color: c.textDim }}>
          <span>⚙️ Money engine</span><span>{Math.round(power.working * 100)}% lent out · {money(cur, game.onLoan)}</span>
        </div>
        <div className="h-2 rounded-full mt-1 overflow-hidden" style={{ background: c.surfaceHover }}>
          <div className="h-full transition-all duration-700" style={{ width: `${power.working * 100}%`, background: GREEN }} />
        </div>
        <div className="text-[11px] mt-1.5" style={{ color: power.mood === "low" ? RED : power.mood === "idle" ? c.accent : GREEN }}>{power.text}</div>
      </div>

      <div className="grid grid-cols-3 gap-2 mt-3">
        {Object.entries(KINDS).sort(([, a], [, b]) => b.sign - a.sign).map(([key, k]) => (
          <button key={key} onClick={() => { setMessage(""); setForm(blank(key)); }} className="rounded-xl py-2.5 text-[11px] font-semibold"
            style={{ ...card, color: k.sign > 0 ? GREEN : RED }}>{k.label}</button>
        ))}
      </div>

      {message && <div role="alert" className="mt-3 text-xs font-semibold" style={{ color: RED }}>{message}</div>}

      {form && (
        <form onSubmit={submit} className="mt-3 rounded-2xl p-4 space-y-2" style={{ background: c.surface, border: `1px solid ${c.accent}` }}>
          <div className="flex items-center justify-between">
            <strong className="text-sm">{KINDS[form.kind].label}</strong>
            <button type="button" onClick={() => { setForm(null); setMessage(""); }} aria-label="Close"><X size={16} /></button>
          </div>
          <input autoFocus inputMode="decimal" placeholder={`Amount (${cur})`} aria-label="Amount" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full rounded-lg px-3 py-2.5 text-lg font-mono" style={field} />
          {KINDS[form.kind].debt && (
            <>
              <input placeholder="Person's name" aria-label="Person's name" list="cashbook-people" value={form.person} onChange={(e) => setForm({ ...form, person: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field} />
              <datalist id="cashbook-people">{names.map((n) => <option key={n} value={n} />)}</datalist>
            </>
          )}
          {form.kind === "in" && (
            <>
              <select aria-label="Put it in" value={form.jar} onChange={(e) => setForm({ ...form, jar: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field}>
                <option value="">Sale or profit: split into jars</option>
                {jarOptions.map((j) => <option key={j.id} value={j.id}>Put all in {j.name}</option>)}
              </select>
              {!form.jar && <input inputMode="decimal" placeholder="What the goods cost you (optional)" aria-label="Cost" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field} />}
            </>
          )}
          {form.kind === "out" && (
            <select aria-label="Take it from" value={form.jar || "spend"} onChange={(e) => setForm({ ...form, jar: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field}>
              {jarOptions.map((j) => <option key={j.id} value={j.id}>From {splitIcon(j.id)} {j.name}</option>)}
            </select>
          )}
          {(form.kind === "lent" || form.kind === "got_back") && (
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!!form.family} onChange={(e) => setForm({ ...form, family: e.target.checked })} /> Helping family (pays back)</label>
          )}
          {KINDS[form.kind].opens && (
            <input inputMode="decimal" placeholder="Interest % (optional)" aria-label="Interest percent" value={form.interest} onChange={(e) => setForm({ ...form, interest: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field} />
          )}
          <input placeholder="What was it for? (optional)" aria-label="Note" maxLength={200} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field} />
          <input type="date" aria-label="Date" value={form.entry_date} onChange={(e) => setForm({ ...form, entry_date: e.target.value })} className="w-full rounded-lg px-3 py-2 text-sm" style={field} />
          <div className="flex gap-2">
            <button type="submit" className="flex-1 rounded-full py-2.5 text-sm font-semibold" style={{ background: c.accent, color: c.accentText }}>Save</button>
            {form.id && <button type="button" onClick={remove} aria-label="Delete entry" className="rounded-full px-4" style={{ border: `1px solid ${RED}`, color: RED }}><Trash2 size={15} /></button>}
          </div>
        </form>
      )}

      <h2 className="text-sm font-bold mt-4 mb-1.5">Your jars</h2>
      <Jars config={config} balances={game.jars} cur={cur} c={c} />
      {config.asOf && <div className="text-[10px] mt-1" style={{ color: c.textFaint }}>Jars count entries dated from {config.asOf}.</div>}

      <h2 className="text-sm font-bold mt-4 mb-1.5">This week's quests <span className="font-normal text-[11px]" style={{ color: c.textFaint }}>+50 XP each</span></h2>
      {game.quests.map((q) => (
        <div key={q.id} className="rounded-xl px-3 py-2 mb-1.5" style={card}>
          <div className="flex justify-between text-xs"><span>{q.done ? "✅" : "🎯"} {q.label}</span><span className="font-mono">{q.have}/{q.goal}</span></div>
          <div className="h-1.5 rounded-full mt-1 overflow-hidden" style={{ background: c.surfaceHover }}><div className="h-full" style={{ width: `${(q.have / q.goal) * 100}%`, background: c.accent }} /></div>
        </div>
      ))}
      <div className="flex gap-2 overflow-x-auto no-scrollbar mt-2">
        {game.badges.map((b) => (
          <div key={b.name} className="shrink-0 w-20 rounded-xl p-2 text-center" style={{ ...card, opacity: b.got ? 1 : 0.35 }}>
            <div className="text-xl">{b.icon}</div><div className="text-[9px] leading-tight mt-0.5">{b.name}</div>
          </div>
        ))}
      </div>

      <div className="flex justify-between items-center gap-2 mt-4 text-xs">
        <input type="month" aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value || today().slice(0, 7))} className="rounded-lg px-2 py-1" style={field} />
        <span className="font-mono"><span style={{ color: GREEN }}>{money(cur, s.monthIn)}</span> in · <span style={{ color: RED }}>{money(cur, s.monthOut)}</span> out</span>
      </div>

      {[["Owes me", s.owedToMe, "got_back"], ["I owe", s.iOwe, "paid_back"]].map(([title, people, kind]) => people.length > 0 && (
        <div key={title} className="mt-4">
          <h2 className="text-sm font-bold mb-1.5">{title}</h2>
          {people.map((p) => (
            <button key={p.name} onClick={() => { setMessage(""); setForm({ ...blank(kind), person: p.name, amount: String(p.due), family: p.family }); }}
              className="w-full flex justify-between rounded-xl px-3 py-2.5 mb-1.5 text-sm text-left" style={card}>
              <span className="truncate">{p.name}</span><span className="font-mono font-semibold">{money(cur, p.due)}</span>
            </button>
          ))}
        </div>
      ))}

      <h2 className="text-sm font-bold mt-4 mb-1.5">Entries</h2>
      {list.length === 0 && <div className="text-xs" style={{ color: c.textFaint }}>Nothing this month. Tap a button above to add your first entry.</div>}
      {list.map((e) => (
        <button key={e.id} onClick={() => { setMessage(""); setForm({ ...e, amount: String(e.amount), interest: e.interest ? String(e.interest) : "", cost: e.cost ? String(e.cost) : "", jar: e.jar || "", family: !!e.family }); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 mb-1.5 text-left" style={card}>
          <span className="flex-1 min-w-0">
            <span className="block text-sm truncate">{e.note || e.person || KINDS[e.kind].label}</span>
            <span className="block text-[10px]" style={{ color: c.textFaint }}>{e.entry_date} · {KINDS[e.kind].label}{e.person ? ` · ${e.person}` : ""}</span>
          </span>
          <span className="font-mono text-sm font-semibold" style={{ color: KINDS[e.kind].sign > 0 ? GREEN : RED }}>{money(cur, KINDS[e.kind].sign * e.amount)}</span>
        </button>
      ))}

      <div className="flex flex-wrap gap-2 mt-4">
        <button className={chip} style={card} onClick={() => download("cash-book.csv", "\uFEFF" + toCsv(entries), "text/csv")}><Download size={13} /> Excel (CSV)</button>
        <button className={chip} style={card} onClick={() => download("cash-book-backup.json", JSON.stringify(entries.filter((e) => !e.deleted)), "application/json")}><Download size={13} /> Backup</button>
        <label className={chip} style={card}><Upload size={13} /> Restore<input type="file" accept=".json,application/json" className="hidden" onChange={restore} /></label>
      </div>
    </div>
  );
}

function blank(kind) {
  return { kind, amount: "", person: "", note: "", interest: "", cost: "", jar: "", family: false, entry_date: today() };
}
