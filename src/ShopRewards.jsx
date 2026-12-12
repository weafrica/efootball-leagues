// Rewards: loyalty points + store credit.
//  - useRewards(session): the signed-in shopper's balances and the rules.
//  - planRewards(): the same arithmetic the server uses at checkout, so the
//    total the shopper sees is the total they pay.
//  - RewardsBox: the "use credit / use points" choices inside checkout.
//  - RewardsPage: balances, how it works and recent activity.
//  - RewardsAdminPanel: owner switches it on, sets the rules, looks up a
//    customer by email and adds / removes store credit or points.
import React, { useState, useEffect, useCallback } from "react";
import { supabase } from "./supabaseClient";
import { Star, Wallet } from "lucide-react";

const GOLD = "#D4A017";
const money = (n) => `R${Number(n || 0).toLocaleString("en-ZA", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const r2 = (n) => Math.round(n * 100) / 100;

export function useRewards(session) {
  const [data, setData] = useState(null);
  const uid = session?.user?.id || null;
  const reload = useCallback(async () => {
    if (!uid) { setData(null); return; }
    const { data: d, error } = await supabase.rpc("shop_my_rewards");
    setData(!error && d && d.signed_in ? d : null);
  }, [uid]);
  useEffect(() => { reload(); }, [reload]);
  return [data, reload];
}

// remaining = what is still owed after discounts, delivery and any gift card.
// Points are applied first (capped to a share of the order), then credit.
export function planRewards(rw, remaining, usePoints, useCredit) {
  const out = { points: 0, pointsAmount: 0, credit: 0, due: Math.max(0, remaining) };
  if (!rw || remaining <= 0) return out;
  let rem = remaining;
  if (usePoints && rw.enabled && rw.points >= rw.min_redeem_points) {
    const cap = Math.floor(rem * rw.max_redeem_percent + 1e-9) / 100;
    const pts = Math.min(rw.points, Math.floor((cap / Number(rw.rand_per_100_points)) * 100 + 1e-9));
    if (pts >= rw.min_redeem_points) {
      out.points = pts;
      out.pointsAmount = Math.min(rem, r2((pts * Number(rw.rand_per_100_points)) / 100));
      rem = r2(rem - out.pointsAmount);
    }
  }
  if (useCredit && rw.credit > 0) {
    out.credit = Math.max(0, Math.min(Number(rw.credit), rem));
    rem = r2(rem - out.credit);
  }
  out.due = Math.max(0, r2(rem));
  return out;
}

export function RewardsBox({ rewards, usePoints, setUsePoints, useCredit, setUseCredit, plan, c }) {
  if (!rewards) return null;
  const canPoints = rewards.enabled && rewards.points >= rewards.min_redeem_points;
  const canCredit = rewards.credit > 0;
  if (!canPoints && !canCredit) return null;
  const row = "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 mb-2 cursor-pointer";
  return (
    <div className="mb-3" data-testid="rewards-box">
      {canCredit && (
        <label className={row} style={{ background: c.surface, borderColor: useCredit ? GOLD : c.border }}>
          <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} data-testid="use-credit" />
          <Wallet size={15} style={{ color: GOLD }} />
          <span className="font-body text-sm flex-1">Use store credit <span style={{ color: c.textDim }}>({money(rewards.credit)} available)</span></span>
        </label>
      )}
      {canPoints && (
        <label className={row} style={{ background: c.surface, borderColor: usePoints ? GOLD : c.border }}>
          <input type="checkbox" checked={usePoints} onChange={(e) => setUsePoints(e.target.checked)} data-testid="use-points" />
          <Star size={15} style={{ color: GOLD }} />
          <span className="font-body text-sm flex-1">Use points <span style={{ color: c.textDim }}>({rewards.points.toLocaleString("en-ZA")} points = {money((rewards.points * Number(rewards.rand_per_100_points)) / 100)}; up to {rewards.max_redeem_percent}% of an order)</span></span>
        </label>
      )}
      {usePoints && canPoints && plan.points === 0 && (
        <div className="font-body text-xs px-1" style={{ color: c.textDim }}>This order is too small to use {rewards.min_redeem_points}+ points on.</div>
      )}
    </div>
  );
}

const REASON = {
  earned: "Earned on an order", redeemed: "Used at checkout", restored: "Given back (order cancelled)", reversed: "Taken back (order cancelled)",
  adjusted: "Adjusted by the shop", issued: "Added by the shop", spent: "Used at checkout", refunded: "Given back (order cancelled)",
};

export function RewardsPage({ rewards, onShop, c }) {
  if (!rewards) return <div className="font-body text-sm py-10 text-center" style={{ color: c.textDim }}>Sign in to see your points and store credit.</div>;
  const per100 = Number(rewards.rand_per_100_points);
  return (
    <div data-testid="rewards-page">
      <div className="grid grid-cols-2 gap-2.5 mb-4">
        <div className="rounded-2xl border p-4" style={{ background: c.surface, borderColor: c.border }}>
          <div className="font-body text-xs flex items-center gap-1.5 mb-1" style={{ color: c.textDim }}><Star size={13} style={{ color: GOLD }} /> Points</div>
          <div className="font-mono text-2xl font-bold" data-testid="pts-balance">{rewards.points.toLocaleString("en-ZA")}</div>
          <div className="font-body text-xs" style={{ color: c.textFaint }}>worth {money((rewards.points * per100) / 100)}</div>
        </div>
        <div className="rounded-2xl border p-4" style={{ background: c.surface, borderColor: c.border }}>
          <div className="font-body text-xs flex items-center gap-1.5 mb-1" style={{ color: c.textDim }}><Wallet size={13} style={{ color: GOLD }} /> Store credit</div>
          <div className="font-mono text-2xl font-bold" data-testid="credit-balance">{money(rewards.credit)}</div>
          <div className="font-body text-xs" style={{ color: c.textFaint }}>use it at checkout</div>
        </div>
      </div>
      {rewards.enabled && (
        <p className="font-body text-sm mb-4" style={{ color: c.textDim }}>
          Earn {rewards.points_per_r100} points for every R100 you pay. Every 100 points is worth {money(per100)} off a later order
          (from {rewards.min_redeem_points} points, up to {rewards.max_redeem_percent}% of an order). Points are added once your order is paid
          and are taken back if it is cancelled or refunded.
        </p>
      )}
      <div className="font-body text-xs font-semibold mb-1.5 uppercase tracking-wide" style={{ color: c.textFaint }}>Recent activity</div>
      {rewards.history.length === 0 && <div className="font-body text-sm" style={{ color: c.textDim }}>Nothing yet.</div>}
      <div className="space-y-1.5">
        {rewards.history.map((h, i) => (
          <div key={i} className="flex items-center justify-between rounded-lg border px-3 py-2 font-body text-sm" style={{ background: c.surface, borderColor: c.border }}>
            <div className="min-w-0">
              <div className="truncate">{h.note || REASON[h.reason] || h.reason}</div>
              <div className="text-[11px]" style={{ color: c.textFaint }}>{h.kind === "points" ? "Points" : "Store credit"} · {new Date(h.at).toLocaleDateString("en-ZA")}</div>
            </div>
            <div className="font-mono font-semibold shrink-0" style={{ color: h.delta > 0 ? c.greenText : c.text }}>
              {h.delta > 0 ? "+" : "−"}{h.kind === "points" ? Math.abs(h.delta).toLocaleString("en-ZA") : money(Math.abs(h.delta))}
            </div>
          </div>
        ))}
      </div>
      {onShop && <button onClick={onShop} className="w-full mt-5 font-body text-sm font-semibold py-3 rounded-full" style={{ background: GOLD, color: "#1a1200" }}>Back to the shop</button>}
    </div>
  );
}

export function RewardsAdminPanel({ showToast, c }) {
  const [s, setS] = useState(null);
  const [saving, setSaving] = useState(false);
  const [email, setEmail] = useState("");
  const [cust, setCust] = useState(null);
  const [credit, setCredit] = useState("");
  const [points, setPoints] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const st = { background: c.surface, borderColor: c.border, color: c.text };
  const inputCls = "w-full border rounded-lg px-3 py-2 font-body text-sm outline-none";

  useEffect(() => {
    supabase.from("shop_loyalty_settings").select("*").maybeSingle().then(({ data }) => { if (data) setS({ ...data }); });
  }, []);
  if (!s) return null;
  const set = (k, v) => setS((x) => ({ ...x, [k]: v }));

  const saveSettings = async () => {
    setSaving(true);
    const { error } = await supabase.rpc("admin_save_loyalty_settings", {
      p_enabled: !!s.enabled, p_points_per_r100: Number(s.points_per_r100), p_rand_per_100_points: Number(s.rand_per_100_points),
      p_min_redeem_points: Number(s.min_redeem_points), p_max_redeem_percent: Number(s.max_redeem_percent),
    });
    setSaving(false);
    showToast(error ? `Couldn't save: ${error.message}` : "Rewards settings saved.");
  };
  const find = async () => {
    setBusy(true); setCust(null);
    const { data, error } = await supabase.rpc("admin_find_shop_customer", { p_email: email });
    setBusy(false);
    if (error) return showToast(error.message);
    if (!data?.found) return showToast("No account with that email.");
    setCust(data);
  };
  const adjust = async (kind) => {
    const raw = kind === "credit" ? credit : points;
    const n = Number(raw);
    if (!raw || !Number.isFinite(n) || n === 0) return showToast(kind === "credit" ? "Enter a rand amount (use a minus to remove)." : "Enter points (use a minus to remove).");
    setBusy(true);
    const { data, error } = kind === "credit"
      ? await supabase.rpc("admin_adjust_shop_credit", { p_user: cust.user_id, p_amount: n, p_note: note.trim() || null })
      : await supabase.rpc("admin_adjust_shop_points", { p_user: cust.user_id, p_points: Math.trunc(n), p_note: note.trim() || null });
    setBusy(false);
    if (error) return showToast(error.message);
    setCust((x) => ({ ...x, [kind]: data }));
    kind === "credit" ? setCredit("") : setPoints("");
    showToast(kind === "credit" ? `Store credit is now ${money(data)}.` : `Points are now ${data}.`);
  };

  return (
    <div className="rounded-2xl border p-3.5 mb-4" style={{ background: c.surface, borderColor: c.border }} data-testid="rewards-admin">
      <div className="font-body text-sm font-bold mb-2 flex items-center gap-1.5"><Star size={15} style={{ color: GOLD }} /> Rewards (points &amp; store credit)</div>
      <label className="flex items-center gap-2 font-body text-sm mb-2">
        <input type="checkbox" checked={!!s.enabled} onChange={(e) => set("enabled", e.target.checked)} data-testid="rw-enabled" />
        Loyalty points switched on <span style={{ color: c.textFaint }}>(store credit works either way)</span>
      </label>
      <div className="grid grid-cols-2 gap-2 mb-2 font-body text-xs" style={{ color: c.textDim }}>
        <label>Points earned per R100 paid<input value={s.points_per_r100} onChange={(e) => set("points_per_r100", e.target.value)} inputMode="numeric" className={inputCls + " mt-1"} style={st} /></label>
        <label>Rand value of 100 points<input value={s.rand_per_100_points} onChange={(e) => set("rand_per_100_points", e.target.value)} inputMode="decimal" className={inputCls + " mt-1"} style={st} /></label>
        <label>Minimum points to redeem<input value={s.min_redeem_points} onChange={(e) => set("min_redeem_points", e.target.value)} inputMode="numeric" className={inputCls + " mt-1"} style={st} /></label>
        <label>Max % of an order payable with points<input value={s.max_redeem_percent} onChange={(e) => set("max_redeem_percent", e.target.value)} inputMode="numeric" className={inputCls + " mt-1"} style={st} /></label>
      </div>
      <div className="font-body text-[11px] mb-2" style={{ color: c.textFaint }}>
        Example: {s.points_per_r100} points per R100 and 100 points = {money(s.rand_per_100_points)} gives back about {Number(s.points_per_r100) && Number(s.rand_per_100_points) ? (Number(s.points_per_r100) * Number(s.rand_per_100_points) / 100 * 100 / 100).toFixed(1) : 0}% of what a customer spends.
      </div>
      <button onClick={saveSettings} disabled={saving} className="font-body text-sm font-semibold px-4 py-2 rounded-full mb-4" style={{ background: GOLD, color: "#1a1200", opacity: saving ? 0.6 : 1 }}>{saving ? "Saving…" : "Save rewards settings"}</button>

      <div className="font-body text-xs font-semibold mb-1.5" style={{ color: c.textDim }}>Look up a customer</div>
      <div className="flex gap-2 mb-2">
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="customer@email.com" className={inputCls} style={st} data-testid="rw-email" />
        <button onClick={find} disabled={busy} className="font-body text-sm font-semibold px-4 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>Find</button>
      </div>
      {cust && (
        <div data-testid="rw-customer" className="rounded-xl border p-3" style={{ borderColor: c.border }}>
          <div className="font-body text-sm font-semibold mb-0.5">{cust.email}</div>
          <div className="font-body text-xs mb-2" style={{ color: c.textDim }}>Store credit {money(cust.credit)} · {Number(cust.points).toLocaleString("en-ZA")} points</div>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (the customer sees this)" className={inputCls + " mb-2"} style={st} />
          <div className="flex gap-2 mb-2">
            <input value={credit} onChange={(e) => setCredit(e.target.value)} inputMode="decimal" placeholder="Credit R (e.g. 100 or -50)" className={inputCls} style={st} data-testid="rw-credit" />
            <button onClick={() => adjust("credit")} disabled={busy} className="font-body text-sm font-semibold px-4 rounded-full shrink-0" style={{ background: GOLD, color: "#1a1200" }}>Apply</button>
          </div>
          <div className="flex gap-2">
            <input value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" placeholder="Points (e.g. 200 or -100)" className={inputCls} style={st} />
            <button onClick={() => adjust("points")} disabled={busy} className="font-body text-sm font-semibold px-4 rounded-full shrink-0" style={{ background: GOLD, color: "#1a1200" }}>Apply</button>
          </div>
        </div>
      )}
    </div>
  );
}
