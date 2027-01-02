import React, { useState } from "react";
import { FIXED_JARS, splitIcon } from "./game.js";

export const money = (cur, n) => `${n < 0 ? "-" : ""}${cur}${Math.abs(n).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const allJars = (config) => [
  ...FIXED_JARS,
  ...config.splits.map((s) => ({ id: s.id, name: s.name, pct: s.pct, icon: splitIcon(s.id) })),
];

export function LevelBar({ state, c }) {
  return (
    <div>
      <div className="flex justify-between text-xs font-semibold" style={{ color: c.text }}>
        <span>Level {state.level} · {state.title}</span>
        <span style={{ color: c.accent }}>{state.xp} XP{state.streak > 0 ? ` · 🔥 ${state.streak}` : ""}</span>
      </div>
      <div className="h-2.5 rounded-full mt-1 overflow-hidden" style={{ background: c.surfaceHover }}>
        <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.max(4, state.progress * 100)}%`, background: c.accent }} />
      </div>
      <div className="text-[10px] mt-0.5" style={{ color: c.textFaint }}>{state.toNext} XP to level {state.level + 1}</div>
    </div>
  );
}

export function Jars({ config, balances, cur, c, scroll }) {
  return (
    <div className={scroll ? "flex gap-2 overflow-x-auto no-scrollbar" : "grid grid-cols-2 sm:grid-cols-3 gap-2"}>
      {allJars(config).map((j) => (
        <div key={j.id} className={`rounded-xl px-3 py-2 ${scroll ? "shrink-0 min-w-[108px]" : ""}`} style={{ background: scroll ? c.surfaceHover : c.surface, border: `1px solid ${c.border}` }}>
          <div className="text-[10px] truncate" style={{ color: c.textDim }}>{j.icon} {j.name}{j.pct > 0 ? ` · ${j.pct}%` : ""}</div>
          <div className="font-mono font-bold text-sm" style={{ color: (balances[j.id] || 0) < 0 ? "#ef4444" : c.text }}>{money(cur, balances[j.id] || 0)}</div>
        </div>
      ))}
    </div>
  );
}

// Names, shares, opening balances and the cash to keep ready.
export function JarSettings({ config, cur, c, onSave, onClose }) {
  const [ready, setReady] = useState(String(config.ready ?? ""));
  const [asOf, setAsOf] = useState(config.asOf || "");
  const [splits, setSplits] = useState(config.splits.map((s) => ({ ...s, pct: String(s.pct) })));
  const [open, setOpen] = useState(() => Object.fromEntries(allJars(config).map((j) => [j.id, String(config.open?.[j.id] ?? "")])));
  const [error, setError] = useState("");
  const field = { background: c.bg, border: `1px solid ${c.border}`, color: c.text };
  const number = (t) => { const n = Number(String(t).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };

  const save = (ev) => {
    ev.preventDefault();
    const shares = splits.map((s) => ({ id: s.id, name: s.name.trim().slice(0, 30) || s.id, pct: number(s.pct || 0) }));
    if (shares.some((s) => !(s.pct >= 0)) || Math.round(shares.reduce((a, s) => a + s.pct, 0)) !== 100) return setError("The profit shares must add up to 100%.");
    const values = Object.fromEntries(Object.entries(open).map(([k, v]) => [k, number(v || 0)]));
    if (Object.values(values).some(Number.isNaN) || !(number(ready || 0) >= 0)) return setError("Please type numbers only.");
    onSave({ asOf, ready: number(ready || 0), splits: shares, open: values });
  };

  return (
    <form onSubmit={save} className="mt-3 rounded-2xl p-4 space-y-2 text-xs" style={{ background: c.surface, border: `1px solid ${c.accent}` }}>
      <strong className="text-sm">Set up your jars</strong>
      <label className="flex items-center justify-between gap-2">Keep ready to lend ({cur})
        <input inputMode="decimal" value={ready} onChange={(e) => setReady(e.target.value)} className="w-28 rounded-lg px-2 py-1.5" style={field} />
      </label>
      <label className="flex items-center justify-between gap-2">Opening balances as on
        <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="w-36 rounded-lg px-2 py-1.5" style={field} />
      </label>
      <div className="font-semibold pt-1">Profit shares (name, %)</div>
      {splits.map((s, i) => (
        <div key={s.id} className="flex gap-2">
          <input aria-label={`${s.id} name`} value={s.name} onChange={(e) => setSplits(splits.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} className="flex-1 min-w-0 rounded-lg px-2 py-1.5" style={field} />
          <input aria-label={`${s.id} percent`} inputMode="decimal" value={s.pct} onChange={(e) => setSplits(splits.map((x, n) => (n === i ? { ...x, pct: e.target.value } : x)))} className="w-16 rounded-lg px-2 py-1.5" style={field} />
        </div>
      ))}
      <div className="font-semibold pt-1">Opening balances</div>
      {allJars(config).map((j) => (
        <label key={j.id} className="flex items-center justify-between gap-2">{j.icon} {j.name}
          <input inputMode="text" value={open[j.id]} onChange={(e) => setOpen({ ...open, [j.id]: e.target.value })} className="w-28 rounded-lg px-2 py-1.5" style={field} />
        </label>
      ))}
      {error && <div role="alert" style={{ color: "#ef4444" }}>{error}</div>}
      <div className="flex gap-2">
        <button type="submit" className="flex-1 rounded-full py-2.5 text-sm font-semibold" style={{ background: c.accent, color: c.accentText }}>Save jars</button>
        <button type="button" onClick={onClose} className="rounded-full px-4" style={{ border: `1px solid ${c.border}` }}>Cancel</button>
      </div>
    </form>
  );
}
