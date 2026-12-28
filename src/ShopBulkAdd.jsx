// Bulk add: put many products into the shop in one go.
//  - Pick several photos at once and each becomes a row (name from the file name),
//    or paste lines from a spreadsheet: "Name, Price, Stock, SKU".
//  - Fill in name / price / stock per row, pick a department for all of them,
//    then "Add all". Photos upload a few at a time; a row that fails keeps its
//    place and can be retried without creating a duplicate product.
import { holdAwake, notifyIfAway } from "./utils/keepAwake.js";
import React, { useState, useRef } from "react";
import { supabase } from "./supabaseClient";
import { uploadPhoto, preloadPhoto } from "./utils/photoUpload";
import { newId } from "./utils/newId.js";
import { X, ImagePlus, Trash2, Check, Loader2, AlertCircle } from "lucide-react";

const GOLD = "#D4A017";
const CONCURRENCY = 3;
let rowSeq = 0;

// "IMG_2041-red_kit.jpg" -> "IMG 2041 red kit" (the admin tidies it up in the row).
export function nameFromFile(filename) {
  return String(filename || "").replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

// Parse pasted spreadsheet/CSV text into rows. Accepts tab, semicolon or comma
// separated lines; columns are Name, Price, Stock, SKU. A header line is skipped.
export function parsePastedProducts(text) {
  const out = [];
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const sep = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
    const cells = line.split(sep).map((x) => x.trim().replace(/^"|"$/g, ""));
    const price = (cells[1] || "").replace(/[^\d.,-]/g, "").replace(",", ".");
    if (i === 0 && /name|product/i.test(cells[0] || "") && (cells[1] === undefined || Number.isNaN(Number(price)) || price === "")) return; // header row
    if (!cells[0]) return;
    out.push({ name: cells[0].slice(0, 120), price, stock: (cells[2] || "").replace(/[^\d]/g, ""), sku: (cells[3] || "").slice(0, 60) });
  });
  return out;
}

export function rowProblem(r) {
  if (!r.name.trim()) return "Needs a name";
  const p = Number(r.price);
  if (r.price === "" || Number.isNaN(p) || p < 0) return "Needs a price";
  return "";
}

