// Bulk edit: change prices and stock for many products on one screen.
//  - Edit any Price / Was price / Stock cell directly; changed rows are marked.
//  - Or use the tools bar to move every product currently shown by a percentage
//    (with optional rounding) or to set / add to stock.
//  - Search and department filters decide which products are "shown", so the
//    tools only touch what you can see. Nothing is saved until "Save changes",
//    and only products that actually changed are sent. A row that fails stays
//    marked so it can be retried.
import React, { useState, useMemo } from "react";
import { supabase } from "./supabaseClient";
import { X, Loader2, Check, AlertCircle } from "lucide-react";

const GOLD = "#D4A017";
const CONCURRENCY = 5;

// New price after a percentage change, optionally rounded. Never below 0.
//   rounding: "none" | "1" (nearest rand) | "5" (nearest R5) | "9" (ends in 9, e.g. 149)
export function applyPercent(price, pct, rounding = "none") {
  const n = Number(price);
  const p = Number(pct);
  if (!Number.isFinite(n) || !Number.isFinite(p)) return price;
  let v = n * (1 + p / 100);
  if (rounding === "1") v = Math.round(v);
  else if (rounding === "5") v = Math.round(v / 5) * 5;
  else if (rounding === "9") v = Math.max(0, Math.round(v / 10) * 10 - 1);
  else v = Math.round(v * 100) / 100;
  return Math.max(0, v);
}

const num = (v) => (v === "" || v === null || v === undefined ? "" : String(v));
export function rowProblem(r) {
  if (r.price === "" || !Number.isFinite(Number(r.price)) || Number(r.price) < 0) return "Price must be a number";
  if (r.was !== "" && (!Number.isFinite(Number(r.was)) || Number(r.was) < 0)) return "Was price must be a number";
  if (!r.hasOptions && (r.stock === "" || !Number.isInteger(Number(r.stock)) || Number(r.stock) < 0)) return "Stock must be a whole number";
  return "";
}
export function isChanged(r) {
  return num(r.price) !== num(r.orig.price) || num(r.was) !== num(r.orig.was) || (!r.hasOptions && num(r.stock) !== num(r.orig.stock));
}

