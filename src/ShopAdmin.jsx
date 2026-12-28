// Admin-only screens (products, departments, orders, delivery settings), split
// out of Shop.jsx so shoppers never download them. Loaded on demand by Shop.jsx.
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { holdAwake, notifyIfAway } from "./utils/keepAwake.js";
import { newId } from "./utils/newId.js";
import { supabase } from "./supabaseClient";
import { toProxiedUrl } from "./utils/mediaUrl";
import { uploadPhoto, preloadPhoto } from "./utils/photoUpload";
import BackgroundRemover from "./BackgroundRemover.jsx";
import { MessageCustomerButton, MessageTemplatesPanel } from "./ShopMessages.jsx";
import { ReturnAdminPanel, latestReturn, returnIsOpen } from "./ShopReturns.jsx";
import { TeamPanel, ActivityLogPanel } from "./ShopTeam.jsx";
import OrderNotes from "./ShopOrderNotes.jsx";
import { QuotesPanel } from "./ShopQuotes.jsx";
import CatalogueFeedPanel from "./ShopCatalogueFeed.jsx";
import { PoliciesPanel } from "./ShopFooter.jsx";
import { AutoDiscountsPanel } from "./ShopAutoDiscounts.jsx";
import { DiscountCodesPanel, StockAlertsPanel } from "./ShopPromos.jsx";
import { GiftCardsPanel } from "./ShopGiftCards.jsx";
import { RewardsAdminPanel } from "./ShopRewards.jsx";
import DraftOrderModal from "./ShopDraftOrder.jsx";
import { OrderDocument, BusinessDetailsPanel, normalizeOrder, fetchPaidAt } from "./ShopDocuments.jsx";
import { ArrowLeft, X, Plus, Trash2, Upload, CheckCircle2, Package, Search, ClipboardList, Image as ImageIcon, LayoutGrid, ChevronUp, ChevronDown, Facebook, Wand2, Layers, Pencil } from "lucide-react";
import BulkAddModal from "./ShopBulkAdd.jsx";
import BulkEditModal from "./ShopBulkEdit.jsx";
import { putDraft, delDraft, listDrafts } from "./shopDraftStore.js";
import { CURRENCY_PREFIX, DocButtons, SHOP_GOLD, SHOP_ORDER_SELECT, STATUS_META, Spinner, StatusBadge, categoryChildren, categoryDescendantIds, categoryPathName, deliverySummary, flattenCategoryTree, formatMoney, numOrNull, parseTags, productCats, productDepts, productPhotos } from "./Shop.jsx";

// The category saved in the legacy single column: prefer one inside the main department.
function mainCategory(catIds, mainDeptId, categories) {
  const inMain = catIds.find((id) => categories.find((cat) => cat.id === id)?.department_id === mainDeptId);
  return inMain || catIds[0] || null;
}

// Stock health for the admin inventory filter. Pre-orders and price-on-request
// items are never "low". Products with options are judged per option.
export const LOW_STOCK_AT = 5;
export function stockStatus(p, at = LOW_STOCK_AT) {
  if (!p || p.preorder || p.quote_only) return { level: "ok", detail: "" };
  const vs = (p.variants || []).filter((v) => v.active !== false);
  const units = vs.length ? vs.map((v) => ({ label: v.name, qty: Number(v.stock_qty) || 0 })) : [{ label: "", qty: Number(p.stock_qty) || 0 }];
  const out = units.every((u) => u.qty <= 0);
  const lowUnits = units.filter((u) => u.qty <= at);
  if (out) return { level: "out", detail: "Out of stock" };
  if (!lowUnits.length) return { level: "ok", detail: "" };
  return { level: "low", detail: vs.length ? lowUnits.map((u) => `${u.label} ${u.qty}`).join(", ") : `Only ${lowUnits[0].qty} left` };
}