export default function BulkAddModal({ departments = [], onClose, onDone, showToast, c }) {
  const [rows, setRows] = useState([]);
  const [deptId, setDeptId] = useState("");
  const [active, setActive] = useState(true);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const rowsRef = useRef([]); rowsRef.current = rows;
  const inputStyle = { background: c.surface, borderColor: c.border, color: c.text };
  const inputCls = "border rounded-lg px-2.5 py-2 font-body text-sm outline-none min-w-0";

  const patch = (id, change) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const addPhotos = (files) => {
    const list = Array.from(files || []).filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic)$/i.test(f.name));
    list.forEach((f) => preloadPhoto("shop-photos", f)); // uploading begins now, while the prices are being typed
    setRows((rs) => [...rs, ...list.map((file) => ({ id: ++rowSeq, file, preview: URL.createObjectURL(file), name: nameFromFile(file.name), price: "", stock: "1", sku: "", status: "idle", error: "", productId: null }))]);
  };
  const addPasted = () => {
    const parsed = parsePastedProducts(pasteText);
    if (!parsed.length) { showToast("Nothing to add. Paste one product per line: name, price, stock."); return; }
    setRows((rs) => [...rs, ...parsed.map((p) => ({ id: ++rowSeq, file: null, preview: null, ...p, stock: p.stock || "0", status: "idle", error: "", productId: null }))]);
    setPasteText(""); setPasteOpen(false);
  };

  const saveRow = async (row, index) => {
    patch(row.id, { status: "working", error: "" });
    try {
      let productId = row.productId;
      if (!productId) {
        let image_url = null;
        if (row.file) {
          image_url = await uploadPhoto("shop-photos", row.file, { prefix: `b${index}-${row.id}-` });
        }
        // The id is made first and kept on the row, so a retry after a lost reply
        // updates the same product rather than adding another.
        const pendingId = row.pendingId || newId();
        if (!row.pendingId) patch(row.id, { pendingId });
        const { data, error } = await supabase.from("shop_products").upsert({
          id: pendingId, name: row.name.trim(), price: Number(row.price) || 0, stock_qty: Math.max(0, parseInt(row.stock, 10) || 0),
          sku: row.sku.trim() || null, image_url, active,
        }, { onConflict: "id" }).select("id").single();
        if (error) throw new Error(/shop_products_sku_uniq/.test(error.message) ? "That SKU is already used" : error.message);
        productId = data.id;
        patch(row.id, { productId }); // a retry from here on never creates a second product
      }
      if (deptId) {
        const { error } = await supabase.from("shop_product_departments").upsert({ product_id: productId, department_id: deptId });
        if (error) throw new Error(`Saved, but couldn't add to the department: ${error.message}`);
      }
      patch(row.id, { status: "done" });
      return true;
    } catch (e) {
      patch(row.id, { status: "error", error: e.message || "Failed" });
      return false;
    }
  };

  const addAll = async () => {
    const todo = rowsRef.current.filter((r) => r.status !== "done");
    const bad = todo.find((r) => rowProblem(r));
    if (bad) { patch(bad.id, { error: rowProblem(bad) }); showToast("Some rows still need a name or price."); return; }
    setBusy(true);
    const release = holdAwake();
    let next = 0, ok = 0;
    const worker = async () => { while (next < todo.length) { const i = next++; if (await saveRow(todo[i], i)) ok++; } };
    try { await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker)); } finally { release(); }
    setBusy(false);
    await onDone();
    const failed = todo.length - ok;
    notifyIfAway(failed ? "Bulk upload needs attention" : "Bulk upload finished", failed ? `${ok} added, ${failed} didn't save.` : `${ok} product${ok === 1 ? "" : "s"} added.`);
    showToast(failed ? `${ok} added, ${failed} didn't save. Fix those rows and tap Add again.` : `${ok} product${ok === 1 ? "" : "s"} added.`);
    if (!failed) onClose();
  };

  const pending = rows.filter((r) => r.status !== "done").length;
  const doneCount = rows.length - pending;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: "rgba(0,0,0,0.6)" }} data-testid="bulk-add">
      <div className="w-full sm:max-w-2xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl overflow-hidden" style={{ background: c.bg, color: c.text }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: c.border }}>
          <div className="font-extrabold uppercase tracking-tight text-lg">Bulk add products</div>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: c.surface }}><X size={16} /></button>
        </div>

        <div className="overflow-y-auto px-4 py-3 flex-1">
          <div className="flex flex-wrap gap-2 mb-3">
            <button onClick={() => fileRef.current?.click()} disabled={busy} className="inline-flex items-center gap-1.5 font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: GOLD, color: "#1a1200" }}>
              <ImagePlus size={15} /> Choose photos
            </button>
            <button onClick={() => setPasteOpen((v) => !v)} disabled={busy} className="font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>Paste from a spreadsheet</button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden aria-label="Choose photos" data-testid="bulk-files" onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
          </div>

          {pasteOpen && (
            <div className="mb-3">
              <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={5} aria-label="Pasted products" data-testid="bulk-paste"
                placeholder={"One product per line: name, price, stock, SKU\nRed home kit, 450, 10, KIT-RED\nBlack cap, 120, 25"} className={`${inputCls} w-full`} style={inputStyle} />
              <button onClick={addPasted} className="mt-1.5 font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>Add these lines</button>
            </div>
          )}

          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed p-6 text-center font-body text-sm" style={{ borderColor: c.borderStrong, color: c.textDim }}>
              Pick many photos at once, or paste a list. Each becomes a product you can price below. Photos can be added later to pasted products.
            </div>
          ) : (
            <div className="space-y-2" data-testid="bulk-rows">
              {rows.map((r) => (
                <div key={r.id} className="rounded-xl border p-2.5 flex gap-2.5 items-start" style={{ background: c.surface, borderColor: r.status === "error" ? c.red : c.border, opacity: r.status === "done" ? 0.6 : 1 }} data-testid="bulk-row">
                  <div className="w-14 h-14 rounded-lg overflow-hidden shrink-0 flex items-center justify-center" style={{ background: c.surfaceHover }}>
                    {r.preview ? <img src={r.preview} alt="" className="w-full h-full object-cover" /> : <span className="font-mono text-[10px]" style={{ color: c.textFaint }}>no photo</span>}
                  </div>
                  <div className="flex-1 min-w-0 grid grid-cols-6 gap-1.5">
                    <input value={r.name} onChange={(e) => patch(r.id, { name: e.target.value })} disabled={busy || r.status === "done"} placeholder="Product name" aria-label="Name" className={`${inputCls} col-span-6`} style={inputStyle} />
                    <input value={r.price} onChange={(e) => patch(r.id, { price: e.target.value })} disabled={busy || r.status === "done"} inputMode="decimal" placeholder="Price R" aria-label="Price" className={`${inputCls} col-span-2`} style={inputStyle} />
                    <input value={r.stock} onChange={(e) => patch(r.id, { stock: e.target.value })} disabled={busy || r.status === "done"} inputMode="numeric" placeholder="Stock" aria-label="Stock" className={`${inputCls} col-span-2`} style={inputStyle} />
                    <input value={r.sku} onChange={(e) => patch(r.id, { sku: e.target.value })} disabled={busy || r.status === "done"} placeholder="SKU" aria-label="SKU" className={`${inputCls} col-span-2`} style={inputStyle} />
                    {r.error && <div className="col-span-6 font-body text-[11px]" style={{ color: c.red }}>{r.error}</div>}
                  </div>
                  <div className="w-7 shrink-0 flex flex-col items-center gap-1.5 pt-1">
                    {r.status === "working" && <Loader2 size={16} className="animate-spin" style={{ color: GOLD }} />}
                    {r.status === "done" && <Check size={16} style={{ color: "#3a9d5d" }} />}
                    {r.status === "error" && <AlertCircle size={16} style={{ color: c.red }} />}
                    {(r.status === "idle" || r.status === "error") && !busy && (
                      <button onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} aria-label="Remove" style={{ color: c.textFaint }}><Trash2 size={14} /></button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t space-y-2" style={{ borderColor: c.border }}>
          <div className="flex gap-2 items-center">
            <select value={deptId} onChange={(e) => setDeptId(e.target.value)} disabled={busy} aria-label="Department for all" className={`${inputCls} flex-1`} style={inputStyle}>
              <option value="">No department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <label className="flex items-center gap-1.5 font-body text-xs shrink-0" style={{ color: c.textDim }}>
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} disabled={busy} aria-label="Show to shoppers" /> Show to shoppers
            </label>
          </div>
          <button onClick={addAll} disabled={busy || pending === 0} data-testid="bulk-submit" className="w-full font-body text-sm font-semibold py-2.5 rounded-full" style={{ background: GOLD, color: "#1a1200", opacity: busy || pending === 0 ? 0.55 : 1 }}>
            {busy ? `Adding… ${doneCount}/${rows.length}` : pending === 0 ? "Nothing to add" : `Add ${pending} product${pending === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