export default function BulkEditModal({ products, departments, deptsOf, onClose, onDone, showToast, c }) {
  const [rows, setRows] = useState(() => (products || []).map((p) => {
    const orig = { price: num(p.price), was: num(p.compare_at_price), stock: num(p.stock_qty ?? 0) };
    return { id: p.id, name: p.name, sku: p.sku || "", deptIds: deptsOf ? deptsOf(p) : (p.department_id ? [p.department_id] : []), quoteOnly: !!p.quote_only,
      hasOptions: (p.variants || []).some((v) => v.active !== false) || (p.bundle || []).length > 0, price: orig.price, was: orig.was, stock: orig.stock, orig, state: "" };
  }));
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("all");
  const [pct, setPct] = useState("");
  const [rounding, setRounding] = useState("none");
  const [stockVal, setStockVal] = useState("");
  const [busy, setBusy] = useState(false);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => (dept === "all" || r.deptIds.includes(dept)) && (!s || r.name.toLowerCase().includes(s) || r.sku.toLowerCase().includes(s)));
  }, [rows, q, dept]);
  const changed = rows.filter(isChanged);
  const invalid = changed.filter((r) => rowProblem(r));

  const edit = (id, patch) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch, state: "" } : r)));
  const forShown = (fn) => { const ids = new Set(shown.map((r) => r.id)); setRows((rs) => rs.map((r) => (ids.has(r.id) ? { ...r, ...fn(r), state: "" } : r))); };
  const applyPrices = () => {
    if (pct === "" || !Number.isFinite(Number(pct))) return;
    forShown((r) => (r.quoteOnly || r.price === "" ? {} : { price: String(applyPercent(r.price, pct, rounding)) }));
  };
  const setStock = (mode) => {
    if (stockVal === "" || !Number.isInteger(Number(stockVal))) return;
    const n = Number(stockVal);
    forShown((r) => (r.hasOptions ? {} : { stock: String(Math.max(0, mode === "add" ? (Number(r.stock) || 0) + n : n)) }));
  };
  const revertAll = () => setRows((rs) => rs.map((r) => ({ ...r, price: r.orig.price, was: r.orig.was, stock: r.orig.stock, state: "" })));

  const save = async () => {
    if (busy || !changed.length || invalid.length) return;
    setBusy(true);
    const queue = changed.slice();
    let ok = 0, fail = 0;
    const worker = async () => {
      while (queue.length) {
        const r = queue.shift();
        const patch = { price: Number(r.price), compare_at_price: r.was === "" ? null : Number(r.was) };
        if (!r.hasOptions) patch.stock_qty = Number(r.stock);
        let error = null;
        try { ({ error } = await supabase.from("shop_products").update(patch).eq("id", r.id)); } catch (e) { error = e; }
        if (error) { fail++; setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, state: "error", err: error.message || "Failed" } : x))); }
        else { ok++; setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, orig: { price: r.price, was: r.was, stock: r.hasOptions ? x.orig.stock : r.stock }, state: "saved" } : x))); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    setBusy(false);
    if (ok) onDone?.();
    if (fail) showToast?.(`${ok} saved, ${fail} failed — the failed rows are marked, tap Save again to retry.`);
    else { showToast?.(`${ok} product${ok === 1 ? "" : "s"} updated.`); onClose(); }
  };

  const input = "w-full border rounded-lg px-2 py-1.5 font-body text-sm outline-none";
  const istyle = (bad, dirty) => ({ background: c.surface, borderColor: bad ? c.red : dirty ? GOLD : c.border, color: c.text });

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: "rgba(0,0,0,0.6)" }} onClick={() => !busy && onClose()}>
      <div data-testid="bulk-edit" className="w-full sm:max-w-3xl sm:rounded-2xl rounded-t-2xl p-4 max-h-[92vh] overflow-y-auto" style={{ background: c.bg }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display font-bold text-lg" style={{ color: c.text }}>Bulk edit prices &amp; stock</h2>
          <button onClick={() => !busy && onClose()} aria-label="Close"><X size={18} style={{ color: c.textDim }} /></button>
        </div>

        <div className="flex gap-2 mb-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or SKU" className={input} style={istyle()} />
          <select value={dept} onChange={(e) => setDept(e.target.value)} className={input + " max-w-[40%]"} style={istyle()}>
            <option value="all">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>

        <div className="rounded-xl border p-2.5 mb-3 space-y-2 font-body text-xs" style={{ borderColor: c.border, background: c.surface, color: c.textDim }}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold" style={{ color: c.text }}>Prices of the {shown.length} shown:</span>
            <input value={pct} onChange={(e) => setPct(e.target.value)} inputMode="decimal" placeholder="% e.g. 10 or -5" data-testid="pct" className={input + " !w-28"} style={istyle()} />
            <select value={rounding} onChange={(e) => setRounding(e.target.value)} className={input + " !w-auto"} style={istyle()}>
              <option value="none">No rounding</option><option value="1">Nearest R1</option><option value="5">Nearest R5</option><option value="9">Ends in 9</option>
            </select>
            <button onClick={applyPrices} data-testid="apply-pct" className="px-3 py-1.5 rounded-full font-semibold" style={{ background: GOLD, color: "#1a1200" }}>Apply</button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold" style={{ color: c.text }}>Stock of the {shown.length} shown:</span>
            <input value={stockVal} onChange={(e) => setStockVal(e.target.value)} inputMode="numeric" placeholder="Quantity" className={input + " !w-24"} style={istyle()} />
            <button onClick={() => setStock("set")} className="px-3 py-1.5 rounded-full font-semibold" style={{ background: c.surfaceHover, color: c.text }}>Set to</button>
            <button onClick={() => setStock("add")} className="px-3 py-1.5 rounded-full font-semibold" style={{ background: c.surfaceHover, color: c.text }}>Add</button>
          </div>
          <div>Products with options (sizes, colours) or bundles keep their stock set elsewhere; edit it from the product itself. Quote-only products are skipped by the % tool.</div>
        </div>

        <div className="grid grid-cols-[1fr_5.5rem_5.5rem_4.5rem] gap-1.5 px-1 mb-1 font-body text-[11px] font-semibold" style={{ color: c.textDim }}>
          <div>Product</div><div>Price (R)</div><div>Was (R)</div><div>Stock</div>
        </div>
        <div className="space-y-1.5">
          {shown.map((r) => {
            const bad = isChanged(r) && rowProblem(r);
            const d = isChanged(r);
            return (
              <div key={r.id} data-testid="be-row" className="grid grid-cols-[1fr_5.5rem_5.5rem_4.5rem] gap-1.5 items-center rounded-lg p-1.5 border" style={{ borderColor: r.state === "error" ? c.red : d ? GOLD : c.border, background: c.surface }}>
                <div className="min-w-0">
                  <div className="font-body text-sm font-semibold truncate" style={{ color: c.text }}>{r.name}</div>
                  <div className="font-body text-[10px] truncate" style={{ color: r.state === "error" || bad ? c.red : c.textFaint }}>
                    {r.state === "error" ? r.err : bad ? bad : r.state === "saved" ? "Saved" : r.sku}
                  </div>
                </div>
                <input value={r.price} onChange={(e) => edit(r.id, { price: e.target.value })} inputMode="decimal" aria-label={`${r.name} price`} className={input} style={istyle(bad && /Price/.test(bad) && !/Was/.test(bad), r.price !== r.orig.price)} />
                <input value={r.was} onChange={(e) => edit(r.id, { was: e.target.value })} inputMode="decimal" aria-label={`${r.name} was price`} className={input} style={istyle(bad && /Was/.test(bad), r.was !== r.orig.was)} />
                {r.hasOptions
                  ? <div className="font-body text-[10px] text-center" style={{ color: c.textFaint }}>set elsewhere</div>
                  : <input value={r.stock} onChange={(e) => edit(r.id, { stock: e.target.value })} inputMode="numeric" aria-label={`${r.name} stock`} className={input} style={istyle(bad && /Stock/.test(bad), r.stock !== r.orig.stock)} />}
              </div>
            );
          })}
          {!shown.length && <div className="font-body text-sm text-center py-6" style={{ color: c.textDim }}>No products match.</div>}
        </div>

        <div className="sticky bottom-0 pt-3 mt-3 flex items-center gap-2" style={{ background: c.bg }}>
          <button onClick={revertAll} disabled={busy || !changed.length} className="font-body text-sm font-semibold px-4 py-3 rounded-full" style={{ background: c.surfaceHover, color: c.text, opacity: changed.length ? 1 : 0.5 }}>Undo all</button>
          <button onClick={save} disabled={busy || !changed.length || invalid.length > 0} data-testid="be-save" className="flex-1 font-body text-sm font-semibold py-3 rounded-full flex items-center justify-center gap-1.5" style={{ background: GOLD, color: "#1a1200", opacity: busy || !changed.length || invalid.length ? 0.6 : 1 }}>
            {busy ? <><Loader2 size={15} className="animate-spin" /> Saving…</> : invalid.length ? <><AlertCircle size={15} /> Fix {invalid.length} row{invalid.length === 1 ? "" : "s"}</> : <><Check size={15} /> {changed.length ? `Save ${changed.length} change${changed.length === 1 ? "" : "s"}` : "No changes yet"}</>}
          </button>
        </div>
      </div>
    </div>
  );
}