export function AdminProducts({ products, departments, categories, onReload, onReloadDepartments, onReloadCategories, showToast, onOpenOrders, onOpenSales, onOpenProducts, requestConfirm, onBackground, c }) {
  const [editing, setEditing] = useState(null); // product being edited, or {} for new
  const [minimized, setMinimized] = useState(false); // form tucked away while its save carries on
  // Tell the shop to keep this screen alive (hidden) while a save runs in the background.
  useEffect(() => { onBackground?.(!!editing && minimized); }, [editing, minimized]);
  useEffect(() => () => onBackground?.(false), []);
  const [managingDepts, setManagingDepts] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [resume, setResume] = useState(null); // { draft, autoSubmit } when reopening unsaved work
  const [draftNotes, setDraftNotes] = useState([]); // unsaved drafts offered back to the admin
  const draftsChecked = useRef(false);
  const refreshDrafts = async () => setDraftNotes(await listDrafts());
  // A product that was only partly saved is still linked to its saved-on-this-device draft;
  // opening it should finish that one, not start a second copy.
  const unfinishedDraftFor = (p) => draftNotes.find((d) => !d.productId && (d.progress?.createdId === p.id || d.progress?.pendingId === p.id));
  const openFresh = async (p) => {
    if (p.id) { await delDraft(p.id); setDraftNotes((ds) => ds.filter((d) => d.key !== p.id)); }
    setResume(null); setEditing(p);
  };
  const openDraft = (d, autoSubmit = false) => {
    const p = d.productId ? (products || []).find((x) => x.id === d.productId) : {};
    if (!p) { delDraft(d.key); refreshDrafts(); return; } // the product was deleted since
    setResume({ draft: d, autoSubmit }); setEditing(p);
  };
  // Once, when the products screen first opens: finish any save that was
  // interrupted, and offer back anything that was never saved.
  useEffect(() => {
    if (products === null || draftsChecked.current) return;
    draftsChecked.current = true;
    (async () => {
      const all = await listDrafts();
      const live = all.filter((d) => !d.productId || products.some((x) => x.id === d.productId));
      for (const d of all) if (!live.includes(d)) delDraft(d.key);
      const pending = live.find((d) => d.status === "pending");
      setDraftNotes(live.filter((d) => d !== pending));
      if (pending) openDraft(pending, true);
    })();
  }, [products]);
  const [query, setQuery] = useState("");
  const [stockFilter, setStockFilter] = useState("all"); // all | low | out

  if (products === null) return <Spinner c={c} />;
  const q = query.trim().toLowerCase();
  const statusOf = new Map(products.map((p) => [p.id, stockStatus(p)]));
  const lowCount = products.filter((p) => statusOf.get(p.id).level === "low").length;
  const outCount = products.filter((p) => statusOf.get(p.id).level === "out").length;
  const bySearch = q ? products.filter((p) => [p.name, p.sku, p.barcode].some((v) => (v || "").toLowerCase().includes(q))) : products;
  const filtered = stockFilter === "all" ? bySearch : bySearch.filter((p) => statusOf.get(p.id).level === stockFilter || (stockFilter === "low" && statusOf.get(p.id).level === "out"));
  const deptById = new Map(departments.map((d) => [d.id, d]));
  const catById = new Map(categories.map((cat) => [cat.id, cat]));

  const saveProduct = async (form, rawFile, extras = {}) => {
    // `progress` remembers what already reached the server, so a retry (automatic,
    // or after a page refresh) carries on from there instead of starting over or
    // creating a second copy of the product.
    const progress = extras.progress || { createdId: null, coreDone: false, mainDone: false, mainUrl: null, doneExtras: [], lastError: "" };
    if (!progress.extraUrls) progress.extraUrls = {}; // photo -> its web address, so a retry never uploads (and adds) it twice
    const persist = () => { try { extras.onProgress?.(); } catch { /* ignore */ } };
    const persistNow = async () => { try { await extras.onProgress?.(); } catch { /* ignore */ } };
    const say = (m) => { progress.lastError = m; showToast(m); };
    let image_url = progress.mainUrl || editing?.image_url || null; let mainPhotoFailed = "";
    // Extra photos start uploading now, alongside the main one (three at a time),
    // instead of waiting for their turn after everything else has been saved.
    const extraKey = (raw) => `${raw.name}|${raw.size}|${raw.lastModified}`;
    const extraJobs = (extras.newImages || []).map((raw, idx) => {
      if (progress.doneExtras.includes(extraKey(raw))) return null; // already on the server from an earlier try
      if (progress.extraUrls[extraKey(raw)]) return Promise.resolve({ url: progress.extraUrls[extraKey(raw)] }); // uploaded earlier, just not attached yet
      return (async () => {
        let lastErr;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const url = await uploadPhoto("shop-photos", raw, { prefix: `${idx}-`, png: (raw.name || "").startsWith("nobg-") });
            progress.extraUrls[extraKey(raw)] = url; persist();
            return { url };
          } catch (err) { lastErr = err; }
        }
        return { error: lastErr };
      })();
    });
    if (rawFile && !progress.mainDone) {
      // Same upload route as league photos (see utils/photoUpload.js). A photo
      // cut out by the background remover stays a PNG so it keeps its clear areas.
      let publicUrl;
      try { publicUrl = await uploadPhoto("shop-photos", rawFile, { png: (rawFile.name || "").startsWith("nobg-") }); } catch (e2) { mainPhotoFailed = e2.message || String(e2); }
      if (publicUrl) { image_url = publicUrl; progress.mainDone = true; progress.mainUrl = publicUrl; persist(); }
    }
    const hasVariants = (extras.variants || []).length > 0;
    const payload = { name: form.name, description: form.description || null, price: Number(form.price) || 0, compare_at_price: numOrNull(form.compare_at_price), facebook_url: /^https:\/\//i.test((form.facebook_url || "").trim()) ? form.facebook_url.trim() : null, ...(hasVariants ? {} : { stock_qty: Number(form.stock_qty) || 0 }), active: form.active, image_url, department_id: (extras.departmentIds || [])[0] || null, category_id: mainCategory(extras.categoryIds || [], (extras.departmentIds || [])[0], categories),
      exclude_from_catalogue: !!form.exclude_from_catalogue || !!form.quote_only, quote_only: !!form.quote_only, tags: parseTags(form.tags), sku: (form.sku || "").trim() || null, preorder: !!form.preorder, preorder_note: form.preorder ? ((form.preorder_note || "").trim() || null) : null, barcode: (form.barcode || "").trim() || null,
      personalisable: !!form.personalisable, personalise_label: form.personalisable ? ((form.personalise_label || "").trim() || null) : null,
      weight_kg: numOrNull(form.weight_kg), length_cm: numOrNull(form.length_cm), width_cm: numOrNull(form.width_cm), height_cm: numOrNull(form.height_cm) };
    let productId = editing?.id || progress.createdId;
    let error;
    if (productId) {
      ({ error } = await supabase.from("shop_products").update(payload).eq("id", productId));
    } else {
      // The new product gets its id now and the id is written to the device first,
      // so if the reply is lost (signal drops after the server saved it) the retry
      // updates this same product instead of adding a second copy.
      if (!progress.pendingId) { progress.pendingId = newId(); await persistNow(); }
      const res = await supabase.from("shop_products").upsert({ id: progress.pendingId, ...(hasVariants ? { ...payload, stock_qty: 0 } : payload) }, { onConflict: "id" }).select("id").single();
      error = res.error; productId = res.data?.id; if (productId) { progress.createdId = productId; persist(); }
    }
    if (error) { say(/shop_products_sku_uniq/.test(error.message) ? "That SKU is already used by another product." : `Couldn't save product: ${error.message}`); return false; }

    const keepImg = (extras.keptImages || []).map((i) => i.id);
    if (!progress.coreDone) {
      // Every department and category the product is listed under.
      const deptRows = (extras.departmentIds || []).map((id) => ({ product_id: productId, department_id: id }));
      const catRows = (extras.categoryIds || []).map((id) => ({ product_id: productId, category_id: id }));
      for (const [table, rows] of [["shop_product_departments", deptRows], ["shop_product_categories", catRows]]) {
        const { error: e1 } = await supabase.from(table).delete().eq("product_id", productId);
        if (e1) { say(`Product saved, but updating where it is listed failed: ${e1.message}`); return false; }
        if (rows.length) {
          const { error: e2 } = await supabase.from(table).insert(rows);
          if (e2) { say(`Product saved, but updating where it is listed failed: ${e2.message}`); return false; }
        }
      }

      // Options, quantity prices and extra photos.
      const fail = (what, e) => { say(`Product saved, but ${what} failed: ${e.message}`); return false; };
      const keepVar = (extras.variants || []).filter((v) => v.id).map((v) => v.id);
      if (!editing?.id) await supabase.from("shop_product_variants").delete().eq("product_id", productId); // a retry of a new product must not double its options
      const oldVar = (editing?.variants || []).map((v) => v.id).filter((id) => !keepVar.includes(id));
      if (oldVar.length) { const { error: e } = await supabase.from("shop_product_variants").delete().in("id", oldVar); if (e) return fail("removing options", e); }
      let pos = 0;
      for (const v of extras.variants || []) {
        const row = { product_id: productId, name: v.name.trim(), price: numOrNull(v.price), stock_qty: Math.max(0, Number(v.stock_qty) || 0), active: v.active !== false, position: pos++ };
        const { error: e } = v.id ? await supabase.from("shop_product_variants").update(row).eq("id", v.id) : await supabase.from("shop_product_variants").insert(row);
        if (e) return fail("saving options", e);
      }
      if (editing?.id || progress.createdId) { const { error: e } = await supabase.from("shop_price_breaks").delete().eq("product_id", productId); if (e) return fail("quantity prices", e); }
      const breakRows = (extras.breaks || []).filter((b) => Number(b.min_qty) >= 2 && b.unit_price !== "" && b.unit_price != null)
        .map((b) => ({ product_id: productId, min_qty: Math.floor(Number(b.min_qty)), unit_price: Number(b.unit_price) }));
      if (breakRows.length) { const { error: e } = await supabase.from("shop_price_breaks").insert(breakRows); if (e) return fail("quantity prices", e); }
      if (extras.bundle) {
        if (editing?.id || progress.createdId || extras.bundle.length) { const { error: e } = await supabase.from("shop_bundle_items").delete().eq("bundle_id", productId); if (e) return fail("bundle contents", e); }
        const seen = new Set();
        const rows = extras.bundle.filter((b) => b.product_id !== productId && !seen.has(b.product_id) && seen.add(b.product_id))
          .map((b) => ({ bundle_id: productId, product_id: b.product_id, qty: Math.min(99, Math.floor(Number(b.qty))) }));
        if (rows.length) { const { error: e } = await supabase.from("shop_bundle_items").insert(rows); if (e) return fail("bundle contents", e); }
      }
      const oldImg = (editing?.images || []).map((i) => i.id).filter((id) => !keepImg.includes(id));
      if (oldImg.length) { const { error: e } = await supabase.from("shop_product_images").delete().in("id", oldImg); if (e) return fail("removing photos", e); }
      progress.coreDone = true; persist();
    }
    let ipos = keepImg.length;
    // One bad photo must not stop the rest: each gets a second attempt, and the
    // ones that still fail are reported together after the others are saved.
    const failedPhotos = [];
    let lastPhotoError = "";
    const newImgs = extras.newImages || [];
    for (let k = 0; k < newImgs.length; k++) {
      const raw = newImgs[k];
      const photoKey = extraKey(raw);
      if (!extraJobs[k]) { ipos++; continue; } // already on the server from an earlier try
      let saved = false;
      try {
        const r = await extraJobs[k]; // usually finished already: the upload began when the photo was chosen
        if (r.error) throw r.error;
        const { data: already } = await supabase.from("shop_product_images").select("id").eq("product_id", productId).eq("url", r.url).limit(1);
        if (!already?.length) {
          const { error: e } = await supabase.from("shop_product_images").insert({ product_id: productId, url: r.url, position: ipos });
          if (e) throw e;
        }
        ipos++; saved = true; progress.doneExtras.push(photoKey); persist();
      } catch (err) { lastPhotoError = err.message || String(err); }
      if (!saved) failedPhotos.push(raw.name || "photo");
    }
    if (failedPhotos.length || mainPhotoFailed) {
      const nFail = failedPhotos.length + (mainPhotoFailed ? 1 : 0);
      say(`Product saved, but ${nFail} photo${nFail > 1 ? "s" : ""} didn't upload (${lastPhotoError || mainPhotoFailed}).`);
      await onReload();
      return false; // not finished: the form keeps the photos and tries again on its own
    }
    say(editing?.id ? "Product updated." : "Product added.");
    await onReload();
    return true;
  };

  const deleteProduct = (product) => {
    requestConfirm([
      `Delete "${product.name}"? This can't be undone.`,
      `Are you sure? It will be permanently removed from the shop.`,
      `Final check — click to permanently delete "${product.name}".`,
    ], async () => {
      const { error } = await supabase.from("shop_products").delete().eq("id", product.id);
      if (error) { showToast(`Couldn't delete: ${error.message}`); return; }
      showToast("Product deleted.");
      await onReload();
    });
  };

  if (managingDepts) {
    return <AdminDepartments departments={departments} categories={categories} products={products} onReload={onReloadDepartments} onReloadCategories={onReloadCategories} showToast={showToast} requestConfirm={requestConfirm} onBack={() => setManagingDepts(false)} c={c} />;
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-2">
          <Package size={20} style={{ color: SHOP_GOLD }} />
          <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">Products</h1>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={() => setManagingDepts(true)} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={{ background: c.surface, color: c.textDim }}>
            <LayoutGrid size={12} /> Departments
          </button>
          <button onClick={onOpenOrders} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surface, color: c.textDim }}>Orders</button>
          <button onClick={onOpenSales} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surface, color: c.textDim }}>Sales</button>
        </div>
      </div>

      <div className="relative mb-3">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: c.textFaint }} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search products, SKU or barcode..."
          className="w-full border rounded-lg pl-9 pr-4 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
      </div>

      <div className="flex gap-1.5 mb-3 overflow-x-auto no-scrollbar" data-testid="stock-filters">
        {[["all", `All (${products.length})`], ["low", `Low or out (${lowCount + outCount})`], ["out", `Out of stock (${outCount})`]].map(([key, label]) => (
          <button key={key} onClick={() => setStockFilter(key)} aria-pressed={stockFilter === key} data-testid={`stock-filter-${key}`}
            className="font-body text-xs font-semibold px-3 py-1.5 rounded-full shrink-0"
            style={stockFilter === key ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim, border: `1px solid ${c.border}` }}>{label}</button>
        ))}
      </div>

      {draftNotes.map((d) => (
        <div key={d.key} data-testid="draft-banner" className="mb-3 rounded-xl p-3 flex items-center gap-2 font-body text-xs" style={{ background: c.surface, border: `1px solid ${SHOP_GOLD}`, color: c.textDim }}>
          <div className="min-w-0 flex-1">
            <b style={{ color: c.text }}>Unsaved {d.productId ? "changes to" : "new product"}: {d.name || "Untitled"}</b>
            <div>{d.status === "pending" ? "A save didn't finish." : "You didn't save this."} Kept on this device.{d.progress?.createdId ? " Part of it is already in the shop — finishing completes that product, it won't be added again." : ""}</div>
          </div>
          <button onClick={() => openDraft(d, d.status === "pending")} className="font-semibold px-3 py-1.5 rounded-full shrink-0" style={{ background: SHOP_GOLD, color: "#1a1200" }}>{d.status === "pending" ? "Finish saving" : "Continue"}</button>
          <button onClick={async () => { await delDraft(d.key); refreshDrafts(); }} className="font-semibold px-3 py-1.5 rounded-full shrink-0" style={{ background: c.surfaceHover, color: c.text }}>Discard</button>
        </div>
      ))}
      <div className="flex gap-2 mb-4">
        <button onClick={() => openFresh({})} className="flex-1 font-body text-sm font-semibold py-2.5 rounded-full flex items-center justify-center gap-1.5" style={{ background: SHOP_GOLD, color: "#1a1200" }}>
        <Plus size={15} /> Add product
      </button>
        <button onClick={() => setBulkOpen(true)} data-testid="bulk-open" className="font-body text-sm font-semibold px-4 py-2.5 rounded-full flex items-center justify-center gap-1.5" style={{ background: c.surfaceHover, color: c.text }}><Layers size={15} /> Bulk add</button>
        <button onClick={() => setBulkEditOpen(true)} data-testid="bulk-edit-open" className="font-body text-sm font-semibold px-4 py-2.5 rounded-full flex items-center justify-center gap-1.5" style={{ background: c.surfaceHover, color: c.text }}><Pencil size={15} /> Bulk edit</button>
      </div>
      {bulkEditOpen && <BulkEditModal products={products || []} departments={departments} deptsOf={productDepts} onClose={() => setBulkEditOpen(false)} onDone={onReload} showToast={showToast} c={c} />}
      {bulkOpen && <BulkAddModal departments={departments} onClose={() => setBulkOpen(false)} onDone={onReload} showToast={showToast} c={c} />}

      <CatalogueFeedPanel products={products} photosOf={productPhotos} showToast={showToast} c={c} />

      <div className="space-y-1.5">
        {filtered.map((p) => (
          <div key={p.id} className="flex items-center gap-2.5 rounded-xl p-2.5 border" style={{ background: c.surface, borderColor: c.border }}>
            <div className="w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center shrink-0" style={{ background: c.surfaceHover }}>
              {p.image_url ? <img src={toProxiedUrl(p.image_url)} alt="" className="w-full h-full object-cover" /> : <ImageIcon size={14} style={{ color: c.textFaint }} />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-body text-xs font-semibold truncate">{p.name}</div>
              <div className="font-mono text-[10px]" style={{ color: c.textDim }}>
                {statusOf.get(p.id).level !== "ok" && <span className="font-semibold mr-1" style={{ color: c.red }} data-testid="stock-flag">{statusOf.get(p.id).level === "out" ? "OUT" : "LOW"}{statusOf.get(p.id).level === "low" ? ` (${statusOf.get(p.id).detail})` : ""} ·</span>}{p.quote_only ? "Price on request" : p.preorder ? `${formatMoney(p.price)} · pre-order` : `${formatMoney(p.price)} · ${p.stock_qty} in stock`} {!p.active && "· hidden"}{p.exclude_from_catalogue && " · not on Facebook"}
                {(() => {
                  const ds = productDepts(p).filter((id) => deptById.has(id));
                  const cs = productCats(p).filter((id) => catById.has(id));
                  return <>
                    {ds.length > 0 && ` · ${deptById.get(ds[0]).name}${ds.length > 1 ? ` +${ds.length - 1}` : ""}`}
                    {cs.length > 0 && ` › ${categoryPathName(categories, cs[0])}${cs.length > 1 ? ` +${cs.length - 1}` : ""}`}
                  </>;
                })()}
              </div>
            </div>
            <button onClick={() => { const u = unfinishedDraftFor(p); if (u) openDraft(u, false); else openFresh(p); }} className="font-body text-[11px] font-semibold px-2.5 py-1.5 rounded-full shrink-0" style={unfinishedDraftFor(p) ? { background: SHOP_GOLD, color: "#1a1200" } : { background: c.surfaceHover, color: c.text }}>{unfinishedDraftFor(p) ? "Finish" : "Edit"}</button>
            <button onClick={() => deleteProduct(p)} className="w-7 h-7 flex items-center justify-center rounded-full shrink-0" style={{ color: c.red }}><Trash2 size={13} /></button>
          </div>
        ))}
      </div>

      {editing && <ProductFormModal key={editing.id || "new"} product={editing} allProducts={products} departments={departments} categories={categories} onClose={() => { setEditing(null); setResume(null); setMinimized(false); setTimeout(refreshDrafts, 400); }} minimized={minimized} onMinimize={() => setMinimized(true)} onRestore={() => { setMinimized(false); onOpenProducts?.(); }} onSave={saveProduct} draft={resume?.draft || null} autoSubmit={!!resume?.autoSubmit} c={c} />}
    </div>
  );
}

function ProductFormModal({ product, allProducts = [], departments, categories, onClose, onSave, draft = null, autoSubmit = false, minimized = false, onMinimize, onRestore, c }) {
  // A saved draft (from a failed save, refresh or accidental close) takes the place of the stored product.
  const D = draft?.snap || null;
  const init = (key, fallback) => (D && key in D ? D[key] : fallback);
  const [name, setName] = useState(init("name", product.name || ""));
  const [description, setDescription] = useState(init("description", product.description || ""));
  const [price, setPrice] = useState(init("price", product.price ?? ""));
  const [stockQty, setStockQty] = useState(init("stockQty", product.stock_qty ?? 0));
  const [active, setActive] = useState(init("active", product.active ?? true));
  const [deptIds, setDeptIds] = useState(init("deptIds", productDepts(product)));
  const [catIds, setCatIds] = useState(init("catIds", productCats(product)));
  const [removerSource, setRemoverSource] = useState(null); // { kind: "main" | number (index in newImages), source }
  const [excludeCatalogue, setExcludeCatalogue] = useState(init("excludeCatalogue", !!product.exclude_from_catalogue));
  const [quoteOnly, setQuoteOnly] = useState(init("quoteOnly", !!product.quote_only));
  const [personalisable, setPersonalisable] = useState(init("personalisable", !!product.personalisable));
  const [personaliseLabel, setPersonaliseLabel] = useState(init("personaliseLabel", product.personalise_label ?? ""));
  const [tagsText, setTagsText] = useState(init("tagsText", (product.tags || []).join(", ")));
  const [bundle, setBundle] = useState(init("bundle", (product.bundle || []).map((b) => ({ product_id: b.product_id, qty: b.qty }))));
  const bundleChoices = allProducts.filter((p) => p.id !== product.id && !(p.bundle || []).length && !(p.variants || []).length);
  const [preorder, setPreorder] = useState(init("preorder", !!product.preorder));
  const [preorderNote, setPreorderNote] = useState(init("preorderNote", product.preorder_note || ""));
  const [skuText, setSkuText] = useState(init("skuText", product.sku || ""));
  const [barcodeText, setBarcodeText] = useState(init("barcodeText", product.barcode || ""));
  const [weightKg, setWeightKg] = useState(init("weightKg", product.weight_kg ?? ""));
  const [lengthCm, setLengthCm] = useState(init("lengthCm", product.length_cm ?? ""));
  const [widthCm, setWidthCm] = useState(init("widthCm", product.width_cm ?? ""));
  const [heightCm, setHeightCm] = useState(init("heightCm", product.height_cm ?? ""));
  const [file, setFile] = useState(draft?.file || null);
  const [saving, setSaving] = useState(false);
  const [compareAt, setCompareAt] = useState(init("compareAt", product.compare_at_price ?? ""));
  const [facebookUrl, setFacebookUrl] = useState(init("facebookUrl", product.facebook_url || ""));
  const [variants, setVariants] = useState(init("variants", (product.variants || []).map((v) => ({ id: v.id, name: v.name, price: v.price ?? "", stock_qty: v.stock_qty, active: v.active }))));
  const [breaks, setBreaks] = useState(init("breaks", (product.breaks || []).map((b) => ({ min_qty: b.min_qty, unit_price: b.unit_price }))));
  const [keptImages, setKeptImages] = useState(init("keptImages", product.images || []));
  const [newImages, setNewImages] = useState(draft?.newImages || []);
  const setVar = (i, patch) => setVariants((vs) => vs.map((v, j) => j === i ? { ...v, ...patch } : v));
  const setBrk = (i, patch) => setBreaks((bs) => bs.map((b, j) => j === i ? { ...b, ...patch } : b));
  const hasVariants = variants.length > 0;
  const varStockTotal = variants.filter((v) => v.active).reduce((n, v) => n + (Number(v.stock_qty) || 0), 0);
  const inputCls = "w-full border rounded-lg px-2.5 py-2 font-body text-sm outline-none";
  const inputStyle = { background: c.surface, borderColor: c.border, color: c.text };

  // Categories belong to a department. A product can be in several
  // departments, and in categories of each; un-ticking a department drops
  // the categories that belonged to it. Each department's category tree is
  // flattened with indentation (it can go arbitrarily deep).
  const toggleDept = (id) => setDeptIds((ids) => {
    if (!ids.includes(id)) return [...ids, id];
    setCatIds((cs) => cs.filter((cid) => categories.find((cat) => cat.id === cid)?.department_id !== id));
    return ids.filter((d) => d !== id);
  });
  const toggleCat = (id) => setCatIds((cs) => (cs.includes(id) ? cs.filter((x) => x !== id) : [...cs, id]));

  // ── Never lose an edit ──────────────────────────────────────────────────────
  // The form is copied to this device as you type (photos included). If a save
  // fails it is retried on its own, and after a refresh or crash the admin
  // reopens the form and finishes the save without being asked.
  // Each new product gets its own draft slot, so two unfinished new products never overwrite each other.
  const [newDraftKey] = useState(() => draft?.key || `new:${newId()}`);
  const DRAFT_KEY = product.id || newDraftKey;
  const progressRef = useRef(draft?.progress || { createdId: null, coreDone: false, mainDone: false, mainUrl: null, doneExtras: [], lastError: "" });
  // Start sending photos the moment they are chosen, so by the time Save is
  // tapped they are usually already uploaded and Save is nearly instant.
  useEffect(() => {
    if (file && !progressRef.current.mainDone) preloadPhoto("shop-photos", file, { png: (file.name || "").startsWith("nobg-") });
  }, [file]);
  useEffect(() => {
    newImages.forEach((f) => {
      if (!progressRef.current.doneExtras.includes(`${f.name}|${f.size}|${f.lastModified}`)) preloadPhoto("shop-photos", f, { png: (f.name || "").startsWith("nobg-") });
    });
  }, [newImages]);
  const statusRef = useRef(draft?.status || "editing");
  const finishedRef = useRef(false);
  const busyRef = useRef(false);
  const timerRef = useRef(null);
  const attemptRef = useRef(0);
  const submitRef = useRef(null);
  const [retryInfo, setRetryInfo] = useState(null); // { attempt, at, error }
  const [, tick] = useState(0);
  const snapshot = () => ({ name, description, price, stockQty, active, deptIds, catIds, excludeCatalogue, quoteOnly, personalisable, personaliseLabel, tagsText, bundle, preorder, preorderNote, skuText, barcodeText, weightKg, lengthCm, widthCm, heightCm, compareAt, facebookUrl, variants, breaks, keptImages });
  const baseJson = useRef(draft ? null : JSON.stringify(snapshot()));
  const writeDraft = async () => {
    if (finishedRef.current) return;
    const snap = snapshot();
    const dirty = baseJson.current === null || JSON.stringify(snap) !== baseJson.current || !!file || newImages.length > 0;
    if (!dirty) return;
    await putDraft({ key: DRAFT_KEY, status: statusRef.current, productId: product.id || null, name: snap.name, snap, file, newImages, progress: progressRef.current });
  };
  const writeDraftRef = useRef(writeDraft); writeDraftRef.current = writeDraft;
  // Save a moment after every change, and once more if the form is closed.
  useEffect(() => { const t = setTimeout(() => writeDraftRef.current(), 500); return () => clearTimeout(t); });
  useEffect(() => () => { clearTimeout(timerRef.current); writeDraftRef.current(); }, []);

  const RETRY_WAITS = [4, 10, 30, 60, 60, 60];
  const submit = async () => {
    if (busyRef.current) return;
    if (!name.trim() || (!price && !quoteOnly)) return;
    if (variants.some((v) => !v.name.trim())) return;
    busyRef.current = true;
    clearTimeout(timerRef.current); setRetryInfo(null); setSaving(true);
    statusRef.current = "pending";
    await writeDraft(); // recorded BEFORE the network work, so a refresh mid-save still resumes
    const release = holdAwake(); // screen stays on, and closing the page asks first, while it saves
    let ok = false;
    try {
      ok = await onSave({ name: name.trim(), description, price, compare_at_price: compareAt, facebook_url: facebookUrl, stock_qty: stockQty, active,
      weight_kg: weightKg, length_cm: lengthCm, width_cm: widthCm, height_cm: heightCm, personalisable, personalise_label: personaliseLabel, exclude_from_catalogue: excludeCatalogue, quote_only: quoteOnly, tags: tagsText, sku: skuText, barcode: barcodeText, preorder, preorder_note: preorderNote }, file, { variants, breaks, keptImages, newImages, departmentIds: deptIds, bundle: bundle.filter((b) => b.product_id && Number(b.qty) >= 1), categoryIds: catIds , progress: progressRef.current, onProgress: () => writeDraft() });
    } catch (e) { progressRef.current.lastError = e?.message || "Something went wrong"; }
    release();
    busyRef.current = false;
    setSaving(false);
    notifyIfAway(ok ? "Product saved" : "Product upload needs attention", ok ? `${name.trim()} is saved.` : "Open the shop to finish saving it.");
    if (ok) { finishedRef.current = true; await delDraft(DRAFT_KEY); onClose(); return; }
    attemptRef.current += 1;
    const n = attemptRef.current;
    if (n <= RETRY_WAITS.length) {
      const wait = RETRY_WAITS[n - 1] * 1000;
      setRetryInfo({ attempt: n, at: Date.now() + wait, error: progressRef.current.lastError });
      timerRef.current = setTimeout(() => submitRef.current?.(), wait);
    } else {
      setRetryInfo({ attempt: n, at: null, error: progressRef.current.lastError });
    }
  };
  submitRef.current = submit;
  // Resume straight away when a pending save is reopened, or the connection returns.
  useEffect(() => { if (autoSubmit) submitRef.current?.(); }, []);
  useEffect(() => {
    const back = () => { if (statusRef.current === "pending" && !busyRef.current) { attemptRef.current = 0; submitRef.current?.(); } };
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);
  useEffect(() => { if (!retryInfo?.at) return; const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, [retryInfo]);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: "rgba(0,0,0,0.6)", display: minimized ? "none" : undefined }} onClick={onClose}>
      <div className="w-full sm:max-w-sm sm:rounded-2xl rounded-t-2xl p-4 max-h-[85vh] overflow-y-auto" style={{ background: c.bg }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div className="font-extrabold uppercase tracking-tight text-lg">{product.id ? "Edit product" : "Add product"}</div>
          <button onClick={onClose}><X size={18} style={{ color: c.textDim }} /></button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Description</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none resize-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Price ({CURRENCY_PREFIX})</label>
              <input type="number" min="0" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            </div>
            <div>
              <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Stock</label>
              {hasVariants
                ? <div className="w-full border rounded-lg px-3 py-2.5 font-body text-sm" style={{ background: c.surface, borderColor: c.border, color: c.textDim }}>{varStockTotal} (from options)</div>
                : <input type="number" min="0" value={stockQty} onChange={(e) => setStockQty(e.target.value)} className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />}
            </div>
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Old price ({CURRENCY_PREFIX}) — shown crossed out</label>
            <input type="number" min="0" step="0.01" value={compareAt} onChange={(e) => setCompareAt(e.target.value)} placeholder="Leave blank if not on sale" className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Facebook link for this product</label>
            <input type="url" value={facebookUrl} onChange={(e) => setFacebookUrl(e.target.value)} placeholder="https://www.facebook.com/..." className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Link to this product's post on your Facebook page. Shoppers get a Facebook button that opens it. Blank hides the button.</p>
          </div>
          <div data-testid="variant-editor">
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Options (size, colour...)</label>
            <div className="space-y-2">
              {variants.map((v, i) => (
                <div key={v.id || `n${i}`} className="grid grid-cols-[1fr_4.5rem_4rem_auto] gap-1.5 items-center">
                  <input value={v.name} onChange={(e) => setVar(i, { name: e.target.value })} placeholder="e.g. Large / Black" aria-label="Option name" className={inputCls} style={inputStyle} />
                  <input type="number" min="0" step="0.01" value={v.price} onChange={(e) => setVar(i, { price: e.target.value })} placeholder="Price" aria-label="Option price" className={inputCls} style={inputStyle} />
                  <input type="number" min="0" value={v.stock_qty} onChange={(e) => setVar(i, { stock_qty: e.target.value })} placeholder="Stock" aria-label="Option stock" className={inputCls} style={inputStyle} />
                  <button type="button" onClick={() => setVariants((vs) => vs.filter((_, j) => j !== i))} aria-label="Remove option" className="w-7 h-7 flex items-center justify-center" style={{ color: c.red }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setVariants((vs) => [...vs, { name: "", price: "", stock_qty: 0, active: true }])} className="mt-2 font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1" style={{ background: c.surface, color: c.textDim }}><Plus size={12} /> Add option</button>
            <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Each option has its own stock. Price is optional; blank uses the product price.</p>
          </div>
          <div data-testid="break-editor">
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Quantity prices</label>
            <div className="space-y-2">
              {breaks.map((b, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 items-center">
                  <input type="number" min="2" value={b.min_qty} onChange={(e) => setBrk(i, { min_qty: e.target.value })} placeholder="Buy at least" aria-label="Minimum quantity" className={inputCls} style={inputStyle} />
                  <input type="number" min="0" step="0.01" value={b.unit_price} onChange={(e) => setBrk(i, { unit_price: e.target.value })} placeholder={`Each (${CURRENCY_PREFIX})`} aria-label="Price each" className={inputCls} style={inputStyle} />
                  <button type="button" onClick={() => setBreaks((bs) => bs.filter((_, j) => j !== i))} aria-label="Remove quantity price" className="w-7 h-7 flex items-center justify-center" style={{ color: c.red }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setBreaks((bs) => [...bs, { min_qty: "", unit_price: "" }])} className="mt-2 font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1" style={{ background: c.surface, color: c.textDim }}><Plus size={12} /> Add quantity price</button>
            <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Example: buy at least 3, R90 each. Counts all options of this product together.</p>
          </div>
          <div data-testid="dept-picker">
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Departments (pick all that apply)</label>
            <div className="flex flex-wrap gap-2">
              {departments.map((d) => {
                const on = deptIds.includes(d.id);
                return (
                  <button key={d.id} type="button" onClick={() => toggleDept(d.id)} aria-pressed={on}
                    className="font-body text-xs font-semibold px-3 py-1.5 rounded-full border"
                    style={{ background: on ? SHOP_GOLD : c.surface, color: on ? "#1a1200" : c.text, borderColor: on ? SHOP_GOLD : c.border }}>{d.name}</button>
                );
              })}
              {departments.length === 0 && <span className="font-body text-xs" style={{ color: c.textFaint }}>No departments yet — the product will show under “Other”.</span>}
            </div>
            {deptIds.length > 1 && <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>The first one you picked is its main department.</p>}
          </div>
          {deptIds.map((did) => {
            const dept = departments.find((d) => d.id === did);
            const tree = flattenCategoryTree(categories.filter((cat) => cat.department_id === did));
            if (!dept || tree.length === 0) return null;
            return (
              <div key={did} data-testid="cat-picker">
                <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Categories in {dept.name}</label>
                <div className="rounded-lg border p-2 space-y-1" style={{ background: c.surface, borderColor: c.border }}>
                  {tree.map((cat) => (
                    <label key={cat.id} className="flex items-center gap-2 cursor-pointer font-body text-sm" style={{ paddingLeft: cat.depth * 16 }}>
                      <input type="checkbox" checked={catIds.includes(cat.id)} onChange={() => toggleCat(cat.id)} />
                      <span>{cat.depth > 0 ? "↳ " : ""}{cat.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          <label className="font-body text-sm flex items-center gap-2" data-testid="quote-only-toggle">
            <input type="checkbox" checked={quoteOnly} onChange={(e) => setQuoteOnly(e.target.checked)} /> Price on request (shoppers ask for a quote instead of adding to cart)
          </label>
          <div data-testid="bundle-admin">
            <div className="font-body text-xs font-semibold mb-1.5" style={{ color: c.textDim }}>Bundle contents (optional)</div>
            {bundle.map((b, i) => (
              <div key={i} className="flex gap-2 mb-2">
                <select value={b.product_id} onChange={(e) => setBundle((bs) => bs.map((x, j) => j === i ? { ...x, product_id: e.target.value } : x))} aria-label="Bundle item" className="flex-1 min-w-0 border rounded-lg px-2 py-2 font-body text-sm" style={{ background: c.surface, borderColor: c.border, color: c.text }}>
                  <option value="">Choose a product…</option>
                  {bundleChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input type="number" min="1" max="99" value={b.qty} onChange={(e) => setBundle((bs) => bs.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} aria-label="Bundle item quantity" className="w-16 border rounded-lg px-2 py-2 font-body text-sm" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
                <button type="button" onClick={() => setBundle((bs) => bs.filter((_, j) => j !== i))} className="font-body text-xs px-2" style={{ color: c.red }}>Remove</button>
              </div>
            ))}
            <button type="button" onClick={() => setBundle((bs) => [...bs, { product_id: "", qty: 1 }])} data-testid="bundle-add" className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surface, color: c.text, border: `1px solid ${c.border}` }}>+ Add a product to this bundle</button>
            {bundle.length > 0 && (() => {
              const worth = bundle.reduce((n, b) => n + (Number(allProducts.find((p) => p.id === b.product_id)?.price) || 0) * (Number(b.qty) || 0), 0);
              return <div className="font-body text-[11px] mt-1.5" style={{ color: c.textFaint }}>Bought separately these cost {formatMoney(worth)}. Set the bundle price above. Stock comes from the products inside, so you don't set it here.</div>;
            })()}
          </div>
          <div data-testid="preorder-admin">
            <label className="font-body text-sm flex items-center gap-2">
              <input type="checkbox" checked={preorder} onChange={(e) => setPreorder(e.target.checked)} data-testid="preorder-toggle" /> Pre-order (take orders without stock)
            </label>
            {preorder && (
              <input value={preorderNote} onChange={(e) => setPreorderNote(e.target.value.slice(0, 80))} placeholder="e.g. Arrives mid-December" aria-label="Pre-order note" data-testid="preorder-note-input"
                className="w-full mt-2 border rounded-lg px-3 py-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            )}
            <div className="font-body text-[11px] mt-1" style={{ color: c.textFaint }}>Stock is not counted for pre-orders. Untick it when the stock arrives and enter the new stock level.</div>
          </div>
          <div className="grid grid-cols-2 gap-3" data-testid="sku-admin">
            <div>
              <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>SKU (optional)</label>
              <input value={skuText} onChange={(e) => setSkuText(e.target.value)} placeholder="e.g. HOOD-BLK-M" aria-label="SKU" data-testid="sku-input"
                className="w-full border rounded-lg px-3 py-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            </div>
            <div>
              <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Barcode (optional)</label>
              <input value={barcodeText} onChange={(e) => setBarcodeText(e.target.value)} placeholder="EAN / UPC" aria-label="Barcode" data-testid="barcode-input" inputMode="numeric"
                className="w-full border rounded-lg px-3 py-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            </div>
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Tags (optional, separated by commas)</label>
            <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="e.g. hoodie, winter, school" aria-label="Tags" data-testid="tags-input"
              className="w-full border rounded-lg px-3 py-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
            <div className="font-body text-[11px] mt-1" style={{ color: c.textFaint }}>Shoppers can search by tags, and the most used ones show as quick links on the shop home.</div>
          </div>
          <div data-testid="personalise-admin">
            <label className="font-body text-sm flex items-center gap-2"><input type="checkbox" checked={personalisable} onChange={(e) => setPersonalisable(e.target.checked)} /> Shoppers can personalise this item (name, number, print or embroidery wording)</label>
            {personalisable && <input value={personaliseLabel} onChange={(e) => setPersonaliseLabel(e.target.value)} placeholder="Label shown to shoppers, e.g. Name and number for the back" aria-label="Personalisation label" maxLength={80}
              className="w-full border rounded-lg px-3 py-2 mt-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />}
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Parcel weight and size (for delivery)</label>
            <div className="grid grid-cols-4 gap-2">
              {[["kg", weightKg, setWeightKg, "0.1"], ["L cm", lengthCm, setLengthCm, "1"], ["W cm", widthCm, setWidthCm, "1"], ["H cm", heightCm, setHeightCm, "1"]].map(([ph, val, set, step]) => (
                <input key={ph} type="number" min="0" step={step} value={val} onChange={(e) => set(e.target.value)} placeholder={ph} aria-label={ph}
                  className="w-full border rounded-lg px-2 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
              ))}
            </div>
            <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Used to price delivery and to check the parcel fits a PAXI bag. Leave blank to use the default weight.</p>
          </div>
          <label className="flex items-center gap-2 border border-dashed rounded-lg px-3 py-3 cursor-pointer font-body text-sm" style={{ borderColor: c.borderStrong, color: file ? c.text : c.textDim }}>
            <Upload size={15} /> {file ? file.name : "Product photo"}
            <input type="file" accept="image/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
          {(file || product.image_url) && (
            <button type="button" onClick={() => setRemoverSource({ kind: "main", source: file || product.image_url })}
              className="font-body text-xs font-semibold px-3 py-2 rounded-full flex items-center gap-1.5" style={{ background: c.surface, color: c.text, border: `1px solid ${c.border}` }}>
              <Wand2 size={13} /> Remove background from photo
            </button>
          )}
          <div data-testid="photo-editor">
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>More photos</label>
            <div className="flex flex-wrap gap-2">
              {keptImages.map((im) => (
                <div key={im.id} className="relative w-14 h-14 rounded-lg overflow-hidden">
                  <img src={toProxiedUrl(im.url)} alt="" className="w-full h-full object-cover" />
                  <button type="button" onClick={() => setKeptImages((l) => l.filter((x) => x.id !== im.id))} aria-label="Remove photo" className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.6)", color: "#fff" }}><X size={11} /></button>
                </div>
              ))}
              {newImages.map((f2, i) => (
                <div key={i} className="relative w-14 h-14 rounded-lg flex items-center justify-center font-body text-[10px] text-center px-1 overflow-hidden" style={{ background: c.surface, color: c.textDim }}>
                  {f2.name.slice(0, 14)}
                  <button type="button" onClick={() => setRemoverSource({ kind: i, source: f2 })} aria-label="Remove background" className="absolute bottom-0.5 left-0.5 w-5 h-5 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.6)", color: "#fff" }}><Wand2 size={11} /></button>
                  <button type="button" onClick={() => setNewImages((l) => l.filter((_, j) => j !== i))} aria-label="Remove photo" className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.6)", color: "#fff" }}><X size={11} /></button>
                </div>
              ))}
              <label className="w-14 h-14 rounded-lg border border-dashed flex items-center justify-center cursor-pointer" style={{ borderColor: c.borderStrong, color: c.textDim }} aria-label="Add photos">
                <Plus size={18} />
                <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length) setNewImages((l) => [...l, ...fs]); e.target.value = ""; }} />
              </label>
            </div>
          </div>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <span className="relative w-4 h-4 shrink-0 rounded flex items-center justify-center" style={{ background: active ? c.accent : "transparent", border: `1px solid ${active ? c.accent : c.borderStrong}` }}>
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="absolute inset-0 opacity-0 cursor-pointer" />
              {active && <CheckCircle2 size={11} color={c.accentText} strokeWidth={3} />}
            </span>
            <span className="font-body text-xs" style={{ color: c.textDim }}>Visible in the shop</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer select-none" data-testid="catalogue-toggle">
            <span className="relative w-4 h-4 shrink-0 rounded flex items-center justify-center" style={{ background: excludeCatalogue ? c.accent : "transparent", border: `1px solid ${excludeCatalogue ? c.accent : c.borderStrong}` }}>
              <input type="checkbox" checked={excludeCatalogue} onChange={(e) => setExcludeCatalogue(e.target.checked)} className="absolute inset-0 opacity-0 cursor-pointer" />
              {excludeCatalogue && <CheckCircle2 size={11} color={c.accentText} strokeWidth={3} />}
            </span>
            <span className="font-body text-xs" style={{ color: c.textDim }}>Exclude from Facebook / Instagram catalogue</span>
          </label>
          {(saving || retryInfo || draft) && (
            <div role="status" data-testid="save-status" className="mb-2 rounded-lg px-3 py-2 font-body text-xs" style={{ background: c.surface, border: `1px solid ${retryInfo ? c.red : c.border}`, color: c.textDim }}>
              {saving ? <>Saving… your changes are also kept safely on this device.</>
                : retryInfo ? <>
                    Couldn't finish saving{retryInfo.error ? ` (${retryInfo.error})` : ""}. Your work is kept on this device.{" "}
                    {retryInfo.at ? `Trying again in ${Math.max(0, Math.ceil((retryInfo.at - Date.now()) / 1000))}s (attempt ${retryInfo.attempt}).` : "Tap Retry when your connection is back."}
                  </>
                : <>Restored your unsaved changes{draft?.savedAt ? ` from ${new Date(draft.savedAt).toLocaleString()}` : ""}. Check them and tap Save.</>}
            </div>
          )}
          {(saving || retryInfo) && (
            <button onClick={onMinimize} data-testid="continue-to-app" className="w-full font-body text-sm font-semibold py-3 rounded-full mb-2" style={{ background: c.surface, color: c.text, border: `1px solid ${c.borderStrong}` }}>
              Continue to the app
            </button>
          )}
          <button onClick={() => { attemptRef.current = 0; submit(); }} disabled={saving || !name.trim() || !price} className="w-full font-body text-sm font-semibold py-3 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: saving ? 0.6 : 1 }}>
            {saving ? "Saving..." : retryInfo ? "Retry now" : "Save product"}
          </button>
        </div>
      </div>
      {removerSource && (
        <div onClick={(e) => e.stopPropagation()}>
          <BackgroundRemover source={removerSource.source} c={c} onClose={() => setRemoverSource(null)}
            onDone={(f) => {
              if (removerSource.kind === "main") setFile(f);
              else setNewImages((l) => l.map((x, j) => (j === removerSource.kind ? f : x)));
              setRemoverSource(null);
            }} />
        </div>
      )}
      {minimized && createPortal(
        <button onClick={onRestore} data-testid="save-pill"
          className="fixed left-1/2 -translate-x-1/2 z-[60] font-body text-xs font-semibold px-4 py-2.5 rounded-full shadow-lg flex items-center gap-2"
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 16px)", background: c.bg, color: c.text, border: `1px solid ${retryInfo ? c.red : c.borderStrong}` }}>
          {retryInfo
            ? <>Couldn't save "{name || "product"}"{retryInfo.at ? ` — retrying in ${Math.max(0, Math.ceil((retryInfo.at - Date.now()) / 1000))}s` : ""}. Tap to review</>
            : <>Saving "{name || "product"}" in the background… tap to view</>}
        </button>, document.body)}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// ADMIN — DEPARTMENTS
// ════════════════════════════════════════════════════════════════════

function AdminDepartments({ departments, categories, products, onReload, onReloadCategories, showToast, requestConfirm, onBack, c }) {
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [managingCatsFor, setManagingCatsFor] = useState(null); // department object, or null

  const countFor = (deptId) => products.filter((p) => productDepts(p).includes(deptId)).length;
  const catCountFor = (deptId) => categories.filter((cat) => cat.department_id === deptId).length;

  const addDepartment = async () => {
    if (!newName.trim()) return;
    setAdding(true);
    const nextPosition = departments.length > 0 ? Math.max(...departments.map((d) => d.position)) + 1 : 0;
    const { error } = await supabase.from("shop_departments").insert({ name: newName.trim(), position: nextPosition });
    setAdding(false);
    if (error) { showToast(`Couldn't add department: ${error.message}`); return; }
    setNewName("");
    await onReload();
  };

  const renameDepartment = async (dept) => {
    if (!renameValue.trim() || renameValue.trim() === dept.name) { setRenamingId(null); return; }
    const { error } = await supabase.from("shop_departments").update({ name: renameValue.trim() }).eq("id", dept.id);
    setRenamingId(null);
    if (error) { showToast(`Couldn't rename: ${error.message}`); return; }
    await onReload();
  };

  const deleteDepartment = (dept) => {
    const affected = countFor(dept.id);
    const affectedCats = catCountFor(dept.id);
    requestConfirm([
      `Delete "${dept.name}"? ${affected > 0 ? `${affected} product${affected === 1 ? "" : "s"} will move to "Other".` : "This can't be undone."}`,
      `Are you sure? ${affectedCats > 0 ? `Its ${affectedCats} categor${affectedCats === 1 ? "y" : "ies"} will be deleted too.` : "This department will be gone for good."}`,
      `Final check — click to permanently delete "${dept.name}".`,
    ], async () => {
      const { error } = await supabase.from("shop_departments").delete().eq("id", dept.id);
      if (error) { showToast(`Couldn't delete: ${error.message}`); return; }
      showToast(affected > 0 ? `Deleted — ${affected} product${affected === 1 ? "" : "s"} moved to "Other".` : "Department deleted.");
      await onReload();
      if (affectedCats > 0) await onReloadCategories(); // its categories cascade-delete with it
    });
  };

  // Swaps position with the neighbour above/below — reordering is just a
  // two-row position swap, no drag-and-drop library needed.
  const move = async (dept, direction) => {
    const idx = departments.findIndex((d) => d.id === dept.id);
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= departments.length) return;
    const other = departments[swapIdx];
    await supabase.from("shop_departments").update({ position: other.position }).eq("id", dept.id);
    await supabase.from("shop_departments").update({ position: dept.position }).eq("id", other.id);
    await onReload();
  };

  if (managingCatsFor) {
    return (
      <AdminCategories department={managingCatsFor} categories={categories} products={products}
        onReload={onReloadCategories} showToast={showToast} requestConfirm={requestConfirm} onBack={() => setManagingCatsFor(null)} c={c} />
    );
  }

  return (
    <div>
      <div className="flex items-center gap-2 mb-5">
        <button onClick={onBack} className="w-8 h-8 flex items-center justify-center rounded-full" style={{ background: c.surface, color: c.textDim }}><ArrowLeft size={14} /></button>
        <LayoutGrid size={20} style={{ color: SHOP_GOLD }} />
        <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">Departments</h1>
      </div>

      <div className="flex items-center gap-2 mb-4">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New department name..."
          onKeyDown={(e) => e.key === "Enter" && addDepartment()}
          className="flex-1 border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
        <button onClick={addDepartment} disabled={!newName.trim() || adding} className="font-body text-sm font-semibold px-4 py-2.5 rounded-full shrink-0" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: newName.trim() ? 1 : 0.5 }}>
          Add
        </button>
      </div>

      {departments.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>
          No departments yet — everything shows under "Other" until you add one.
        </div>
      ) : (
        <div className="space-y-1.5">
          {departments.map((d, i) => (
            <div key={d.id} className="flex items-center gap-2 rounded-xl p-2.5 border" style={{ background: c.surface, borderColor: c.border }}>
              <div className="flex flex-col shrink-0">
                <button onClick={() => move(d, -1)} disabled={i === 0} className="w-6 h-4 flex items-center justify-center" style={{ color: c.textDim, opacity: i === 0 ? 0.3 : 1 }}><ChevronUp size={13} /></button>
                <button onClick={() => move(d, 1)} disabled={i === departments.length - 1} className="w-6 h-4 flex items-center justify-center" style={{ color: c.textDim, opacity: i === departments.length - 1 ? 0.3 : 1 }}><ChevronDown size={13} /></button>
              </div>
              {renamingId === d.id ? (
                <input autoFocus value={renameValue} onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && renameDepartment(d)} onBlur={() => renameDepartment(d)}
                  className="flex-1 border rounded-lg px-2 py-1.5 font-body text-sm outline-none" style={{ background: c.surfaceHover, borderColor: c.borderStrong, color: c.text }} />
              ) : (
                <div className="min-w-0 flex-1">
                  <div className="font-body text-sm font-semibold truncate">{d.name}</div>
                  <div className="font-mono text-[10px]" style={{ color: c.textFaint }}>
                    {countFor(d.id)} product{countFor(d.id) === 1 ? "" : "s"} · {catCountFor(d.id)} categor{catCountFor(d.id) === 1 ? "y" : "ies"}
                  </div>
                </div>
              )}
              {renamingId !== d.id && (
                <button onClick={() => setManagingCatsFor(d)} className="font-body text-[11px] font-semibold px-2.5 py-1.5 rounded-full shrink-0" style={{ background: c.surfaceHover, color: c.text }}>Categories</button>
              )}
              {renamingId !== d.id && (
                <button onClick={() => { setRenamingId(d.id); setRenameValue(d.name); }} className="font-body text-[11px] font-semibold px-2.5 py-1.5 rounded-full shrink-0" style={{ background: c.surfaceHover, color: c.text }}>Rename</button>
              )}
              <button onClick={() => deleteDepartment(d)} className="w-7 h-7 flex items-center justify-center rounded-full shrink-0" style={{ color: c.red }}><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// ADMIN — CATEGORIES (scoped to one department)
// ════════════════════════════════════════════════════════════════════

// The category level(s) of the browse hierarchy: every category belongs to
// exactly one department, and can itself have subcategories, which can have
// their own subcategories, and so on — there's no cap on how deep this goes.
// Top-level add mirrors AdminDepartments' add/rename/reorder/delete pattern;
// CategoryRow below recurses to render (and let you extend) the rest of the tree.
function AdminCategories({ department, categories, products, onReload, showToast, requestConfirm, onBack, c }) {
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [addingUnder, setAddingUnder] = useState(null); // id of the category currently showing an "add subcategory" input
  const [subName, setSubName] = useState("");
  const [addingSub, setAddingSub] = useState(false);

  const deptCategories = categories.filter((cat) => cat.department_id === department.id);
  const topLevel = categoryChildren(deptCategories, null);
  const countFor = (catId) => products.filter((p) => productCats(p).includes(catId)).length;

  const addCategory = async (parentId, name) => {
    if (!name.trim()) return false;
    const siblings = categoryChildren(deptCategories, parentId);
    const nextPosition = siblings.length > 0 ? Math.max(...siblings.map((cat) => cat.position)) + 1 : 0;
    const { error } = await supabase.from("shop_categories").insert({ name: name.trim(), department_id: department.id, parent_category_id: parentId, position: nextPosition });
    if (error) { showToast(`Couldn't add category: ${error.message}`); return false; }
    await onReload();
    return true;
  };

  const addTopLevel = async () => {
    setAdding(true);
    const ok = await addCategory(null, newName);
    setAdding(false);
    if (ok) setNewName("");
  };

  const addSub = async (parentId) => {
    setAddingSub(true);
    const ok = await addCategory(parentId, subName);
    setAddingSub(false);
    if (ok) { setSubName(""); setAddingUnder(null); }
  };

  const renameCategory = async (cat) => {
    if (!renameValue.trim() || renameValue.trim() === cat.name) { setRenamingId(null); return; }
    const { error } = await supabase.from("shop_categories").update({ name: renameValue.trim() }).eq("id", cat.id);
    setRenamingId(null);
    if (error) { showToast(`Couldn't rename: ${error.message}`); return; }
    await onReload();
  };

  const deleteCategory = (cat) => {
    const descendants = categoryDescendantIds(deptCategories, cat.id);
    const affected = countFor(cat.id) + descendants.reduce((sum, id) => sum + countFor(id), 0);
    const subNote = descendants.length > 0 ? ` (and ${descendants.length} subcategor${descendants.length === 1 ? "y" : "ies"})` : "";
    requestConfirm([
      `Delete "${cat.name}"${subNote}? ${affected > 0 ? `${affected} product${affected === 1 ? "" : "s"} will move to "Other".` : "This can't be undone."}`,
      `Are you sure you want to remove "${cat.name}"${subNote}?`,
      `Final check — click to permanently delete "${cat.name}".`,
    ], async () => {
      const { error } = await supabase.from("shop_categories").delete().eq("id", cat.id);
      if (error) { showToast(`Couldn't delete: ${error.message}`); return; }
      showToast(affected > 0 ? `Deleted${subNote} — ${affected} product${affected === 1 ? "" : "s"} moved to "Other".` : `Category deleted${subNote}.`);
      await onReload();
    });
  };

  // Reordering swaps position with a neighbour among the same parent's
  // children only — siblings at every depth reorder independently.
  const move = async (cat, direction) => {
    const siblings = categoryChildren(deptCategories, cat.parent_category_id || null);
    const idx = siblings.findIndex((c2) => c2.id === cat.id);
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= siblings.length) return;
    const other = siblings[swapIdx];
    await supabase.from("shop_categories").update({ position: other.position }).eq("id", cat.id);
    await supabase.from("shop_categories").update({ position: cat.position }).eq("id", other.id);
    await onReload();
  };

  return (
    <div>
      <div className="flex items-center gap-2 mb-5">
        <button onClick={onBack} className="w-8 h-8 flex items-center justify-center rounded-full" style={{ background: c.surface, color: c.textDim }}><ArrowLeft size={14} /></button>
        <LayoutGrid size={20} style={{ color: SHOP_GOLD }} />
        <div>
          <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">Categories</h1>
          <div className="font-mono text-[10px] mt-0.5" style={{ color: c.textFaint }}>in {department.name}</div>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-4">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New top-level category name..."
          onKeyDown={(e) => e.key === "Enter" && addTopLevel()}
          className="flex-1 border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
        <button onClick={addTopLevel} disabled={!newName.trim() || adding} className="font-body text-sm font-semibold px-4 py-2.5 rounded-full shrink-0" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: newName.trim() ? 1 : 0.5 }}>
          Add
        </button>
      </div>

      {topLevel.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>
          No categories in "{department.name}" yet — everything in it shows under "Other" until you add one.
        </div>
      ) : (
        <div className="space-y-1.5">
          {topLevel.map((cat) => (
            <CategoryRow key={cat.id} cat={cat} depth={0} deptCategories={deptCategories} countFor={countFor}
              renamingId={renamingId} renameValue={renameValue} setRenamingId={setRenamingId} setRenameValue={setRenameValue}
              renameCategory={renameCategory} deleteCategory={deleteCategory} move={move}
              addingUnder={addingUnder} setAddingUnder={setAddingUnder} subName={subName} setSubName={setSubName}
              addSub={addSub} addingSub={addingSub} c={c} />
          ))}
        </div>
      )}
    </div>
  );
}

// One row of the category tree, recursing into its own children — this is
// what lets nesting go arbitrarily deep instead of stopping at one level.
function CategoryRow({ cat, depth, deptCategories, countFor, renamingId, renameValue, setRenamingId, setRenameValue, renameCategory, deleteCategory, move, addingUnder, setAddingUnder, subName, setSubName, addSub, addingSub, c }) {
  const kids = categoryChildren(deptCategories, cat.id);
  const siblings = categoryChildren(deptCategories, cat.parent_category_id || null);
  const idx = siblings.findIndex((s) => s.id === cat.id);
  const isRenaming = renamingId === cat.id;
  const isAddingSub = addingUnder === cat.id;

  return (
    <div>
      <div className="flex items-center gap-2 rounded-xl p-2.5 border" style={{ background: c.surface, borderColor: c.border, marginLeft: depth * 18 }}>
        <div className="flex flex-col shrink-0">
          <button onClick={() => move(cat, -1)} disabled={idx === 0} className="w-6 h-4 flex items-center justify-center" style={{ color: c.textDim, opacity: idx === 0 ? 0.3 : 1 }}><ChevronUp size={13} /></button>
          <button onClick={() => move(cat, 1)} disabled={idx === siblings.length - 1} className="w-6 h-4 flex items-center justify-center" style={{ color: c.textDim, opacity: idx === siblings.length - 1 ? 0.3 : 1 }}><ChevronDown size={13} /></button>
        </div>
        {isRenaming ? (
          <input autoFocus value={renameValue} onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && renameCategory(cat)} onBlur={() => renameCategory(cat)}
            className="flex-1 border rounded-lg px-2 py-1.5 font-body text-sm outline-none" style={{ background: c.surfaceHover, borderColor: c.borderStrong, color: c.text }} />
        ) : (
          <div className="min-w-0 flex-1">
            <div className="font-body text-sm font-semibold truncate">{cat.name}</div>
            <div className="font-mono text-[10px]" style={{ color: c.textFaint }}>
              {countFor(cat.id)} product{countFor(cat.id) === 1 ? "" : "s"}
              {kids.length > 0 && ` · ${kids.length} subcategor${kids.length === 1 ? "y" : "ies"}`}
            </div>
          </div>
        )}
        {!isRenaming && (
          <button onClick={() => { setAddingUnder(isAddingSub ? null : cat.id); setSubName(""); }} className="font-body text-[11px] font-semibold px-2.5 py-1.5 rounded-full shrink-0" style={{ background: c.surfaceHover, color: c.text }}>+ Sub</button>
        )}
        {!isRenaming && (
          <button onClick={() => { setRenamingId(cat.id); setRenameValue(cat.name); }} className="font-body text-[11px] font-semibold px-2.5 py-1.5 rounded-full shrink-0" style={{ background: c.surfaceHover, color: c.text }}>Rename</button>
        )}
        <button onClick={() => deleteCategory(cat)} className="w-7 h-7 flex items-center justify-center rounded-full shrink-0" style={{ color: c.red }}><Trash2 size={13} /></button>
      </div>

      {isAddingSub && (
        <div className="flex items-center gap-2 mt-1.5 mb-1.5" style={{ marginLeft: (depth + 1) * 18 }}>
          <input autoFocus value={subName} onChange={(e) => setSubName(e.target.value)} placeholder={`New category under "${cat.name}"...`}
            onKeyDown={(e) => e.key === "Enter" && addSub(cat.id)}
            className="flex-1 border rounded-lg px-3 py-2 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          <button onClick={() => addSub(cat.id)} disabled={!subName.trim() || addingSub} className="font-body text-xs font-semibold px-3 py-2 rounded-full shrink-0" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: subName.trim() ? 1 : 0.5 }}>
            Add
          </button>
        </div>
      )}

      {kids.length > 0 && (
        <div className="space-y-1.5 mt-1.5">
          {kids.map((child) => (
            <CategoryRow key={child.id} cat={child} depth={depth + 1} deptCategories={deptCategories} countFor={countFor}
              renamingId={renamingId} renameValue={renameValue} setRenamingId={setRenamingId} setRenameValue={setRenameValue}
              renameCategory={renameCategory} deleteCategory={deleteCategory} move={move}
              addingUnder={addingUnder} setAddingUnder={setAddingUnder} subName={subName} setSubName={setSubName}
              addSub={addSub} addingSub={addingSub} c={c} />
          ))}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// ADMIN — ORDERS
// ════════════════════════════════════════════════════════════════════

// Courier name + tracking number for an order, saved straight on the order.
// Shoppers see them on the track page.
function TrackingEditor({ order, showToast, onSaved, c }) {
  const [courier, setCourier] = useState(order.courier_name || (order.delivery_method === "paxi" ? "PAXI" : order.delivery_method === "pudo" ? "Pudo" : order.delivery_method === "courier" ? "The Courier Guy" : ""));
  const [tracking, setTracking] = useState(order.tracking_number || "");
  const [saving, setSaving] = useState(false);
  const dirty = (courier.trim() || null) !== (order.courier_name || null) || (tracking.trim() || null) !== (order.tracking_number || null);
  const save = async () => {
    setSaving(true);
    const { error } = await supabase.rpc("admin_set_shop_order_tracking", { p_order_id: order.id, p_courier: courier.trim(), p_tracking: tracking.trim() });
    setSaving(false);
    if (error) { showToast(`Couldn't save tracking: ${error.message}`); return; }
    showToast("Tracking saved.");
    onSaved && onSaved();
  };
  return (
    <div className="grid grid-cols-[1fr_1.4fr_auto] gap-1.5 mt-2.5">
      <input value={courier} onChange={(e) => setCourier(e.target.value)} placeholder="Courier" aria-label="Courier"
        className="border rounded-lg px-2.5 py-2 font-body text-xs outline-none min-w-0" style={{ background: c.bg, borderColor: c.border, color: c.text }} />
      <input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="Tracking number" aria-label="Tracking number"
        className="border rounded-lg px-2.5 py-2 font-body text-xs outline-none min-w-0" style={{ background: c.bg, borderColor: c.border, color: c.text }} />
      <button onClick={save} disabled={!dirty || saving} className="font-body text-xs font-semibold px-3 rounded-lg" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: (!dirty || saving) ? 0.5 : 1 }}>{saving ? "..." : "Save"}</button>
    </div>
  );
}

const DEFAULT_DELIVERY_CONFIG = {
  default_weight_kg: 0.5, free_over: 0,
  collection: { enabled: false, address: "", hours: "" },
  courier: { enabled: false, fee: 0, days: "2 to 4 working days" },
  pudo: { enabled: false, fee: 0, days: "2 to 4 working days" },
  paxi: { enabled: false, standard_fee: 109.95, large_fee: 139.95, days: "3 to 5 working days" },
};

// Module-level on purpose: defining these inside DeliverySettings would give
// them a new identity on every render and drop input focus on each keystroke.
function DField({ label, c, children }) {
  return <label className="block"><span className="font-body text-xs" style={{ color: c.textDim }}>{label}</span>{children}</label>;
}
function DToggle({ checked, onChange, label }) {
  return (
    <label className="flex items-center gap-2 font-body text-sm font-semibold cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

// Admin: which delivery methods are on and what they cost. Stored as JSON in
// shop_settings ("delivery_config"); the server prices every order from it.
function DeliverySettings({ showToast, c }) {
  const [open, setOpen] = useState(false);
  const [cfg, setCfg] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open || cfg) return;
    (async () => {
      const { data } = await supabase.from("shop_settings").select("value").eq("key", "delivery_config").maybeSingle();
      let parsed = {};
      try { parsed = data?.value ? JSON.parse(data.value) : {}; } catch { parsed = {}; }
      const merged = { ...DEFAULT_DELIVERY_CONFIG, ...parsed };
      for (const k of ["collection", "courier", "pudo", "paxi"]) merged[k] = { ...DEFAULT_DELIVERY_CONFIG[k], ...(parsed[k] || {}) };
      setCfg(merged);
    })();
  }, [open]);
  const setMethod = (m, patch) => setCfg((x) => ({ ...x, [m]: { ...x[m], ...patch } }));
  const save = async () => {
    setSaving(true);
    const clean = { ...cfg, default_weight_kg: Number(cfg.default_weight_kg) || 0.5, free_over: Number(cfg.free_over) || 0,
      courier: { ...cfg.courier, fee: Number(cfg.courier.fee) || 0 }, pudo: { ...cfg.pudo, fee: Number(cfg.pudo.fee) || 0 },
      paxi: { ...cfg.paxi, standard_fee: Number(cfg.paxi.standard_fee) || 0, large_fee: Number(cfg.paxi.large_fee) || 0 } };
    const { error } = await supabase.from("shop_settings").upsert({ key: "delivery_config", value: JSON.stringify(clean), updated_at: new Date().toISOString() });
    setSaving(false);
    if (error) { showToast(`Couldn't save: ${error.message}`); return; }
    showToast("Delivery settings saved.");
  };
  const inputCls = "w-full border rounded-lg px-2.5 py-2 font-body text-sm outline-none";
  const inputStyle = { background: c.bg, borderColor: c.border, color: c.text };
  return (
    <div className="rounded-xl border mb-4" style={{ background: c.surface, borderColor: c.border }}>
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between px-3 py-2.5 font-body text-sm font-semibold" aria-expanded={open}>
        <span>Delivery methods and prices</span>{open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>
      {open && !cfg && <div className="px-3 pb-3"><Spinner c={c} /></div>}
      {open && cfg && (
        <div className="px-3 pb-3 space-y-4">
          <p className="font-body text-xs" style={{ color: c.textFaint }}>Switch on the methods you offer. With none switched on, checkout has no delivery step. These are fixed prices you set; they are not live courier quotes.</p>
          <div className="grid grid-cols-2 gap-2">
            <DField c={c} label="Free delivery above (R, 0 = never)"><input type="number" min="0" value={cfg.free_over} onChange={(e) => setCfg((x) => ({ ...x, free_over: e.target.value }))} className={inputCls} style={inputStyle} /></DField>
            <DField c={c} label="Weight if a product has none (kg)"><input type="number" min="0" step="0.1" value={cfg.default_weight_kg} onChange={(e) => setCfg((x) => ({ ...x, default_weight_kg: e.target.value }))} className={inputCls} style={inputStyle} /></DField>
          </div>

          <div className="space-y-2">
            <DToggle checked={!!cfg.collection.enabled} onChange={(v) => setMethod("collection", { enabled: v })} label="Collect from us" />
            {cfg.collection.enabled && (<>
              <DField c={c} label="Collection address"><input value={cfg.collection.address} onChange={(e) => setMethod("collection", { address: e.target.value })} className={inputCls} style={inputStyle} /></DField>
              <DField c={c} label="Collection hours"><input value={cfg.collection.hours} onChange={(e) => setMethod("collection", { hours: e.target.value })} placeholder="Mon to Fri, 9am to 5pm" className={inputCls} style={inputStyle} /></DField>
            </>)}
          </div>

          {[["courier", "Courier to the door (The Courier Guy)"], ["pudo", "Pudo locker"]].map(([m, label]) => (
            <div key={m} className="space-y-2">
              <DToggle checked={!!cfg[m].enabled} onChange={(v) => setMethod(m, { enabled: v })} label={label} />
              {cfg[m].enabled && (
                <div className="grid grid-cols-2 gap-2">
                  <DField c={c} label="Fee (R)"><input type="number" min="0" step="0.01" value={cfg[m].fee} onChange={(e) => setMethod(m, { fee: e.target.value })} className={inputCls} style={inputStyle} /></DField>
                  <DField c={c} label="Time shown to shopper"><input value={cfg[m].days} onChange={(e) => setMethod(m, { days: e.target.value })} className={inputCls} style={inputStyle} /></DField>
                </div>
              )}
            </div>
          ))}

          <div className="space-y-2">
            <DToggle checked={!!cfg.paxi.enabled} onChange={(v) => setMethod("paxi", { enabled: v })} label="PAXI at a PEP store" />
            {cfg.paxi.enabled && (
              <div className="grid grid-cols-2 gap-2">
                <DField c={c} label="Standard bag fee (R, up to 5 kg)"><input type="number" min="0" step="0.01" value={cfg.paxi.standard_fee} onChange={(e) => setMethod("paxi", { standard_fee: e.target.value })} className={inputCls} style={inputStyle} /></DField>
                <DField c={c} label="Large bag fee (R, up to 10 kg)"><input type="number" min="0" step="0.01" value={cfg.paxi.large_fee} onChange={(e) => setMethod("paxi", { large_fee: e.target.value })} className={inputCls} style={inputStyle} /></DField>
                <div className="col-span-2"><DField c={c} label="Time shown to shopper"><input value={cfg.paxi.days} onChange={(e) => setMethod("paxi", { days: e.target.value })} className={inputCls} style={inputStyle} /></DField></div>
                <p className="col-span-2 font-body text-xs" style={{ color: c.textFaint }}>Check current prices with PAXI; they change. Parcels over 10 kg or longer than 60 cm are not offered PAXI.</p>
              </div>
            )}
          </div>

          <button onClick={save} disabled={saving} className="font-body text-xs font-semibold px-4 py-2 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: saving ? 0.6 : 1 }}>{saving ? "Saving..." : "Save delivery settings"}</button>
        </div>
      )}
    </div>
  );
}

const ADMIN_OPEN_STATUSES = ["pending_review", "whatsapp_sent", "paid", "packed", "shipped"];
const ADMIN_FILTERS = [
  ["open", "To handle"], ["returns", "Returns"], ["pending_review", "Pending review"], ["whatsapp_sent", "WhatsApp"], ["paid", "Paid"],
  ["packed", "Packed"], ["shipped", "Shipped"], ["delivered", "Delivered"], ["cancelled", "Cancelled"], ["rejected", "Rejected"], ["all", "All"],
];

export function AdminOrders({ session, products, showToast, onReloadProducts, onOpenProducts, onOpenSales, eftDetails, onEftSaved, business, policies, templates, isAdmin, c }) {
  const [doc, setDoc] = useState(null);
  const [drafting, setDrafting] = useState(false);
  const [orders, setOrders] = useState(null);
  const [filter, setFilter] = useState("open");
  const [search, setSearch] = useState("");
  const [proofUrls, setProofUrls] = useState({});
  const [bankOpen, setBankOpen] = useState(false);
  const [bankDraft, setBankDraft] = useState(eftDetails || "");
  const [savingBank, setSavingBank] = useState(false);

  const [noteCounts, setNoteCounts] = useState({});
  const load = async () => {
    const { data, error } = await supabase.from("shop_orders").select(SHOP_ORDER_SELECT).order("created_at", { ascending: false });
    if (!error) setOrders(data || []);
    // How many private notes each order has, for the "Notes (n)" badge.
    const { data: nrows } = await supabase.from("shop_order_notes").select("order_id").limit(5000);
    const counts = {}; (nrows || []).forEach((r) => { counts[r.order_id] = (counts[r.order_id] || 0) + 1; });
    setNoteCounts(counts);
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { setBankDraft(eftDetails || ""); }, [eftDetails]);

  const viewProof = async (order) => {
    if (!order.payment_proof_path) return;
    const { data, error } = await supabase.storage.from("shop-payment-proofs").createSignedUrl(order.payment_proof_path, 120);
    if (error || !data) { showToast("Couldn't generate a link to the proof."); return; }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  };

  // Status changes go through the server: it also puts stock back when an
  // order is rejected, cancelled or refunded (and reserves it for old orders
  // that never did), so stock can't drift out of sync with orders.
  const setStatus = async (order, status) => {
    if ((status === "cancelled" || status === "rejected") && !window.confirm(`Mark ${order.order_number} as ${status}? Its items go back into stock.`)) return;
    const { error } = await supabase.rpc("admin_set_shop_order_status", { p_order_id: order.id, p_status: status });
    if (error) { showToast(`Couldn't update order: ${error.message}`); return; }
    showToast(`${order.order_number} marked ${STATUS_META[status]?.label.toLowerCase() || status}.`);
    onReloadProducts && onReloadProducts();
    await load();
  };

  const saveBank = async () => {
    setSavingBank(true);
    const { error } = await supabase.from("shop_settings").upsert({ key: "eft_details", value: bankDraft.trim(), updated_at: new Date().toISOString() });
    setSavingBank(false);
    if (error) { showToast(`Couldn't save: ${error.message}`); return; }
    showToast(bankDraft.trim() ? "Bank details saved." : "Bank details cleared. They won't show at checkout.");
    onEftSaved && onEftSaved();
  };

  if (orders === null) return <Spinner c={c} />;
  const q = search.trim().toLowerCase();
  const hasOpenReturn = (o) => returnIsOpen(latestReturn(o.shop_return_requests));
  const byFilter = filter === "all" ? orders : filter === "returns" ? orders.filter(hasOpenReturn) : filter === "open" ? orders.filter((o) => ADMIN_OPEN_STATUSES.includes(o.status)) : orders.filter((o) => o.status === filter);
  const filtered = q ? byFilter.filter((o) => [o.order_number, o.buyer_username, o.contact_phone].some((v) => (v || "").toLowerCase().includes(q))) : byFilter;
  const countFor = (f) => f === "all" ? orders.length : f === "returns" ? orders.filter(hasOpenReturn).length : f === "open" ? orders.filter((o) => ADMIN_OPEN_STATUSES.includes(o.status)).length : orders.filter((o) => o.status === f).length;

  // What can happen next to an order, in the order a parcel moves.
  const actionsFor = (o) => {
    switch (o.status) {
      case "pending_review": return [["paid", "Approve payment", "good"], ["rejected", "Reject", "bad"]];
      case "whatsapp_sent": return [["paid", "Mark paid", "good"], ["cancelled", "Cancel", "bad"]];
      case "paid": return [["packed", "Mark packed", "good"], ["cancelled", "Cancel", "bad"]];
      case "packed": return [["shipped", "Mark shipped", "good"], ["cancelled", "Cancel", "bad"]];
      case "shipped": return [["delivered", "Mark delivered", "good"]];
      default: return [];
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <ClipboardList size={20} style={{ color: SHOP_GOLD }} />
          <h1 className="text-2xl font-extrabold tracking-tight leading-none">Orders</h1>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setDrafting(true)} data-testid="new-order" className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200" }}>+ New order</button>
          <button onClick={onOpenSales} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surface, color: c.textDim }}>Sales</button>
          {isAdmin && <button onClick={onOpenProducts} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surface, color: c.textDim }}>Products</button>}
        </div>
      </div>

      {isAdmin && <>
      <div className="rounded-xl border mb-4" style={{ background: c.surface, borderColor: c.border }}>
        <button onClick={() => setBankOpen((v) => !v)} className="w-full flex items-center justify-between px-3 py-2.5 font-body text-sm font-semibold" aria-expanded={bankOpen}>
          <span>Bank details shown at checkout {!eftDetails && <span className="font-normal" style={{ color: c.red }}>(not set, hidden from shoppers)</span>}</span>
          {bankOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {bankOpen && (
          <div className="px-3 pb-3 space-y-2">
            <textarea value={bankDraft} onChange={(e) => setBankDraft(e.target.value)} rows={6}
              placeholder={"Bank: ...\nAccount name: ...\nAccount number: ...\nBranch code: ...\nReference: your order number"}
              className="w-full border rounded-lg px-3 py-2.5 font-mono text-xs outline-none" style={{ background: c.bg, borderColor: c.border, color: c.text }} />
            <button onClick={saveBank} disabled={savingBank} className="font-body text-xs font-semibold px-4 py-2 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: savingBank ? 0.6 : 1 }}>
              {savingBank ? "Saving..." : "Save bank details"}
            </button>
          </div>
        )}
      </div>

      <BusinessDetailsPanel business={business} onSaved={onEftSaved} showToast={showToast} c={c} />
      <MessageTemplatesPanel templates={templates} onSaved={onEftSaved} showToast={showToast} c={c} />
      <PoliciesPanel policies={policies} onSaved={onEftSaved} showToast={showToast} c={c} />
      <DiscountCodesPanel showToast={showToast} c={c} />
      {isAdmin && <AutoDiscountsPanel showToast={showToast} c={c} />}
      <GiftCardsPanel showToast={showToast} c={c} />
      {isAdmin && <RewardsAdminPanel showToast={showToast} c={c} />}
      {drafting && <DraftOrderModal products={products} onClose={() => setDrafting(false)} onCreated={() => { load(); onReloadProducts && onReloadProducts(); }} showToast={showToast} c={c} />}
      <TeamPanel showToast={showToast} c={c} />
      <ActivityLogPanel c={c} />

      <DeliverySettings showToast={showToast} c={c} />
      </>}
      <StockAlertsPanel showToast={showToast} c={c} />
      <QuotesPanel isAdmin={isAdmin} business={business} showToast={showToast} onOrderCreated={load} c={c} />

      <div className="relative mb-3">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: c.textFaint }} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by order number, name or phone" aria-label="Search orders"
          className="w-full border rounded-lg pl-9 pr-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
      </div>

      <div className="flex gap-1.5 mb-4 overflow-x-auto no-scrollbar">
        {ADMIN_FILTERS.map(([f, label]) => (
          <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className="shrink-0 font-body text-xs font-semibold px-3 py-1.5 rounded-full"
            style={filter === f ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim, border: `1px solid ${c.border}` }}>
            {label} <span style={{ opacity: 0.6 }}>{countFor(f)}</span>
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>No orders here.</div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((o) => (
            <div key={o.id} className="rounded-xl p-3 border" style={{ background: c.surface, borderColor: c.border }}>
              <div className="flex items-center justify-between mb-1">
                <span className="font-mono text-sm font-bold" style={{ color: SHOP_GOLD }}>{o.order_number}</span>
                <StatusBadge status={o.status} c={c} />
              </div>
              <div className="font-body text-sm font-semibold">{o.buyer_username}</div>
              <div className="font-body text-xs mb-1.5" style={{ color: c.textFaint }}>
                {new Date(o.created_at).toLocaleString()} · {o.checkout_method.replace("_", " ")}
                {o.contact_phone && ` · ${o.contact_phone}`}
              </div>
              {(o.shop_order_items || []).map((it) => (
                <div key={it.id} className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}>
                  <span>{it.qty}x {it.product_name}{it.personalisation && <span className="block" style={{ color: c.text }} data-testid="item-personalisation"><b>Personalised:</b> {it.personalisation}</span>}</span>
                  <span>{formatMoney(it.qty * it.unit_price)}</span>
                </div>
              ))}
              {o.delivery_note && <div className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Note: {o.delivery_note}</div>}
              <OrderNotes orderId={o.id} count={noteCounts[o.id] || 0} userId={session?.user?.id} isAdmin={isAdmin} showToast={showToast}
                onCountChange={(id, n) => setNoteCounts((m) => ({ ...m, [id]: n }))} c={c} />
              {o.delivery_method && (
                <div className="font-body text-xs mt-1.5 rounded-lg px-2.5 py-1.5" style={{ background: c.bg, color: c.textDim }}>
                  {deliverySummary(o)}{Number(o.delivery_fee) > 0 ? ` · ${formatMoney(o.delivery_fee)}` : " · free"}
                </div>
              )}
              <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t" style={{ borderColor: c.border }}>
                <span className="font-body text-xs font-semibold">{Number(o.gift_card_amount) > 0 ? `To collect (after gift card ${formatMoney(o.gift_card_amount)})` : `Total${Number(o.delivery_fee) > 0 ? " (with delivery)" : ""}`}</span>
                <span className="font-mono text-sm font-bold">{formatMoney(Number(o.subtotal) - Number(o.discount_amount || 0) + Number(o.delivery_fee || 0) - Number(o.gift_card_amount || 0))}</span>
              </div>
              {["packed", "shipped", "delivered"].includes(o.status) && o.delivery_method && o.delivery_method !== "collection" && (
                <TrackingEditor order={o} showToast={showToast} onSaved={load} c={c} />
              )}

              {latestReturn(o.shop_return_requests) && (
                <ReturnAdminPanel key={latestReturn(o.shop_return_requests).id + latestReturn(o.shop_return_requests).status} ret={latestReturn(o.shop_return_requests)}
                  canRefund={isAdmin} onChanged={(a) => { load(); if (a === "refund") onReloadProducts && onReloadProducts(); }} showToast={showToast} c={c} />
              )}
              <div className="flex items-center gap-1.5 mt-2.5 flex-wrap">
                {o.payment_proof_path && (
                  <button onClick={() => viewProof(o)} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>View proof</button>
                )}
                <DocButtons status={o.status} c={c} packing hasLabel={!!o.delivery_method && o.delivery_method !== "collection"}
                  onOpen={async (kind) => setDoc({ order: normalizeOrder(o, kind === "receipt" ? await fetchPaidAt(o.id) : null), kind })} />
                <MessageCustomerButton order={o} business={business} templates={templates} c={c} />
                {actionsFor(o).map(([status, label, tone]) => (
                  <button key={status} onClick={() => setStatus(o, status)} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full"
                    style={tone === "good" ? { background: c.greenSoft, color: c.greenText } : { background: c.redSoft, color: c.red }}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {doc && <OrderDocument order={doc.order} kind={doc.kind} business={business} eftDetails={eftDetails} onClose={() => setDoc(null)} />}
    </div>
  );
}
