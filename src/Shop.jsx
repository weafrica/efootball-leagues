import { useState, useEffect, useRef, useDeferredValue, Suspense, lazy } from "react";
import { supabase } from "./supabaseClient";
import { logActivity } from "./activityLog";
import { compressImage } from "./utils/imageCompress";
import { toProxiedUrl } from "./utils/mediaUrl";
import { ShopHeroBanner } from "./ShopHeroBanner.jsx";
import ShopThumb from "./ShopThumb.jsx";
import { OrderProgress, TrackingBox } from "./ShopOrderProgress.jsx";
import ProductReviews, { StarRow } from "./ShopReviews.jsx";
import { parseTemplates } from "./ShopMessages.jsx";
import { ReturnStatus, RequestReturn, RETURNABLE_STATUSES, latestReturn, returnIsOpen } from "./ShopReturns.jsx";
import { QuoteRequestForm, QuoteLookup } from "./ShopQuotes.jsx";
import { searchProducts, suggestWord } from "./ShopSearch.js";
import ShopAssistant from "./ShopAssistant.jsx";
import { TrustStrip, trustItems, parseDeliveryConfig } from "./ShopTrustStrip.jsx";
import { ShopFooter, parsePolicies, WishlistProvider, useWishlistState, HeartButton } from "./ShopFooter.jsx";
import { useAutoDiscounts, bestAutoDiscount, AutoDiscountNudge } from "./ShopAutoDiscounts.jsx";
import { DiscountBox, StockAlertForm } from "./ShopPromos.jsx";
import { GiftCardBox } from "./ShopGiftCards.jsx";
import { useRewards, planRewards, RewardsBox, RewardsPage } from "./ShopRewards.jsx";
import { OrderDocument, normalizeOrder, fetchPaidAt, paidAtFromHistory, parseBusiness, RECEIPT_STATUSES, NO_DOCUMENT_STATUSES } from "./ShopDocuments.jsx";
import { ArrowLeft, X, Plus, Minus, Trash2, Upload, CheckCircle2, XCircle, Clock, Package, Settings2, MessageCircle, CreditCard, ShoppingCart, SlidersHorizontal, Search, ClipboardList, Image as ImageIcon, Truck, LayoutGrid, Share2, ChevronRight, AlertTriangle, Facebook, FileText, Heart, Star } from "lucide-react";

// Admin screens are only ever opened by staff, so they load on demand instead of
// weighing down every shopper's first visit.
const AdminSales = lazy(() => import("./ShopSales.jsx"));
const AdminProducts = lazy(() => import("./ShopAdmin.jsx").then((m) => ({ default: m.AdminProducts })));
const AdminOrders = lazy(() => import("./ShopAdmin.jsx").then((m) => ({ default: m.AdminOrders })));

// ════════════════════════════════════════════════════════════════════
// SHOP CONFIGURATION — edit these as the real store comes together.
// Nothing below this block needs to change for that.
// ════════════════════════════════════════════════════════════════════

// WhatsApp number orders get sent to for the "Order on WhatsApp" checkout
// option. Digits only, with country code, no spaces or symbols — e.g. a
// South African number would be "27821234567". Leave blank to hide that
// checkout option entirely.
export const SHOP_WHATSAPP_NUMBER = "+27694362789";
// From this many of one product, shoppers can ask for a bulk price on WhatsApp.
const BULK_QUOTE_MIN = 6;

// EFT / bank-transfer details are no longer hard-coded: the admin edits them
// in Orders > "Bank details shown at checkout" and they're stored in the
// shop_settings table (key "eft_details"). Blank = the bank block is hidden.

// Shown next to the EFT details as an alternative way to pay manually.
export const SHOP_MUKURU_DETAILS = `Receiver name: Saul
Receiver phone: +27694362789
Reference: your order number (shown after you submit)`;

// Flip to true once a real payment gateway (Paystack, Flutterwave, Yoco,
// etc.) is wired up in payWithGateway() below. Until then the card option
// is visible but disabled, so nothing breaks in production.
export const SHOP_GATEWAY_ENABLED = false;

// iKhokha Pay Link — a reusable link where the buyer enters the amount
// themselves. We open it in a new tab and log the order as pending review,
// same as the WhatsApp flow, since a static link has no automatic
// payment-confirmation callback back into this app. Leave blank to hide
// this checkout option.
// Card payments run through the create-shop-payment edge function (iKhokha API).
// Card payments (iKhokha) are switched off until the live keys are in place.
// Set to true to show the Card tab at checkout again.
export const SHOP_CARD_ENABLED = false;

export const SHOP_GOLD = "#D4A017";
export const CURRENCY_PREFIX = "R"; // South African Rand — change if selling elsewhere
export const formatMoney = (n) => `${CURRENCY_PREFIX}${Number(n).toLocaleString("en-ZA")}`;

// Options (variants), quantity prices and photos. The server re-prices every
// order with the same rules (shop_unit_price), this only mirrors them for display.
const activeVariants = (p) => (p?.variants || []).filter((v) => v.active);
// A product can sit in several departments and categories (dept_ids / cat_ids,
// filled in by loadProducts); department_id / category_id are its main ones.
export const productDepts = (p) => p.dept_ids || (p.department_id ? [p.department_id] : []);
export const productCats = (p) => p.cat_ids || (p.category_id ? [p.category_id] : []);
// "You may also like": other in-stock products from the same categories and
// departments, closest match first.
const relatedProducts = (product, products, limit = 8) => {
  const cats = new Set(productCats(product)), depts = new Set(productDepts(product));
  return (products || [])
    .filter((p) => p.id !== product.id && p.active && (p.preorder || p.stock_qty !== 0))
    .map((p) => ({ p, score: productCats(p).filter((id) => cats.has(id)).length * 3 + productDepts(p).filter((id) => depts.has(id)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.p.rating_avg || 0) - (a.p.rating_avg || 0))
    .slice(0, limit).map((x) => x.p);
};
const lineKey = (it) => `${it.productId}:${it.variantId || ""}`;
const unitPriceFor = (product, variantId, totalQty) => {
  const v = variantId ? (product.variants || []).find((x) => x.id === variantId) : null;
  let unit = Number(v?.price ?? product.price);
  const best = (product.breaks || []).filter((b) => b.min_qty <= totalQty).sort((a, b) => b.min_qty - a.min_qty)[0];
  if (best) unit = Math.min(unit, Number(best.unit_price));
  return unit;
};
export const productPhotos = (p) => {
  const urls = [p.image_url, ...(p.images || []).map((i) => i.url)].filter(Boolean);
  return urls.filter((u, i) => urls.indexOf(u) === i);
};
// Cart lines with the current price (variant + quantity price) and full name.
const priceCartLines = (cart, products) => {
  const byId = new Map((products || []).map((p) => [p.id, p]));
  const qtyOf = new Map();
  cart.forEach((it) => qtyOf.set(it.productId, (qtyOf.get(it.productId) || 0) + it.qty));
  return cart.map((it) => {
    const p = byId.get(it.productId);
    const price = p ? unitPriceFor(p, it.variantId, qtyOf.get(it.productId)) : it.price;
    return { ...it, key: lineKey(it), price, listPrice: p ? Number((p.variants || []).find((v) => v.id === it.variantId)?.price ?? p.price) : it.price,
      name: it.variantName ? `${it.name} (${it.variantName})` : it.name };
  });
};

const CART_KEY = "efootball-shop-cart-v1";

// The last catalogue this device saw, so the shop paints instantly on repeat
// visits while fresh data loads in the background. Never trusted for orders:
// prices and stock are always re-checked by the server.
const CATALOG_KEY = "wa-shop-catalog-v1";
function readCatalogCache(field) {
  try { const v = JSON.parse(localStorage.getItem(CATALOG_KEY) || "null"); return v && Array.isArray(v[field]) ? v[field] : null; } catch { return null; }
}
function writeCatalogCache(field, value) {
  try {
    const cur = JSON.parse(localStorage.getItem(CATALOG_KEY) || "{}") || {};
    localStorage.setItem(CATALOG_KEY, JSON.stringify({ ...cur, [field]: value }));
  } catch { /* storage full or unavailable: the shop just loads as before */ }
}
const DELIVERY_LABELS = { collection: "Collect from us", courier: "Courier to your door", pudo: "Pudo locker", paxi: "PAXI at a PEP store" };
// One short line describing where an order is going.
export function deliverySummary(o) {
  if (!o.delivery_method) return "";
  const label = DELIVERY_LABELS[o.delivery_method] || o.delivery_method;
  const a = o.delivery_address;
  const where = a ? [a.street, a.suburb, a.city, a.province, a.postal_code].filter(Boolean).join(", ") : (o.delivery_point || "");
  return where ? `${label}: ${where}` : label;
}
export const numOrNull = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));

// Postgres egress fix (postgres-egress-fix-plan.md Step 2) — the order
// queries below used to select("*, shop_order_items(*)"). Narrowed to
// exactly the fields this file reads (verified against every `o.` / `it.`
// property access in MyOrders and AdminOrders below).
export const SHOP_ORDER_SELECT = "id, order_number, created_at, status, subtotal, buyer_username, buyer_email, checkout_method, contact_phone, delivery_note, payment_proof_path, delivery_method, delivery_address, delivery_point, delivery_fee, discount_code, discount_amount, gift_card_amount, credit_amount, points_amount, courier_name, tracking_number, shop_order_items(id, qty, product_id, variant_id, product_name, unit_price, personalisation), shop_return_requests(id, status, reason, admin_note, created_at)";

function waLink(phone, text) {
  const digits = (phone || "").replace(/\D/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

// Shared product links use a clean path — weafrica.co.za/shop/<id> — rather
// than a query string, so they read like a real page and not like a param
// dump. Requires the SPA fallback rewrite in vercel.json so any /shop/<id>
// path still serves index.html.
// Always the public address, even when shared from the installed shop app or
// a preview URL, so every link people send lands on https://weafrica.co.za/shop.
const SHOP_PUBLIC_URL = "https://weafrica.co.za/shop";
function buildProductLink(product) {
  return `${SHOP_PUBLIC_URL}/${product.id}`;
}

function loadCart() {
  try { return JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { return []; }
}
const RECENT_KEY = "weafrica_shop_recent";

function persistCart(items) {
  try { localStorage.setItem(CART_KEY, JSON.stringify(items)); } catch { /* storage unavailable */ }
}

// Placeholder for wiring up a real gateway later — kept here so the whole
// checkout flow (order creation, cart clearing, confirmation) already
// exists and this is the only piece left to fill in. Should return
// { success, reference } once real integration lands.
async function payWithGateway() {
  return { success: false, reference: null };
}

// "Cards accepted" indicator for the card payment option — renders the
// Mastercard/Visa logo image the site owner supplies at
// /public/card-brands.png (drop the real file in yourself; nothing here
// reproduces the artwork).
function CardBrandsBadge({ c }) {
  return <img src="/card-brands.png" alt="Mastercard, Visa" className="h-5 w-auto object-contain" />;
}

export function Spinner({ c }) {
  return (
    <div className="flex items-center justify-center h-40">
      <div className="w-7 h-7 rounded-full animate-spin" style={{ border: `2px solid ${c.green}`, borderTopColor: "transparent" }} />
    </div>
  );
}

export const STATUS_META = {
  pending_review: { label: "Pending review", icon: Clock, color: "#B8860B" },
  paid: { label: "Paid", icon: CheckCircle2, color: "#2D6A4F" },
  rejected: { label: "Rejected", icon: XCircle, color: "#C4293A" },
  whatsapp_sent: { label: "Sent via WhatsApp", icon: MessageCircle, color: "#25D366" },
  fulfilled: { label: "Fulfilled", icon: Truck, color: "#2D6A4F" },
  packed: { label: "Packed", icon: Package, color: "#1B6C8F" },
  shipped: { label: "Shipped", icon: Truck, color: "#7B3FA0" },
  delivered: { label: "Delivered", icon: CheckCircle2, color: "#2D6A4F" },
  cancelled: { label: "Cancelled", icon: XCircle, color: "#888" },
  refunded: { label: "Refunded", icon: XCircle, color: "#888" },
};

export function StatusBadge({ status, c }) {
  const meta = STATUS_META[status] || { label: status, icon: Clock, color: c.textDim };
  const Icon = meta.icon;
  return (
    <span className="inline-flex items-center gap-1 font-body text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: `${meta.color}22`, color: meta.color }}>
      <Icon size={11} /> {meta.label}
    </span>
  );
}

// ════════════════════════════════════════════════════════════════════
// MAIN PAGE
// ════════════════════════════════════════════════════════════════════

// Guards destructive admin actions (delete product, department, category)
// behind several sequential confirmations rather than one click — same
// pattern as Matchday's own ConfirmStepModal, kept as a local copy here
// since Shop.jsx loads as its own lazy chunk and manages its own toast
// state independently of the rest of the app. `flow` is
// { steps, step, action } from requestConfirm/advanceConfirm below.
function ConfirmStepModal({ flow, onCancel, onAdvance, c }) {
  if (!flow) return null;
  const { steps, step } = flow;
  const isLast = step === steps.length - 1;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4" style={{ background: "rgba(0,0,0,0.65)" }} onClick={onCancel}>
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl p-5" style={{ background: c.bg, border: `1px solid ${c.border}` }}>
        <div className="flex items-center gap-2 mb-3" style={{ color: "#E63946" }}>
          <AlertTriangle size={16} />
          <span className="font-mono text-[10px] uppercase tracking-wider">Confirm {step + 1} of {steps.length}</span>
        </div>
        <div className="text-sm mb-5" style={{ color: c.text }}>{steps[step]}</div>
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 text-sm font-semibold px-4 py-2.5 rounded-full" style={{ background: c.surface, color: c.text }}>
            Cancel
          </button>
          <button onClick={onAdvance} className="flex-1 text-sm font-semibold px-4 py-2.5 rounded-full" style={{ background: "#E63946", color: "#fff" }}>
            {isLast ? "Yes, do it" : "Yes, continue"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ShopPage({ c, session, profile, isAdmin, onBack, onRequireAuth, initialProductId }) {
  // A link like weafrica.co.za/shop?quote=QT-1001 opens the customer's quote screen.
  const [quoteRef] = useState(() => { try { return (new URLSearchParams(window.location.search).get("quote") || "").slice(0, 20).toUpperCase(); } catch { return ""; } });
  const [keepProducts, setKeepProducts] = useState(false); // product screen kept alive (hidden) while a save runs in the background
  const [subview, setSubview] = useState(() => (window.history.state?.shopNav ? window.history.state.shopSubview : null) || (quoteRef ? "quote" : "browse"));
  const [products, setProducts] = useState(() => readCatalogCache("products"));
  const [departments, setDepartments] = useState(() => readCatalogCache("departments"));
  const [categories, setCategories] = useState(() => readCatalogCache("categories"));
  const [catalogFresh, setCatalogFresh] = useState(false); // true once this visit has loaded the live catalogue
  const [cart, setCart] = useState(loadCart);
  const [activeProduct, setActiveProduct] = useState(null);
  // "Customers also bought": products that real orders contain alongside this one.
  const [alsoBoughtIds, setAlsoBoughtIds] = useState([]);
  useEffect(() => {
    const id = activeProduct?.id;
    setAlsoBoughtIds([]);
    if (!id) return undefined;
    let cancelled = false;
    supabase.rpc("shop_also_bought", { p_product_id: id, p_limit: 6 }).then(({ data, error }) => {
      if (!cancelled) setAlsoBoughtIds(!error && Array.isArray(data) ? data : []);
    });
    return () => { cancelled = true; };
  }, [activeProduct?.id]);
  // Product ids this shopper opened lately (newest first), kept on this
  // device only. Powers the "Recently viewed" row on the shop home.
  const [recentIds, setRecentIds] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string" || typeof x === "number").slice(0, 12) : []; } catch { return []; }
  });
  useEffect(() => {
    const id = activeProduct?.id;
    if (id == null) return;
    setRecentIds((prev) => {
      const next = [id, ...prev.filter((x) => x !== id)].slice(0, 12);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next;
    });
  }, [activeProduct]);
  // Shop activity goes into the same log Matchday uses, so the admin can see it
  // (signed-in shoppers only; logActivity skips anyone not signed in).
  useEffect(() => {
    if (activeProduct?.id == null) return;
    logActivity("shop_product_viewed", { product_id: activeProduct.id, product_name: activeProduct.name });
  }, [activeProduct?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (subview === "checkout") logActivity("shop_checkout_started");
  }, [subview]);
  const [myOrders, setMyOrders] = useState(null);
  const [rewards, reloadRewards] = useRewards(session);
  const [lastOrderNumber, setLastOrderNumber] = useState(null);
  // Coming back from the card page: weafrica.co.za/shop?paid=success&order=WA-10020
  useEffect(() => {
    let paid = "", order = "";
    try { const q = new URLSearchParams(window.location.search); paid = q.get("paid") || ""; order = (q.get("order") || "").slice(0, 20); } catch { return; }
    if (!paid) return;
    if (order) setLastOrderNumber(order);
    setSubview("track");
    showToast(paid === "success"
      ? `Payment received. Order ${order} is confirmed. You can follow it under Track order.`
      : `Payment ${paid === "cancel" ? "cancelled" : "didn't go through"}. Order ${order} is saved but unpaid. Contact us to pay another way.`);
    try { window.history.replaceState(window.history.state, "", window.location.pathname); } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [eftDetails, setEftDetails] = useState("");
  const [business, setBusiness] = useState(() => parseBusiness(""));
  const [policies, setPolicies] = useState(() => parsePolicies(""));
  const [deliveryCfg, setDeliveryCfg] = useState({});
  const [msgTemplates, setMsgTemplates] = useState(() => parseTemplates(""));
  const wishlist = useWishlistState();
  // Helpers (shop staff) get the order tools but not the owner's controls.
  const [isStaff, setIsStaff] = useState(false);
  useEffect(() => {
    let off = false;
    if (!session?.user?.id || isAdmin) { setIsStaff(false); return undefined; }
    supabase.from("shop_staff").select("user_id").eq("user_id", session.user.id).maybeSingle().then(({ data }) => { if (!off) setIsStaff(!!data); });
    return () => { off = true; };
  }, [session?.user?.id, isAdmin]);
  const isTeam = isAdmin || isStaff;
  const [toast, setToast] = useState(null);
  // Guards deleting a product, department, or category behind several
  // sequential confirmations — same requestConfirm/advanceConfirm shape
  // Matchday's admin actions use. { steps, step, action }
  const [confirmFlow, setConfirmFlow] = useState(null);
  const requestConfirm = (steps, action) => setConfirmFlow({ steps, step: 0, action });
  const cancelConfirm = () => setConfirmFlow(null);
  const advanceConfirm = () => {
    setConfirmFlow((prev) => {
      if (!prev) return prev;
      if (prev.step >= prev.steps.length - 1) {
        prev.action();
        return null;
      }
      return { ...prev, step: prev.step + 1 };
    });
  };
  const [sharedLinkHandled, setSharedLinkHandled] = useState(false);
  const [restoredProductHandled, setRestoredProductHandled] = useState(false);
  // Which department/category the shopper has drilled into on the browse
  // screen — "all"/[] means the shop's own root (department directory, no
  // category selected). Lifted up from DepartmentBrowser (rather than kept
  // local to it) so drilling in/out can be tracked in the same real
  // browser-history stack as everything else — otherwise swipe-back has
  // nothing to step through and jumps straight past every drill-down level.
  const [shopDept, setShopDept] = useState(() => (window.history.state?.shopNav ? window.history.state.shopDept : null) || "all");
  const [shopCatPath, setShopCatPath] = useState(() => (window.history.state?.shopNav && Array.isArray(window.history.state.shopCatPath)) ? window.history.state.shopCatPath : []);

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast((t) => (t === msg ? null : t)), 3000); };

  useEffect(() => { persistCart(cart); }, [cart]);

  // Real browser-history navigation inside the shop itself: browsing → cart
  // → checkout, and opening/closing a product modal, are all real history
  // entries layered on top of whichever entry the parent (App or
  // PublicHome) already pushed for "entering the shop". That way swiping
  // back inside the shop steps back through cart/checkout/product screens
  // one at a time, and only leaves the shop once you're back at its root.
  //
  // The base context here is hardcoded (appView: true, view: "shop",
  // activeLeagueId: null) rather than captured from window.history.state at
  // mount, because this component only ever renders while the parent's
  // `view` is already "shop" — and capturing it dynamically raced against
  // the parent's own history push (child effects run before parent effects
  // within the same commit), which meant the very first shop navigation
  // could silently overwrite the entry the parent had just pushed for
  // "entering the shop" before it existed, leaving nothing correct to land
  // on and making back skip straight past every shop screen.
  const shopNavFirstRef = useRef(true);
  useEffect(() => {
    // Skip the very first run entirely — the parent (App/PublicHome) has
    // already pushed a real entry for "entering the shop" by the time this
    // renders, so there's nothing more to record for the initial browse
    // view. ShopPage re-mounts fresh every single time the shop is opened
    // (unlike the parent, which only mounts once for the whole session), so
    // treating this "first write" the same way the parent treats its own
    // would mean *every* shop visit does a destructive replaceState over
    // whatever entry was already current — silently overwriting the very
    // entry the parent just created.
    if (shopNavFirstRef.current) { shopNavFirstRef.current = false; return; }
    const productId = activeProduct?.id ?? null;
    const state = { appView: true, view: "shop", activeLeagueId: null, shopNav: true, shopSubview: subview, shopProductId: productId, shopDept, shopCatPath };
    const cur = window.history.state;
    const catPathEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
    if (cur && cur.shopNav && cur.shopSubview === subview && (cur.shopProductId ?? null) === productId
      && (cur.shopDept || "all") === shopDept && catPathEqual(cur.shopCatPath || [], shopCatPath)) return;
    window.history.pushState(state, "", productId ? `/shop/${productId}` : "/shop");
  }, [subview, activeProduct, shopDept, shopCatPath]);

  useEffect(() => {
    const onPopState = (e) => {
      const state = e.state;
      if (!state) {
        // The page's very first history entry has no state (e.g. the shop app
        // opened directly): that is the shop root, so close whatever is open.
        setSubview("browse");
        setShopDept("all");
        setShopCatPath([]);
        setActiveProduct(null);
        return;
      }
      if (state.shopNav) {
        setSubview(state.shopSubview || "browse");
        setShopDept(state.shopDept || "all");
        setShopCatPath(Array.isArray(state.shopCatPath) ? state.shopCatPath : []);
        if (state.shopProductId && products) {
          const found = products.find((p) => String(p.id) === String(state.shopProductId));
          setActiveProduct(found || null);
        } else {
          setActiveProduct(null);
        }
        return;
      }
      // Landing back on the bare entry the parent pushed for "entering the
      // shop" (no shopNav tag, since that entry belongs to the parent, not
      // us) still means "shop root, nothing open" from this component's own
      // point of view — reset local state to match instead of silently
      // ignoring it, or the *next* back press would jump straight past this
      // point to wherever's beneath the shop entirely (e.g. Home).
      if (state.appView && state.view === "shop") {
        setSubview("browse");
        setShopDept("all");
        setShopCatPath([]);
        setActiveProduct(null);
      }
      // Anything else has popped past our own entries — the parent's own
      // listener handles leaving the shop.
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [products]);

  // Same fix as the main app's goBack: the shop's own "Back"/"X" controls
  // used to call setSubview(...) or setActiveProduct(null) directly, which
  // *pushes* a fresh history entry rather than stepping back through the
  // ones the effect above already laid down (browse → cart → checkout,
  // product modal open/close). That clutters the real history stack with
  // duplicates, so the hardware/gesture back action often re-lands on a
  // screen you'd already left instead of the one before it. Using real
  // browser back navigation here lets the popstate handler above restore
  // the true previous shop screen instead.
  const shopGoBack = () => {
    if (window.history.state?.shopNav) window.history.back();
    else setSubview("browse");
  };

  // A shared product link (weafrica.co.za/shop/<id>) lands here — open that
  // product automatically once the catalog has loaded, for anyone,
  // signed in or not. Only tried once per page load.
  useEffect(() => {
    if (sharedLinkHandled || !initialProductId || products === null || !catalogFresh) return;
    const found = products.find((p) => String(p.id) === String(initialProductId));
    if (found) setActiveProduct(found);
    else showToast("That product link isn't available anymore.");
    setSharedLinkHandled(true);
  }, [initialProductId, products, sharedLinkHandled, catalogFresh]);

  // Same idea as the shared-link effect above, but for a plain refresh: the
  // subview itself is restored synchronously from history state (see the
  // useState above), but a product modal can't be resolved until the
  // catalog has actually loaded, so it's restored here once `products`
  // arrives. Skipped whenever a shared-link product is already being
  // handled, so the two don't race each other.
  useEffect(() => {
    if (restoredProductHandled || initialProductId || products === null || !catalogFresh) return;
    const restoredId = window.history.state?.shopNav ? window.history.state.shopProductId : null;
    if (restoredId) {
      const found = products.find((p) => String(p.id) === String(restoredId));
      if (found) setActiveProduct(found);
    }
    setRestoredProductHandled(true);
  }, [initialProductId, products, restoredProductHandled, catalogFresh]);

  // Anyone can share a link straight to a product — no sign-in or admin
  // access required to generate or open one.
  const shareProduct = async (product) => {
    const url = buildProductLink(product);
    if (navigator.share) {
      try { await navigator.share({ title: product.name, text: `${product.name} — ${formatMoney(product.price)}`, url }); }
      catch { /* user cancelled the share sheet */ }
      return;
    }
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(url); showToast("Product link copied."); return; }
      catch { /* fall through to showing the link itself */ }
    }
    showToast(url);
  };

  const loadProducts = async () => {
    const [prod, vars, brks, imgs, rats, pdeps, pcats, bndl] = await Promise.all([
      supabase.from("shop_products")
        .select("id, name, description, price, compare_at_price, facebook_url, stock_qty, image_url, active, department_id, category_id, weight_kg, length_cm, width_cm, height_cm, personalisable, personalise_label, exclude_from_catalogue, quote_only, tags, sku, barcode, preorder, preorder_note")
        .order("created_at", { ascending: false }),
      supabase.from("shop_product_variants").select("id, product_id, name, price, stock_qty, position, active").order("position"),
      supabase.from("shop_price_breaks").select("id, product_id, min_qty, unit_price").order("min_qty"),
      supabase.from("shop_product_images").select("id, product_id, url, position").order("position"),
      supabase.from("shop_product_rating_summary").select("product_id, rating_avg, rating_count"),
      supabase.from("shop_product_departments").select("product_id, department_id"),
      supabase.from("shop_product_categories").select("product_id, category_id"),
      supabase.from("shop_bundle_items").select("bundle_id, product_id, qty"),
    ]);
    if (prod.error) return;
    const group = (res) => { const m = new Map(); (res.data || []).forEach((r) => { if (!m.has(r.product_id)) m.set(r.product_id, []); m.get(r.product_id).push(r); }); return m; };
    const gv = group(vars), gb = group(brks), gi = group(imgs);
    const rs = new Map((rats.data || []).map((r) => [r.product_id, r]));
    const idsOf = (res, key) => { const m = new Map(); (res.data || []).forEach((r) => { if (!m.has(r.product_id)) m.set(r.product_id, []); m.get(r.product_id).push(r[key]); }); return m; };
    const gd = idsOf(pdeps, "department_id"), gc = idsOf(pcats, "category_id");
    const union = (list, main) => [...new Set([...(main ? [main] : []), ...(list || [])])];
    // Bundles: stock is how many complete sets the components allow.
    const byId = new Map((prod.data || []).map((p) => [p.id, p]));
    const bundles = new Map();
    (bndl.data || []).forEach((r) => { if (!bundles.has(r.bundle_id)) bundles.set(r.bundle_id, []); bundles.get(r.bundle_id).push(r); });
    const bundleOf = (id) => (bundles.get(id) || []).filter((r) => byId.has(r.product_id)).map((r) => ({ product_id: r.product_id, qty: r.qty, name: byId.get(r.product_id).name, stock: byId.get(r.product_id).stock_qty }));
    const bundleStock = (items) => items.reduce((m, it) => Math.min(m, Math.floor((it.stock || 0) / it.qty)), Infinity);
    const fresh = (prod.data || []).map((p) => ({ ...p, ...(bundles.has(p.id) ? (() => { const items = bundleOf(p.id); return { bundle: items, stock_qty: items.length ? bundleStock(items) : 0 }; })() : {}), dept_ids: union(gd.get(p.id), p.department_id), cat_ids: union(gc.get(p.id), p.category_id), variants: gv.get(p.id) || [], breaks: gb.get(p.id) || [], images: gi.get(p.id) || [],
      rating_avg: Number(rs.get(p.id)?.rating_avg || 0), rating_count: rs.get(p.id)?.rating_count || 0 }));
    setProducts(fresh); setCatalogFresh(true); writeCatalogCache("products", fresh);
  };
  useEffect(() => { loadProducts(); }, []);

  const loadDepartments = async () => {
    const { data, error } = await supabase.from("shop_departments").select("id, name, position").order("position", { ascending: true });
    if (!error) { setDepartments(data || []); writeCatalogCache("departments", data || []); }
  };
  useEffect(() => { loadDepartments(); }, []);

  // Categories are a second, optional level under a department (e.g.
  // department "Kits" -> categories "Home", "Away", "Training"). A category
  // always belongs to exactly one department.
  const loadCategories = async () => {
    const { data, error } = await supabase.from("shop_categories")
      .select("id, name, position, department_id, parent_category_id")
      .order("position", { ascending: true });
    if (!error) { setCategories(data || []); writeCatalogCache("categories", data || []); }
  };
  useEffect(() => { loadCategories(); }, []);

  const loadSettings = async () => {
    const { data } = await supabase.from("shop_settings").select("key, value").in("key", ["eft_details", "business_details", "shop_policies", "shop_message_templates", "delivery_config"]);
    setEftDetails((data || []).find((r) => r.key === "eft_details")?.value || "");
    setBusiness(parseBusiness((data || []).find((r) => r.key === "business_details")?.value));
    setPolicies(parsePolicies((data || []).find((r) => r.key === "shop_policies")?.value));
    setMsgTemplates(parseTemplates((data || []).find((r) => r.key === "shop_message_templates")?.value));
    setDeliveryCfg(parseDeliveryConfig((data || []).find((r) => r.key === "delivery_config")?.value));
  };
  useEffect(() => { loadSettings(); }, []);

  const loadMyOrders = async () => {
    if (!session) return;
    const { data, error } = await supabase.from("shop_orders").select(SHOP_ORDER_SELECT)
      .eq("user_id", session.user.id).order("created_at", { ascending: false });
    if (!error) setMyOrders(data || []);
  };

  const visibleProducts = isAdmin ? (products || []) : (products || []).filter((p) => p.active);

  const addToCart = (product, qty, variant = null, personalisation = "") => {
    if (product.quote_only) { showToast("This item is priced on request. Ask for a quote on its page."); return; }
    const vid = variant?.id || null;
    logActivity("shop_added_to_cart", { product_id: product.id, product_name: product.name, qty });
    setCart((prev) => {
      const key = `${product.id}:${vid || ""}`;
      const existing = prev.find((it) => lineKey(it) === key);
      const cap = product.preorder ? 99 : ((variant ? variant.stock_qty : product.stock_qty) ?? 99);
      if (existing) return prev.map((it) => lineKey(it) === key ? { ...it, qty: Math.min(it.qty + qty, cap), personalisation: personalisation || it.personalisation || "" } : it);
      return [...prev, { productId: product.id, variantId: vid, variantName: variant?.name || null, name: product.name, price: product.price, image_url: product.image_url, qty: Math.min(qty, cap), personalisation: product.personalisable ? personalisation : "" }];
    });
    showToast(`Added ${product.name}${variant ? ` (${variant.name})` : ""} to cart.`);
  };
  // Puts a past order's items back in the cart, using today's prices and
  // stock. Anything that is gone, hidden or sold out is skipped and counted.
  const buyAgain = (order) => {
    let added = 0, skipped = 0;
    (order.shop_order_items || []).forEach((it) => {
      const p = (products || []).find((x) => x.id === it.product_id);
      if (!p || !p.active || p.quote_only) { skipped += 1; return; }
      const vs = activeVariants(p);
      let variant = null;
      if (vs.length) {
        variant = vs.find((v) => v.id === it.variant_id) || null;
        if (!variant) { skipped += 1; return; }
      }
      const stock = p.preorder ? null : (variant ? variant.stock_qty : p.stock_qty);
      if (stock !== null && stock !== undefined && stock <= 0) { skipped += 1; return; }
      addToCart(p, Math.min(it.qty, stock ?? it.qty), variant, p.personalisable ? (it.personalisation || "") : "");
      added += 1;
    });
    if (added === 0) { showToast("Those items aren't available right now."); return; }
    showToast(skipped ? `Added ${added} item${added === 1 ? "" : "s"} to your cart. ${skipped} ${skipped === 1 ? "is" : "are"} no longer available.` : `Added ${added} item${added === 1 ? "" : "s"} to your cart.`);
    setSubview("cart");
  };
  const updateQty = (key, qty) => {
    setCart((prev) => qty <= 0 ? prev.filter((it) => lineKey(it) !== key) : prev.map((it) => lineKey(it) === key ? { ...it, qty } : it));
  };
  const removeFromCart = (key) => setCart((prev) => prev.filter((it) => lineKey(it) !== key));
  const clearCart = () => setCart([]);

  const pricedCart = priceCartLines(cart, products);
  const cartCount = cart.reduce((sum, it) => sum + it.qty, 0);
  const cartTotal = pricedCart.reduce((sum, it) => sum + it.qty * it.price, 0);

  const goCheckout = () => {
    if (cart.length === 0) { showToast("Your cart is empty."); return; }
    setSubview("checkout");
  };

  const atShopRoot = subview === "browse" && !activeProduct && shopDept === "all" && shopCatPath.length === 0;

  return (
    <WishlistProvider value={wishlist}>
    <div className={`pt-8 ${subview === "browse" && cartCount > 0 ? "pb-24" : "pb-10"}`}>
      <div className="flex items-center justify-between mb-5">
        {atShopRoot && !onBack ? (
          <div />
        ) : atShopRoot ? (
          <button onClick={onBack} className="flex items-center gap-1.5" title="Back to the other apps">
            <div className="w-5 h-5 rounded flex items-center justify-center" style={{ background: c.green }}><LayoutGrid size={11} color={c.accent} /></div>
            <div className="text-xs font-extrabold tracking-tight uppercase" style={{ color: c.textDim }}>Other apps</div>
          </button>
        ) : (
          <button onClick={shopGoBack} className="flex items-center gap-1.5 font-body text-sm" style={{ color: c.textDim }}>
            <ArrowLeft size={15} /> Shop
          </button>
        )}
        <div className="flex items-center gap-2">
          <button onClick={() => setSubview("track")} title="Track an order" aria-label="Track an order"
            className="w-8 h-8 flex items-center justify-center rounded-full" style={subview === "track" ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
            <Truck size={14} />
          </button>
          {session && (
            <button onClick={() => { setSubview("my-orders"); loadMyOrders(); }} title="My orders"
              className="w-8 h-8 flex items-center justify-center rounded-full" style={subview === "my-orders" ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
              <ClipboardList size={14} />
            </button>
          )}
          {session && rewards && (rewards.enabled || rewards.credit > 0 || rewards.points > 0) && (
            <button onClick={() => { setSubview("rewards"); reloadRewards(); }} title="Rewards" aria-label="Rewards" data-testid="rewards-btn"
              className="w-8 h-8 flex items-center justify-center rounded-full" style={subview === "rewards" ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
              <Star size={14} />
            </button>
          )}
          {isTeam && (
            <button onClick={() => setSubview(isAdmin ? "admin-products" : "admin-orders")} title="Manage shop"
              className="w-8 h-8 flex items-center justify-center rounded-full" style={subview.startsWith("admin") ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
              <Settings2 size={14} />
            </button>
          )}
          <button onClick={() => setSubview("saved")} title="Saved items" aria-label="Saved items" className="relative w-8 h-8 flex items-center justify-center rounded-full" style={subview === "saved" ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
            <Heart size={14} />
            {wishlist.ids.length > 0 && <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full flex items-center justify-center font-mono text-[9px] font-bold" style={{ background: "#ff5a6e", color: "#fff" }}>{wishlist.ids.length}</span>}
          </button>
          <button onClick={() => setSubview("cart")} title="Cart" className="relative w-8 h-8 flex items-center justify-center rounded-full" style={subview === "cart" ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim }}>
            <ShoppingCart size={14} />
            {cartCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full flex items-center justify-center font-mono text-[9px] font-bold" style={{ background: SHOP_GOLD, color: "#1a1200" }}>{cartCount}</span>
            )}
          </button>
        </div>
      </div>

      {subview === "browse" && (
        <>
          <div className="mb-4">
            <h1 className="text-[1.75rem] font-extrabold tracking-tight leading-none">WeAfrica Shop</h1>
            <p className="font-body text-sm mt-1.5" style={{ color: c.textDim }}>Clothing, bags, gear, toys and more. Order in minutes, no account needed.</p>
          </div>
          {shopDept === "all" && shopCatPath.length === 0 && (() => {
            const byId = new Map(visibleProducts.map((p) => [p.id, p]));
            const recent = recentIds.map((id) => byId.get(id)).filter((p) => p && p.id !== activeProduct?.id).slice(0, 8);
            return recent.length > 0 ? (
              <div data-testid="recently-viewed">
                <NewArrivals title="Recently viewed" products={recent} onOpen={setActiveProduct} onQuickAdd={(p) => (activeVariants(p).length ? setActiveProduct(p) : addToCart(p, 1))} c={c} />
              </div>
            ) : null;
          })()}
          <DepartmentBrowser trust={trustItems({ deliveryConfig: deliveryCfg, policies, whatsapp: SHOP_WHATSAPP_NUMBER, money: formatMoney })} products={visibleProducts} departments={departments || []} categories={categories || []} loading={products === null} signedIn={!!session}
            selected={shopDept} setSelected={setShopDept} catPath={shopCatPath} setCatPath={setShopCatPath}
            onOpen={setActiveProduct} onQuickAdd={(p) => (activeVariants(p).length ? setActiveProduct(p) : addToCart(p, 1))} c={c} />
        </>
      )}

      {subview === "saved" && (
        <div data-testid="saved-view">
          <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none mb-4">Saved items</h1>
          {(() => {
            const saved = visibleProducts.filter((p) => wishlist.has(p.id));
            return saved.length === 0 && products !== null
              ? <div className="border border-dashed rounded-xl p-8 text-center font-body text-sm" style={{ borderColor: c.borderStrong, color: c.textDim }}>Tap the heart on a product to save it here for later.</div>
              : <ProductGrid products={saved} loading={products === null} onOpen={setActiveProduct} onQuickAdd={(p) => (activeVariants(p).length ? setActiveProduct(p) : addToCart(p, 1))} c={c} />;
          })()}
        </div>
      )}

      {subview === "cart" && (
        <CartView cart={pricedCart} onUpdateQty={updateQty} onRemove={removeFromCart} onCheckout={goCheckout} onContinue={shopGoBack} c={c} />
      )}

      {subview === "rewards" && <RewardsPage rewards={rewards} onShop={() => setSubview("browse")} c={c} />}
      {subview === "checkout" && (
        <CheckoutView cart={pricedCart} total={cartTotal} session={session} profile={profile} rewards={rewards} eftDetails={eftDetails} onStockChanged={loadProducts}
          onDone={(order) => { logActivity("shop_order_placed", { order_number: order?.order_number || null, total: order?.total ?? order?.subtotal ?? null }); setLastOrderNumber(order?.order_number || null); clearCart(); loadProducts(); reloadRewards(); setSubview("confirm"); }} onBack={shopGoBack} showToast={showToast} c={c} />
      )}

      {subview === "confirm" && (
        <div className="pt-10 text-center">
          <CheckCircle2 size={40} style={{ color: c.greenText }} className="mx-auto mb-3" />
          <div className="font-extrabold tracking-tight text-2xl mb-1.5">Order placed</div>
          {lastOrderNumber && (
            <div className="inline-block rounded-xl px-4 py-2 mb-3 border" style={{ background: c.surface, borderColor: c.border }}>
              <div className="font-body text-xs" style={{ color: c.textFaint }}>Your order number</div>
              <div className="font-mono text-xl font-bold tracking-wide" style={{ color: SHOP_GOLD }}>{lastOrderNumber}</div>
            </div>
          )}
          <p className="font-body text-sm mb-6 max-w-xs mx-auto" style={{ color: c.textDim }}>
            Keep this number. Use it with your phone number or email to track the order{session ? ", or open My orders" : ""}.
          </p>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <button onClick={() => setSubview("track")} className="font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200" }}>Track order</button>
            <button onClick={() => setSubview("browse")} className="font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: c.surface, color: c.text, border: `1px solid ${c.border}` }}>Keep browsing</button>
            {session && (
              <button onClick={() => { setSubview("my-orders"); loadMyOrders(); }} className="font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: c.surface, color: c.text, border: `1px solid ${c.border}` }}>My orders</button>
            )}
          </div>
        </div>
      )}

      {subview === "track" && <TrackOrder initialNumber={lastOrderNumber || ""} business={business} eftDetails={eftDetails} onOpenQuote={() => setSubview("quote")} c={c} />}
      {subview === "quote" && <QuoteLookup initialRef={quoteRef} eftDetails={eftDetails} onAccepted={(n) => setLastOrderNumber(n)} onTrack={() => setSubview("track")} c={c} />}

      {subview === "my-orders" && <MyOrders orders={myOrders} business={business} eftDetails={eftDetails} onChanged={loadMyOrders} onBuyAgain={buyAgain} c={c} />}

      {(subview === "admin-products" || keepProducts) && isAdmin && (
        <div style={subview === "admin-products" ? undefined : { display: "none" }}><Suspense fallback={<Spinner c={c} />}><AdminProducts onBackground={setKeepProducts} onOpenProducts={() => setSubview("admin-products")} products={products} departments={departments || []} categories={categories || []} onReload={loadProducts} onReloadDepartments={loadDepartments} onReloadCategories={loadCategories} showToast={showToast} onOpenOrders={() => setSubview("admin-orders")} onOpenSales={() => setSubview("admin-sales")} requestConfirm={requestConfirm} c={c} /></Suspense></div>
      )}
      {subview === "admin-sales" && isTeam && (
        <Suspense fallback={<Spinner c={c} />}><AdminSales products={products || []} departments={departments || []} isAdmin={isAdmin} onOpenOrders={() => setSubview("admin-orders")} onOpenProducts={() => setSubview("admin-products")} showToast={showToast} c={c} /></Suspense>
      )}

      {subview === "admin-orders" && isTeam && (
        <Suspense fallback={<Spinner c={c} />}><AdminOrders session={session} products={products || []} showToast={showToast} onReloadProducts={loadProducts} onOpenProducts={() => setSubview("admin-products")} onOpenSales={() => setSubview("admin-sales")} eftDetails={eftDetails} onEftSaved={loadSettings} business={business} policies={policies} templates={msgTemplates} isAdmin={isAdmin} c={c} /></Suspense>
      )}

      {activeProduct && (
        <ProductModal key={activeProduct.id} product={activeProduct} alsoBought={alsoBoughtIds.map((id) => (products || []).find((x) => x.id === id)).filter((x) => x && x.active && (x.preorder || x.stock_qty !== 0) && !x.quote_only)}
          related={relatedProducts(activeProduct, products).filter((r) => !alsoBoughtIds.includes(r.id))} onOpenRelated={setActiveProduct} onClose={shopGoBack} onAdd={(qty, variant, text) => { addToCart(activeProduct, qty, variant, text); shopGoBack(); }} onShare={() => shareProduct(activeProduct)}
          session={session} profile={profile} isAdmin={isAdmin} onRequireAuth={onRequireAuth} showToast={showToast} onRatingsChanged={loadProducts} c={c} />
      )}

      {subview === "browse" && cartCount > 0 && (
        <button onClick={() => setSubview("cart")}
          className="fixed bottom-20 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-full sm:max-w-sm flex items-center justify-between gap-3 px-4 py-3 rounded-full shadow-lg z-40"
          style={{ background: SHOP_GOLD, color: "#1a1200" }}>
          <span className="flex items-center gap-2 font-body text-sm font-semibold">
            <ShoppingCart size={16} /> {cartCount} item{cartCount === 1 ? "" : "s"}
          </span>
          <span className="font-mono text-sm font-bold">View cart · {formatMoney(cartTotal)}</span>
        </button>
      )}

      {["browse", "saved", "cart", "track", "my-orders"].includes(subview) && (
        <ShopFooter business={business} policies={policies} whatsapp={SHOP_WHATSAPP_NUMBER} c={c} />
      )}

      {["browse", "saved", "cart", "track", "my-orders"].includes(subview) && !activeProduct && (
        <ShopAssistant products={products || []} policies={policies} business={business} whatsapp={SHOP_WHATSAPP_NUMBER} formatMoney={formatMoney}
          onTrack={() => setSubview("track")} onOpenProduct={(p) => setActiveProduct(p)} c={c} />
      )}

      <ConfirmStepModal flow={confirmFlow} onCancel={cancelConfirm} onAdvance={advanceConfirm} c={c} />

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full font-body text-sm font-medium shadow-lg z-50 max-w-[90vw] text-center" style={{ background: c.toastBg, color: c.toastText }}>
          {toast}
        </div>
      )}
    </div>
    </WishlistProvider>
  );
}

// ════════════════════════════════════════════════════════════════════
// BROWSE
// ════════════════════════════════════════════════════════════════════

// Categories nest arbitrarily deep under a department — a category's
// parent_category_id points at another category, or is null at the top
// level. No depth is special-cased; these helpers just walk the flat
// array however far the tree actually goes.
export function categoryChildren(categories, parentId) {
  return categories.filter((cat) => (cat.parent_category_id || null) === parentId).sort((a, b) => a.position - b.position);
}
export function categoryDescendantIds(categories, catId) {
  const result = [];
  const stack = categoryChildren(categories, catId);
  while (stack.length) {
    const cat = stack.pop();
    result.push(cat.id);
    stack.push(...categoryChildren(categories, cat.id));
  }
  return result;
}
export function categoryPathName(categories, catId) {
  const byId = new Map(categories.map((cat) => [cat.id, cat]));
  const parts = [];
  let cur = byId.get(catId);
  while (cur) { parts.unshift(cur.name); cur = cur.parent_category_id ? byId.get(cur.parent_category_id) : null; }
  return parts.join(" › ");
}
// Depth-first flatten of a department's category tree, each entry tagged
// with its depth — used to render an indented <select> in the product form.
export function flattenCategoryTree(categories, parentId = null, depth = 0) {
  return categoryChildren(categories, parentId).flatMap((cat) => [{ ...cat, depth }, ...flattenCategoryTree(categories, cat.id, depth + 1)]);
}

// A department-store-style browse experience:
//  - a "store directory" of tappable department tiles when nothing's
//    filtered yet, each showing a representative photo and item count
//  - a sticky row of chips (with counts) so switching aisles doesn't
//    require scrolling back to the top
//  - search that narrows within whichever department is selected
//  - "All" groups products into a section per department, like walking
//    the floor; a specific department (or a search) shows just its grid
function DepartmentBrowser({ trust = [], products, departments, categories, loading, signedIn = false, selected, setSelected, catPath, setCatPath, onOpen, onQuickAdd, c }) {
  const [catFilter, setCatFilter] = useState("all"); // "all" | "direct" — within the current tree level
  const [query, setQuery] = useState("");
  // Typing stays instant: the (heavier) re-filtering of the catalogue runs a beat
  // behind the keystrokes instead of blocking them. (Hooks stay above any early return.)
  const deferredQuery = useDeferredValue(query);
  const [sort, setSort] = useState("default");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [onSale, setOnSale] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");

  // catFilter is a sub-filter within whichever level selected/catPath already
  // point at (not itself a drill-down layer worth a back-navigation step),
  // so it just resets whenever the actual level changes — including when
  // that change comes from a swipe-back restoring a shallower level.
  useEffect(() => { setCatFilter("all"); }, [selected, catPath]);

  // Picking a department always resets whatever category drill-down was
  // active in the previously-selected department — categories don't carry
  // across departments.
  const selectDept = (id) => { setSelected(id); setCatPath([]); };
  const goToCatDepth = (depth) => { setCatPath((p) => p.slice(0, depth)); };
  const drillInto = (catId) => { setCatPath((p) => [...p, catId]); };

  if (loading) return <Spinner c={c} />;
  if (products.length === 0) {
    return (
      <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>
        No products yet — check back soon.
      </div>
    );
  }

  const q = deferredQuery.trim().toLowerCase();
  const deptNameOf = (p) => `${departments.find((d) => d.id === p.department_id)?.name || ""} ${(p.tags || []).join(" ")} ${p.sku || ""} ${p.barcode || ""}`;
  const searched = q ? searchProducts(products, q, deptNameOf) : products;
  let searchable = searched;
  if (inStockOnly) searchable = searchable.filter((p) => p.preorder || p.stock_qty !== 0);
  if (onSale) searchable = searchable.filter((p) => dealPercent(p) > 0);
  const lo = minPrice === "" ? null : Number(minPrice);
  const hi = maxPrice === "" ? null : Number(maxPrice);
  if (lo != null && !Number.isNaN(lo)) searchable = searchable.filter((p) => p.quote_only || Number(p.price) >= lo);
  if (hi != null && !Number.isNaN(hi)) searchable = searchable.filter((p) => p.quote_only || Number(p.price) <= hi);
  if (sort === "newest") searchable = [...searchable].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  else if (sort === "price_asc") searchable = [...searchable].sort((a, b) => a.price - b.price);
  else if (sort === "price_desc") searchable = [...searchable].sort((a, b) => b.price - a.price);
  else if (sort === "name") searchable = [...searchable].sort((a, b) => a.name.localeCompare(b.name));

  const deptIds = new Set(departments.map((d) => d.id));
  // "Dept 01", "Dept 02"... — numbered from the full (unsearched) product
  // list, so a department keeps its number and colour while filtering.
  const deptNum = new Map(
    departments.filter((d) => products.some((p) => productDepts(p).includes(d.id))).map((d, i) => [d.id, String(i + 1).padStart(2, "0")])
  );
  const grouped = departments
    .map((d) => ({ dept: d, items: searchable.filter((p) => productDepts(p).includes(d.id)) }))
    .filter((g) => g.items.length > 0);
  const uncategorized = searchable.filter((p) => !productDepts(p).some((id) => deptIds.has(id)));
  // Chips (and directory tiles) only ever show departments that actually
  // have something in them right now — no dead-end aisles.
  const chips = [
    { id: "all", name: departments.length > 0 ? "All departments" : "All", count: searchable.length },
    ...grouped.map(({ dept, items }) => ({ id: dept.id, name: dept.name, count: items.length })),
    ...(uncategorized.length > 0 ? [{ id: "uncategorized", name: "Other", count: uncategorized.length }] : []),
  ];

  // When a real department is selected, walk however deep the category tree
  // at the current breadcrumb position goes. currentCatId is the category
  // we're "inside" (null = department root, not inside any category yet).
  const deptItems = searchable.filter((p) => productDepts(p).includes(selected));
  const deptCategories = categories.filter((cat) => cat.department_id === selected);
  const currentCatId = catPath.length ? catPath[catPath.length - 1] : null;
  const itemsForCat = (catId) => {
    const ids = new Set([catId, ...categoryDescendantIds(deptCategories, catId)]);
    return deptItems.filter((p) => productCats(p).some((id) => ids.has(id)));
  };
  const deptCatIds = new Set(deptCategories.map((cat) => cat.id));
  const directItems = deptItems.filter((p) => {
    const here = productCats(p).filter((id) => deptCatIds.has(id));
    return currentCatId === null ? here.length === 0 : here.includes(currentCatId);
  });
  const childCats = categoryChildren(deptCategories, currentCatId);
  // "All" is just the default state (nothing to tap for it), so the only
  // real filter chip left once subcategories get their own tiles below is
  // "Other" — items filed directly in this category rather than in one of
  // its subcategories.
  const showDirectFilter = childCats.length > 0 && directItems.length > 0;

  const currentItems = selected === "all" ? searchable
    : selected === "uncategorized" ? uncategorized
    : catFilter === "direct" ? directItems
    : currentCatId === null ? deptItems
    : itemsForCat(currentCatId);

  return (
    <div>
      {/* Search leads: it is the fastest way to a product. */}
      <div className="relative mb-4">
        <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2" style={{ color: c.textFaint }} />
        <input id="shop-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search products" aria-label="Search products"
          className="w-full border rounded-xl pl-10 pr-10 py-3 font-body text-sm outline-none focus:ring-2" style={{ background: c.surface, borderColor: c.border, color: c.text, "--tw-ring-color": SHOP_GOLD }} />
        {query && (
          <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-full" style={{ color: c.textFaint }}>
            <X size={14} />
          </button>
        )}
      </div>

      {/* A slim banner under the search bar. */}
      {selected === "all" && (() => {
        const counts = new Map();
        products.forEach((p) => (p.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map((e) => e[0]);
        return top.length > 0 ? (
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mt-1 mb-4" data-testid="popular-tags">
            {top.map((t) => {
              const on = query.trim().toLowerCase() === t;
              return (
                <button key={t} onClick={() => setQuery(on ? "" : t)} aria-pressed={on} className="shrink-0 font-body text-xs font-semibold px-3 py-1.5 rounded-full"
                  style={on ? { background: SHOP_GOLD, color: "#1a1200" } : { background: c.surface, color: c.textDim, border: `1px solid ${c.border}` }}>#{t}</button>
              );
            })}
          </div>
        ) : null;
      })()}
      {selected === "all" && !q && grouped.length > 0 && (<DepartmentGrid groups={grouped} uncategorizedCount={uncategorized.length} onSelect={selectDept} deptNum={deptNum} c={c} />)}
      {selected === "all" && !query.trim() && (
        <div className="mb-5">
          <ShopHeroBanner compact c={c} cta={signedIn ? "Go through the department you want" : "Start shopping"}
            tagline={signedIn ? "Welcome back. Pick a department below to start." : undefined}
            onOpen={() => (signedIn && document.getElementById("shop-departments")
              ? document.getElementById("shop-departments")
              : document.getElementById("shop-search"))?.scrollIntoView({ behavior: "smooth", block: "center" })} />
        </div>
      )}
      {selected === "all" && !q && <TrustStrip items={trust} c={c} />}
      {selected === "all" && !q && grouped.length > 0 && (
        null
      )}
      {selected === "all" && !q && (() => {
        const deals = products.filter((p) => p.active && (p.preorder || p.stock_qty !== 0) && dealPercent(p) > 0)
          .sort((a, b) => dealPercent(b) - dealPercent(a)).slice(0, 10);
        return deals.length > 0 ? <NewArrivals products={deals} onOpen={onOpen} onQuickAdd={onQuickAdd} title="Today's deals" c={c} /> : null;
      })()}
      {selected === "all" && !q && sort === "default" && !inStockOnly && !onSale && searchable.length >= 6 && (
        <NewArrivals products={searchable.slice(0, 8)} onOpen={onOpen} onQuickAdd={onQuickAdd} c={c} />
      )}

      {selected !== "all" && selected !== "uncategorized" && departments.some((d) => d.id === selected) && (() => {
        const dept = departments.find((d) => d.id === selected);
        const num = deptNum.get(dept.id);
        const tint = rowTheme(Math.floor(Math.max(0, grouped.findIndex((g) => g.dept.id === dept.id)) / gridColsNow())).gradient;
        const all = products.filter((p) => productDepts(p).includes(dept.id));
        const photos = [...new Set(all.map((it) => toProxiedUrl(it.image_url)).filter(Boolean))].slice(0, 4);
        const from = deptFromPrice(all);
        return (
          <div className="relative rounded-2xl overflow-hidden mb-4 min-h-[170px] flex flex-col justify-end p-4" style={{ background: tint }}>
            {photos.length > 0 && <DeptTileCollage photos={photos} />}
            <div className="absolute inset-0" style={{ background: photos.length > 0 ? "linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.4) 55%, rgba(0,0,0,0.1) 100%)" : "linear-gradient(to top, rgba(0,0,0,0.3), rgba(0,0,0,0.05))" }} />
            <button onClick={() => selectDept("all")} className="absolute top-3 left-3 font-mono text-[10px] font-semibold uppercase tracking-wide px-2.5 py-1 rounded-full" style={{ background: "rgba(0,0,0,0.5)", color: "#fff" }}>
              ‹ All departments
            </button>
            <div className="relative">
              <div className="text-white font-extrabold tracking-tight text-4xl leading-[1]" style={{ textShadow: "0 2px 8px rgba(0,0,0,0.6)" }}>{dept.name}</div>
              <div className="text-white/90 font-body text-sm mt-1.5">
                {deptItems.length} item{deptItems.length === 1 ? "" : "s"}{deptCategories.length > 0 ? `, ${deptCategories.length} categor${deptCategories.length === 1 ? "y" : "ies"}` : ""}{from != null ? `, from ${formatMoney(from)}` : ""}
              </div>
            </div>
          </div>
        );
      })()}

      {(() => {
        const activeFilters = (inStockOnly ? 1 : 0) + (minPrice !== "" || maxPrice !== "" ? 1 : 0) + (onSale ? 1 : 0) + (sort !== "default" ? 1 : 0);
        const chip = (on) => (on ? { background: c.text, color: c.bg } : { background: c.bg, color: c.textDim, border: `1px solid ${c.border}` });
        return (
          <div className="mb-5 rounded-xl border" style={{ background: c.surface, borderColor: c.border }} data-testid="shop-toolbar">
            <div className="flex items-center gap-2 px-3 py-2.5">
              <span className="font-body text-sm font-semibold mr-auto" style={{ color: c.text }} data-testid="toolbar-count">
                {searchable.length} {searchable.length === 1 ? "product" : "products"}
              </span>
              {activeFilters > 0 && (
                <button onClick={() => { setInStockOnly(false); setMinPrice(""); setMaxPrice(""); setOnSale(false); setSort("default"); }} className="font-body text-xs font-semibold px-2 py-2" style={{ color: c.textDim }} data-testid="filter-clear">Clear</button>
              )}
              <button onClick={() => setFilterOpen((v) => !v)} aria-expanded={filterOpen} data-testid="filter-toggle"
                className="font-body text-xs font-semibold px-3.5 py-2 rounded-full flex items-center gap-1.5" style={chip(filterOpen || activeFilters > 0)}>
                <SlidersHorizontal size={13} /> Filter{activeFilters > 0 ? ` (${activeFilters})` : ""}
              </button>
            </div>
            {filterOpen && (
              <div className="px-3 pb-3 pt-1 border-t flex flex-wrap items-center gap-2" style={{ borderColor: c.border }} data-testid="filter-panel">
                <button onClick={() => setInStockOnly((v) => !v)} aria-pressed={inStockOnly} data-testid="filter-instock" className="font-body text-xs font-semibold px-3.5 py-2 rounded-full" style={chip(inStockOnly)}>In stock only</button>
                <button onClick={() => setOnSale((v) => !v)} aria-pressed={onSale} data-testid="filter-onsale" className="font-body text-xs font-semibold px-3.5 py-2 rounded-full" style={chip(onSale)}>On sale</button>
                {[["min", "From R", minPrice, setMinPrice], ["max", "To R", maxPrice, setMaxPrice]].map(([k, ph, val, set]) => (
                  <input key={k} type="number" inputMode="numeric" min="0" value={val} onChange={(e) => set(e.target.value)} placeholder={ph} aria-label={k === "min" ? "Minimum price" : "Maximum price"} data-testid={`price-${k}`}
                    className="w-[84px] font-body text-xs font-semibold px-3 py-2 rounded-full outline-none" style={{ background: c.bg, color: c.text, border: `1px solid ${c.border}` }} />
                ))}
                <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Order results" data-testid="filter-order" className="font-body text-xs font-semibold pl-3 pr-2 py-2 rounded-full outline-none" style={{ background: c.bg, color: c.textDim, border: `1px solid ${c.border}` }}>
                  <option value="default">{q ? "Order: Best match" : "Order: Newest"}</option>
                  {(q || sort === "newest") && <option value="newest">Newest first</option>}
                  <option value="price_asc">Price: low to high</option>
                  <option value="price_desc">Price: high to low</option>
                  <option value="name">Name: A to Z</option>
                </select>
              </div>
            )}
          </div>
        );
      })()}

      {departments.length > 0 && (selected !== "all" || q) && (
        <div className="sticky top-0 z-10 -mx-4 px-4 pb-2 pt-1" style={{ background: c.bg }}>
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {chips.map((d) => (
              <button key={d.id} onClick={() => selectDept(d.id)} aria-pressed={selected === d.id} className="shrink-0 font-body text-xs font-semibold px-3.5 py-2 rounded-full flex items-center gap-1.5"
                style={selected === d.id ? { background: c.text, color: c.bg } : { background: c.surface, color: c.textDim, border: `1px solid ${c.border}` }}>
                {d.name} <span style={{ opacity: 0.6 }}>{d.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {catPath.length > 0 && (
        <div className="flex items-center gap-1 mb-2 flex-wrap font-mono text-[10px] uppercase tracking-wide" style={{ color: c.textFaint }}>
          <button onClick={() => goToCatDepth(0)} className="underline underline-offset-2">{departments.find((d) => d.id === selected)?.name}</button>
          {catPath.map((id, i) => {
            const cat = categories.find((cc) => cc.id === id);
            const isLast = i === catPath.length - 1;
            return (
              <span key={id} className="flex items-center gap-1">
                <span style={{ opacity: 0.5 }}>›</span>
                {isLast ? <span style={{ color: c.textDim }}>{cat?.name}</span>
                  : <button onClick={() => goToCatDepth(i + 1)} className="underline underline-offset-2">{cat?.name}</button>}
              </span>
            );
          })}
        </div>
      )}

      {childCats.length > 0 && selected !== "all" && selected !== "uncategorized" && (
        <div className="font-body text-sm font-semibold mb-2" style={{ color: c.textDim }}>
          Categories in {currentCatId ? categories.find((cc) => cc.id === currentCatId)?.name : departments.find((d) => d.id === selected)?.name}
        </div>
      )}
      {childCats.length > 0 && (
        <CategoryShowcase categories={childCats} allCategories={deptCategories} itemsForCat={itemsForCat} onSelect={drillInto} c={c} />
      )}

      {showDirectFilter && (
        <div className="flex gap-1.5 mb-4">
          <button onClick={() => setCatFilter("all")}
            className="shrink-0 font-mono text-[10px] font-semibold px-2.5 py-1 rounded-full uppercase"
            style={catFilter === "all" ? { background: SHOP_GOLD, color: "#1a1200" } : { background: "transparent", color: c.textFaint, border: `1px solid ${c.border}` }}>
            All <span style={{ opacity: 0.7 }}>{itemsForCat(currentCatId).length}</span>
          </button>
          <button onClick={() => setCatFilter("direct")}
            className="shrink-0 font-mono text-[10px] font-semibold px-2.5 py-1 rounded-full uppercase"
            style={catFilter === "direct" ? { background: SHOP_GOLD, color: "#1a1200" } : { background: "transparent", color: c.textFaint, border: `1px solid ${c.border}` }}>
            Other <span style={{ opacity: 0.7 }}>{directItems.length}</span>
          </button>
        </div>
      )}

      {currentItems.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body mt-2" style={{ borderColor: c.borderStrong, color: c.textDim }}>
          {q ? <>Nothing matching "{query}".{(() => { const w = suggestWord(products, q); return w ? <> Did you mean <button onClick={() => setQuery(w)} className="underline font-semibold" style={{ color: c.text }}>{w}</button>?</> : null; })()}</> : "Nothing here yet."}
        </div>
      ) : selected === "all" ? (
        <div className="space-y-6 mt-1">
          {grouped.map(({ dept, items }) => (
            <div key={dept.id}>
              {departments.length > 0 && (
                <div className="flex items-baseline gap-2 mb-3">
                  <h2 className="font-extrabold tracking-tight text-xl leading-none" style={{ color: c.text }}>{dept.name}</h2>
                  <span className="font-body text-xs" style={{ color: c.textFaint }}>{items.length} item{items.length === 1 ? "" : "s"}</span>
                  <button onClick={() => selectDept(dept.id)} className="ml-auto shrink-0 font-body text-sm font-semibold flex items-center gap-0.5" style={{ color: SHOP_GOLD }}>See all <ChevronRight size={15} /></button>
                </div>
              )}
              <>
                <ProductGrid products={q ? items : items.slice(0, 6)} loading={false} onOpen={onOpen} onQuickAdd={onQuickAdd} c={c} />
                {!q && items.length > 6 && (
                  <button onClick={() => selectDept(dept.id)} className="w-full mt-3 font-body text-sm font-semibold py-2.5 rounded-full border" style={{ background: c.surface, color: c.text, borderColor: c.border }}>
                    {`See all ${items.length} in ${dept.name}`}
                  </button>
                )}
              </>
            </div>
          ))}
          {uncategorized.length > 0 && (
            <div>
              {departments.length > 0 && (
                <div className="font-extrabold tracking-tight text-xl leading-none mb-3 flex items-baseline gap-2" style={{ color: c.text }}>
                  Other items <span className="font-body text-xs font-normal" style={{ color: c.textFaint }}>{uncategorized.length} item{uncategorized.length === 1 ? "" : "s"}</span>
                </div>
              )}
              <ProductGrid products={uncategorized} loading={false} onOpen={onOpen} onQuickAdd={onQuickAdd} c={c} />
            </div>
          )}
        </div>
      ) : (
        <div className="mt-2"><ProductGrid products={currentItems} loading={false} onOpen={onOpen} onQuickAdd={onQuickAdd} c={c} /></div>
      )}
    </div>
  );
}

// "Shop by department": one horizontal row of photo cards instead of a wall
// of full-width tiles, so the catalogue starts within the first screen. Each
// card uses a photo from that department, or its tint when it has none.
function DepartmentStrip({ groups, onSelect, deptNum, c }) {
  // Drifts slowly to the right, pauses at the end, then drifts back, so it is
  // obvious the row can be scrolled. Stops the moment someone touches, drags,
  // scrolls or tabs into it and picks up again a few seconds after they let go.
  const stripRef = useRef(null);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const SPEED = 16; // px per second
    let raf = 0, last = 0, x = el.scrollLeft, dir = 1, resumeAt = performance.now() + 1500, holdUntil = 0;
    const pause = (ms) => { resumeAt = performance.now() + ms; el.style.scrollSnapType = ""; };
    const onUser = () => pause(6000);
    const tick = (t) => {
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
      last = t;
      const max = el.scrollWidth - el.clientWidth;
      if (max > 4 && t >= resumeAt && t >= holdUntil) {
        el.style.scrollSnapType = "none";
        if (Math.abs(el.scrollLeft - x) > 2) x = el.scrollLeft;
        x += dir * SPEED * dt;
        if (x >= max) { x = max; dir = -1; holdUntil = t + 1800; }
        else if (x <= 0) { x = 0; dir = 1; holdUntil = t + 1800; }
        el.scrollLeft = x;
      }
      raf = requestAnimationFrame(tick);
    };
    const evs = ["pointerdown", "touchstart", "wheel", "keydown", "focusin"];
    evs.forEach((e) => el.addEventListener(e, onUser, { passive: true }));
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); evs.forEach((e) => el.removeEventListener(e, onUser)); el.style.scrollSnapType = ""; };
  }, [groups.length]);
  return (
    <section id="shop-departments" className="mb-6" aria-label="Shop by department">
      <h2 className="font-extrabold tracking-tight text-xl leading-none mb-3">Shop by department</h2>
      <div ref={stripRef} className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1 snap-x" style={{ scrollPaddingLeft: 16 }}>
        {groups.map(({ dept, items }) => {
          const photo = items.find((it) => it.image_url)?.image_url;
          const tint = rowTheme(0).solid;
          return (
            <button key={dept.id} onClick={() => onSelect(dept.id)} className="shrink-0 w-[104px] text-left snap-start" aria-label={`${dept.name}, ${items.length} items`}>
              <span className="block w-[104px] h-[104px] rounded-2xl overflow-hidden relative" style={{ background: tint }}>
                {photo && <ShopThumb src={photo} width={240} className="w-full h-full object-cover" />}
              </span>
              <span className="block font-body text-[13px] font-semibold leading-tight mt-2 line-clamp-2" style={{ color: c.text }}>{dept.name}</span>
              <span className="block font-body text-xs mt-0.5" style={{ color: c.textFaint }}>{items.length} item{items.length === 1 ? "" : "s"}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

// One colour per row of departments, reshuffled on every page load: the hues
// are put in a random order once when the page opens, and row 0, 1, 2... take
// them in turn, so neighbouring rows never match.
const ROW_HUES = (() => {
  const hues = [350, 22, 42, 95, 150, 175, 200, 225, 262, 300, 328];
  for (let i = hues.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [hues[i], hues[j]] = [hues[j], hues[i]]; }
  return hues;
})();
function rowTheme(row) {
  const h = ROW_HUES[row % ROW_HUES.length];
  return {
    solid: `hsl(${h}, 70%, 28%)`,
    gradient: `linear-gradient(135deg, hsl(${h}, 72%, 42%), hsl(${h}, 75%, 20%))`,
    overlay: `linear-gradient(to top, hsla(${h}, 75%, 18%, 0.55) 0%, hsla(${h}, 70%, 30%, 0.3) 55%, hsla(${h}, 70%, 45%, 0.35) 100%)`,
    ring: `hsl(${h}, 85%, 62%)`,
  };
}
// How many tiles sit in a row (matches the grid-cols classes below).
const gridColsNow = () => (typeof window === "undefined" ? 3 : window.innerWidth >= 1024 ? 6 : window.innerWidth >= 640 ? 4 : 3);
function useGridCols() {
  const [cols, setCols] = useState(gridColsNow);
  useEffect(() => {
    const on = () => setCols(gridColsNow());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return cols;
}

function DepartmentGrid({ groups, uncategorizedCount = 0, onSelect, deptNum, c }) {
  const cols = useGridCols();
  return (
    <section id="shop-departments" className="mb-6" aria-label="Shop by department" data-testid="dept-grid">
      <div className="flex items-baseline justify-between mb-3">
        <h2 className="font-extrabold tracking-tight text-xl leading-none">Shop by department</h2>
        <span className="font-body text-xs" style={{ color: c.textFaint }}>{groups.length} departments</span>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
        {groups.map(({ dept, items }, idx) => {
          const th = rowTheme(Math.floor(idx / cols));
          const photo = items.find((it) => it.image_url)?.image_url;
          return (
            <button key={dept.id} onClick={() => onSelect(dept.id)} aria-label={`${dept.name}, ${items.length} items`}
              className="text-left rounded-2xl overflow-hidden relative aspect-square active:scale-[0.97] transition-transform" style={{ background: th.gradient }}>
              {photo && <ShopThumb src={photo} width={320} alt="" className="absolute inset-0 w-full h-full object-cover" />}
              <span className="absolute inset-0" style={{ background: th.overlay }} />
              <span className="absolute inset-0 rounded-2xl pointer-events-none" style={{ boxShadow: `inset 0 0 0 2px ${th.ring}` }} />
              <span className="absolute left-0 right-0 bottom-0 px-2 py-1.5" style={{ background: th.solid }}>
                <span className="block text-white font-extrabold text-[12px] leading-tight line-clamp-2">{dept.name}</span>
                <span className="block font-mono text-[10px] mt-0.5" style={{ color: "rgba(255,255,255,0.85)" }}>{items.length} item{items.length === 1 ? "" : "s"}</span>
              </span>
            </button>
          );
        })}
        {uncategorizedCount > 0 && (
          <button onClick={() => onSelect("uncategorized")} className="text-left rounded-2xl relative aspect-square border border-dashed flex flex-col justify-end p-2 active:scale-[0.97] transition-transform" style={{ background: c.surface, borderColor: c.borderStrong }}>
            <LayoutGrid size={16} className="mb-auto" style={{ color: c.textFaint }} />
            <span className="block font-extrabold text-[12px] leading-tight" style={{ color: c.text }}>Other items</span>
            <span className="block font-mono text-[10px] mt-0.5" style={{ color: c.textFaint }}>{uncategorizedCount} item{uncategorizedCount === 1 ? "" : "s"}</span>
          </button>
        )}
      </div>
    </section>
  );
}
// "Hoodie, School ,winter" -> ["hoodie", "school", "winter"] (lowercase, no repeats, at most 10).
export const parseTags = (text) => [...new Set(String(text || "").split(",").map((t) => t.trim().toLowerCase().slice(0, 24)).filter(Boolean))].slice(0, 10);

// Percentage off when a product has a higher "was" price, otherwise 0.
const dealPercent = (p) => {
  const was = Number(p.compare_at_price), now = Number(p.price);
  return !p.quote_only && was > now && now > 0 ? Math.round(((was - now) / was) * 100) : 0;
};

// Newest products across every department, as a swipeable row.
function NewArrivals({ products, onOpen, onQuickAdd, title = "New arrivals", c }) {
  return (
    <section className="mb-7" aria-label={title}>
      <h2 className="font-extrabold tracking-tight text-xl leading-none mb-3">{title}</h2>
      <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1 snap-x" style={{ scrollPaddingLeft: 16 }}>
        {products.map((p) => {
          const canQuickAdd = onQuickAdd && p.active && (p.preorder || p.stock_qty !== 0) && !p.quote_only;
          return (
            <div key={p.id} role="button" tabIndex={0} onClick={() => onOpen(p)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOpen(p)}
              className="shrink-0 w-[150px] snap-start rounded-xl overflow-hidden border cursor-pointer" style={{ background: c.surface, borderColor: c.border }}>
              <div className="aspect-square relative" style={{ background: c.surfaceHover }}>
                {p.image_url && <ShopThumb src={p.image_url} width={320} alt={p.name} className="w-full h-full object-cover" />}
                {dealPercent(p) > 0 && (
                  <span className="absolute top-2 left-2 font-body text-[11px] font-extrabold px-2 py-0.5 rounded-md" style={{ background: "#C4293A", color: "#fff" }} data-testid="deal-badge">-{dealPercent(p)}%</span>
                )}
                {canQuickAdd && (
                  <button onClick={(e) => { e.stopPropagation(); onQuickAdd(p); }} aria-label={`Add ${p.name} to cart`}
                    className="absolute bottom-2 right-2 w-9 h-9 rounded-full flex items-center justify-center shadow-md" style={{ background: SHOP_GOLD, color: "#1a1200" }}>
                    <Plus size={18} />
                  </button>
                )}
              </div>
              <div className="p-3">
                <div className="font-body text-sm leading-snug line-clamp-2 min-h-[2.5rem]" style={{ color: c.text }}>{p.name}</div>
                <div className="font-body text-base font-extrabold mt-1" style={{ color: c.text }}>
                  {p.quote_only ? "Price on request" : formatMoney(p.price)}
                  {dealPercent(p) > 0 && <span className="ml-1.5 text-xs font-normal line-through" style={{ color: c.textFaint }}>{formatMoney(p.compare_at_price)}</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// A small, curated set of accent gradients cycled across department tiles —
// gives each "aisle" its own identity at a glance (handy once there are
// enough departments that they'd otherwise blur together), and doubles as
// a full-tile background for any department whose products don't have a
// photo yet, so the store directory never shows an empty gray box.
const DEPT_TINTS = [
  "linear-gradient(135deg,#D4A017,#7A5A00)",
  "linear-gradient(135deg,#2D6A4F,#0E2A1C)",
  "linear-gradient(135deg,#7B3FA0,#341047)",
  "linear-gradient(135deg,#1B6C8F,#0A2A38)",
  "linear-gradient(135deg,#C4293A,#4A0F17)",
  "linear-gradient(135deg,#B8860B,#3A2600)",
  "linear-gradient(135deg,#3F6B4A,#12261A)",
  "linear-gradient(135deg,#5B4B8A,#211A3A)",
];

// Rotating call-to-action verbs, one per department (by its number), so the
// directory reads like signage: "Visit Sports", "Check out Tactical Shop"...
const DEPT_VERBS = ["Visit", "Check out", "Explore", "Step into", "Discover", "Shop"];
const deptVerb = (num) => DEPT_VERBS[((parseInt(num, 10) || 1) - 1) % DEPT_VERBS.length];
const deptFromPrice = (items) => {
  const prices = items.map((it) => Number(it.price)).filter((n) => Number.isFinite(n) && n > 0);
  return prices.length ? Math.min(...prices) : null;
};

// The store directory — the first thing a shopper sees when they open the
// shop. Big tappable department tiles (photo where one exists, an accent
// gradient where it doesn't) so picking an aisle is a glance-and-tap, not a
// hunt through a small chip row. "Other" gets its own tile too, styled as
// the catch-all it is rather than pretending to be a real department.
function DepartmentShowcase({ groups, uncategorizedCount, onSelect, deptNum, c }) {
  const tileCount = groups.length + (uncategorizedCount > 0 ? 1 : 0);
  if (tileCount < 2) return null; // one aisle isn't a directory — skip straight to the grid
  return (
    <div className="mb-6">
      <div className="mb-3">
        <div className="flex items-center gap-1.5">
          <LayoutGrid size={15} style={{ color: SHOP_GOLD }} />
          <span className="font-extrabold uppercase tracking-tight text-base" style={{ color: c.text }}>Departments</span>
          <span className="font-mono text-[11px]" style={{ color: c.textFaint }}>· {groups.length}</span>
        </div>
        <div className="font-body text-xs mt-0.5" style={{ color: c.textDim }}>Step onto the floor — pick a department and dive in.</div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
        {groups.map(({ dept, items }, idx) => {
          const num = deptNum.get(dept.id);
          // The first department gets a full-width hero tile once there are
          // enough of them for it to feel like a feature, not a gap.
          const hero = idx === 0 && groups.length >= 3;
          // Distinct products' photos (not the same item repeated) — up to 4,
          // arranged as a collage so the tile itself shows what's actually
          // on the shelves before anyone taps in.
          const photos = [...new Set(items.map((it) => toProxiedUrl(it.image_url)).filter(Boolean))].slice(0, 4);
          const from = deptFromPrice(items);
          return (
            <button key={dept.id} onClick={() => onSelect(dept.id)}
              className={`group text-left rounded-2xl overflow-hidden relative active:scale-[0.98] transition-transform ${hero ? "col-span-2 aspect-[16/9]" : "aspect-[4/3]"}`}
              style={{ background: DEPT_TINTS[((parseInt(num, 10) || 1) - 1) % DEPT_TINTS.length] }}>
              {photos.length > 0 && (
                <div className="absolute inset-0 transition-transform duration-700 ease-out group-hover:scale-110 group-active:scale-105">
                  <DeptTileCollage photos={photos} />
                </div>
              )}
              <div className="absolute inset-0" style={{ background: photos.length > 0 ? "linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.4) 38%, rgba(0,0,0,0.02) 100%)" : "linear-gradient(to top, rgba(0,0,0,0.35), rgba(0,0,0,0.05))" }} />
              <span className="absolute top-2 left-2 font-mono text-[9px] font-bold px-1.5 py-0.5 rounded tracking-[0.15em]" style={{ background: "rgba(0,0,0,0.55)", color: "#fff" }}>DEPT {num}</span>
              <span className="absolute top-2 right-2 font-mono text-[10px] font-bold px-2 py-1 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200" }}>Enter ›</span>
              <div className="absolute bottom-0 left-0 right-0 p-3">
                <div className="text-white/90 font-mono text-[10px] uppercase tracking-[0.2em]" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}>{deptVerb(num)}</div>
                <div className={`text-white font-extrabold uppercase tracking-tight leading-[0.95] line-clamp-2 ${hero ? "text-3xl" : "text-xl"}`} style={{ textShadow: "0 2px 6px rgba(0,0,0,0.6)" }}>{dept.name}</div>
                <div className="text-white/90 font-mono text-[10px] mt-1.5">
                  {items.length} item{items.length === 1 ? "" : "s"}{from != null ? ` · from ${formatMoney(from)}` : ""}
                </div>
              </div>
            </button>
          );
        })}
        {uncategorizedCount > 0 && (
          <button onClick={() => onSelect("uncategorized")}
            className="text-left rounded-2xl overflow-hidden relative aspect-[4/3] flex flex-col justify-end p-3 active:scale-[0.98] transition-transform border border-dashed"
            style={{ background: c.surface, borderColor: c.borderStrong }}>
            <LayoutGrid size={16} className="mb-auto mt-0.5" style={{ color: c.textFaint }} />
            <div className="font-mono text-[10px] uppercase tracking-[0.2em]" style={{ color: c.textFaint }}>More to find</div>
            <div className="font-extrabold uppercase tracking-tight text-lg leading-tight" style={{ color: c.text }}>Other items</div>
            <div className="font-mono text-[10px] mt-0.5" style={{ color: c.textFaint }}>{uncategorizedCount} item{uncategorizedCount === 1 ? "" : "s"}</div>
          </button>
        )}
      </div>
    </div>
  );
}

// The collage behind a department tile — 1 photo fills the whole tile same
// as before, but 2+ distinct products' photos split the tile between them
// (a big lead shot plus smaller stacked ones) so the directory itself shows
// a spread of what's inside rather than a single item standing in for the
// whole aisle.
function DeptTileCollage({ photos }) {
  if (photos.length === 1) {
    return <img src={photos[0]} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />;
  }
  if (photos.length === 2) {
    return (
      <div className="absolute inset-0 grid grid-cols-2 gap-[1.5px]">
        {photos.map((src, i) => <img key={i} src={src} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />)}
      </div>
    );
  }
  if (photos.length === 3) {
    return (
      <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-[1.5px]">
        <img src={photos[0]} alt="" loading="lazy" className="w-full h-full object-cover row-span-2" />
        <img src={photos[1]} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
        <img src={photos[2]} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
      </div>
    );
  }
  return (
    <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-[1.5px]">
      {photos.map((src, i) => <img key={i} src={src} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />)}
    </div>
  );
}

// Same idea as DepartmentShowcase, one level (or several) further in — each
// subcategory gets its own photo-collage tile instead of a plain text chip,
// so drilling into a category still shows a spread of what's actually
// inside before tapping. Reused at every depth of the tree: a subcategory's
// own children look exactly the same way when you drill in again. Slightly
// smaller and quieter (bordered surface, not a colored gradient) than the
// top-level department tiles, so the hierarchy still reads at a glance.
function CategoryShowcase({ categories, allCategories, itemsForCat, onSelect, c }) {
  if (categories.length === 0) return null;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 mb-4">
      {categories.map((cat) => {
        const items = itemsForCat(cat.id);
        const photos = [...new Set(items.map((it) => toProxiedUrl(it.image_url)).filter(Boolean))].slice(0, 4);
        const hasChildren = categoryChildren(allCategories, cat.id).length > 0;
        return (
          <button key={cat.id} onClick={() => onSelect(cat.id)}
            className="text-left rounded-xl overflow-hidden relative aspect-[16/10] active:scale-[0.98] transition-transform border"
            style={{ background: c.surface, borderColor: c.border }}>
            {photos.length > 0 ? <DeptTileCollage photos={photos} /> : (
              <div className="absolute inset-0 flex items-center justify-center" style={{ background: c.surfaceHover }}>
                <LayoutGrid size={16} style={{ color: c.textFaint }} />
              </div>
            )}
            <div className="absolute inset-0" style={{ background: photos.length > 0 ? "linear-gradient(to top, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.1) 55%, rgba(0,0,0,0) 100%)" : "transparent" }} />
            {hasChildren && (
              <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full flex items-center justify-center font-mono text-[10px]"
                style={{ background: "rgba(0,0,0,0.45)", color: "#fff" }}>›</span>
            )}
            <div className="absolute bottom-0 left-0 right-0 p-2.5">
              <div className="font-extrabold uppercase tracking-tight text-[12px] leading-tight truncate"
                style={{ color: photos.length > 0 ? "#fff" : c.text, textShadow: photos.length > 0 ? "0 1px 3px rgba(0,0,0,0.4)" : "none" }}>{cat.name}</div>
              <div className="font-mono text-[9px] mt-0.5" style={{ color: photos.length > 0 ? "rgba(255,255,255,0.85)" : c.textFaint }}>
                {items.length} item{items.length === 1 ? "" : "s"}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

// Big catalogues are drawn a screenful at a time: the first batch appears at
// once and more are added as the shopper scrolls near the end.
const GRID_PAGE = 24;
function ProductGrid({ products, loading, onOpen, onQuickAdd, c }) {
  const [shown, setShown] = useState(GRID_PAGE);
  const sentinel = useRef(null);
  const firstId = products[0]?.id;
  useEffect(() => { setShown(GRID_PAGE); }, [firstId, products.length]); // a new list (search, department) starts from the top
  useEffect(() => {
    const el = sentinel.current;
    if (!el || shown >= products.length || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setShown((n) => n + GRID_PAGE); }, { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, products.length]);
  if (loading) return <Spinner c={c} />;
  if (products.length === 0) {
    return (
      <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>
        No products yet — check back soon.
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
      {products.slice(0, shown).map((p) => {
        const canQuickAdd = onQuickAdd && p.active && (p.preorder || p.stock_qty !== 0) && !p.quote_only;
        return (
          <div key={p.id} role="button" tabIndex={0} onClick={() => onOpen(p)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOpen(p)}
            className="text-left rounded-xl overflow-hidden border cursor-pointer" style={{ background: c.surface, borderColor: c.border, opacity: p.active ? 1 : 0.5 }}>
            <div className="aspect-square relative flex items-center justify-center" style={{ background: c.surfaceHover }}>
              {p.image_url ? <ShopThumb src={p.image_url} width={480} alt={p.name} className="w-full h-full object-cover" /> : <ImageIcon size={28} style={{ color: c.textFaint }} />}
              <HeartButton productId={p.id} name={p.name} className="absolute top-2 right-2" size={15} c={c} />
              {canQuickAdd && (
                <button onClick={(e) => { e.stopPropagation(); onQuickAdd(p); }} aria-label={`Add ${p.name} to cart`}
                  className="absolute bottom-2 right-2 w-9 h-9 rounded-full flex items-center justify-center shadow-md" style={{ background: SHOP_GOLD, color: "#1a1200" }}>
                  <Plus size={18} />
                </button>
              )}
            </div>
            <div className="p-3">
              <div className="font-body text-sm leading-snug line-clamp-2 min-h-[2.5rem]" style={{ color: c.text }}>{p.name}</div>
              <div className="font-body text-base font-extrabold mt-1" style={{ color: c.text }}>
                {p.quote_only ? "Price on request" : (() => { const vp = activeVariants(p).map((v) => Number(v.price ?? p.price)); const lo = vp.length ? Math.min(...vp) : Number(p.price);
                  return <>{vp.length && Math.max(...vp) > lo ? "From " : ""}{formatMoney(lo)}{p.compare_at_price > lo && <span className="ml-1.5 text-xs font-semibold line-through" style={{ color: c.textFaint }}>{formatMoney(p.compare_at_price)}</span>}</>; })()}
              </div>
              {p.rating_count > 0 && (
                <div className="flex items-center gap-1 mt-0.5" data-testid="card-rating">
                  <StarRow value={p.rating_avg} size={11} />
                  <span className="font-body text-[11px]" style={{ color: c.textFaint }}>{p.rating_avg.toFixed(1)} ({p.rating_count})</span>
                </div>
              )}
              {(p.breaks || []).length > 0 && <div className="font-body text-xs mt-0.5" style={{ color: SHOP_GOLD }}>Buy more, pay less</div>}
              {!p.active && <div className="font-body text-xs mt-1" style={{ color: c.textFaint }}>Hidden from shoppers</div>}
              {p.active && !p.quote_only && p.preorder && <div className="font-body text-xs font-semibold mt-1" style={{ color: SHOP_GOLD }} data-testid="preorder-badge">Pre-order{p.preorder_note ? ` · ${p.preorder_note}` : ""}</div>}
              {p.active && !p.quote_only && !p.preorder && p.stock_qty === 0 && <div className="font-body text-xs font-semibold mt-1" style={{ color: c.red }}>Out of stock</div>}
              {p.active && !p.quote_only && !p.preorder && p.stock_qty > 0 && p.stock_qty <= 5 && <div className="font-body text-xs font-semibold mt-1" style={{ color: SHOP_GOLD }}>Only {p.stock_qty} left</div>}
            </div>
          </div>
        );
      })}
      {shown < products.length && (
        <div ref={sentinel} className="col-span-full flex justify-center py-3">
          <button onClick={() => setShown((n) => n + GRID_PAGE)} className="font-body text-sm font-semibold px-5 py-2 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>
            Show more ({products.length - shown} left)
          </button>
        </div>
      )}
    </div>
  );
}

function ProductModal({ product, related = [], alsoBought = [], onOpenRelated, onClose, onAdd, onShare, session, profile, isAdmin, onRequireAuth, showToast, onRatingsChanged, c }) {
  const [qty, setQty] = useState(1);
  const variants = activeVariants(product);
  const [variantId, setVariantId] = useState(null);
  const [personal, setPersonal] = useState("");
  const [photoIdx, setPhotoIdx] = useState(0);
  const variant = variants.find((v) => v.id === variantId) || null;
  const photos = productPhotos(product);
  const stock = product.preorder ? null : (variants.length ? (variant ? variant.stock_qty : null) : (product.stock_qty ?? 0));
  const outOfStock = !product.preorder && (product.stock_qty ?? 0) === 0;
  const unit = unitPriceFor(product, variantId, qty);
  const listUnit = Number(variant?.price ?? product.price);
  const breaks = (product.breaks || []).slice().sort((a, b) => a.min_qty - b.min_qty);
  const cap = stock ?? 99;
  const pick = (v) => { setVariantId(v.id); setQty((q) => product.preorder ? q : Math.min(q, Math.max(1, v.stock_qty))); };
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div className="w-full sm:max-w-sm sm:rounded-2xl rounded-t-2xl overflow-hidden max-h-[85vh] overflow-y-auto" style={{ background: c.bg }} onClick={(e) => e.stopPropagation()}>
        <div className="aspect-square relative flex items-center justify-center" style={{ background: c.surfaceHover }}>
          {photos[photoIdx] ? <img src={toProxiedUrl(photos[photoIdx])} alt={product.name} className="w-full h-full object-cover" /> : <ImageIcon size={40} style={{ color: c.textFaint }} />}
          <button onClick={onShare} aria-label="Share this product" title="Share this product" className="absolute top-3 left-3 w-8 h-8 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.5)", color: "#fff" }}><Share2 size={15} /></button>
          <HeartButton productId={product.id} name={product.name} className="absolute top-3 left-14" size={15} c={c} />
          <button onClick={onClose} className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.5)", color: "#fff" }}><X size={16} /></button>
        </div>
        {photos.length > 1 && (
          <div className="flex gap-2 px-4 pt-3 overflow-x-auto" data-testid="gallery">
            {photos.map((u, i) => (
              <button key={u} onClick={() => setPhotoIdx(i)} aria-label={`Photo ${i + 1}`} className="w-14 h-14 rounded-lg overflow-hidden shrink-0 border-2" style={{ borderColor: i === photoIdx ? SHOP_GOLD : "transparent" }}>
                <img src={toProxiedUrl(u)} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        )}
        <div className="p-4">
          <div className="font-extrabold uppercase tracking-tight text-lg leading-tight">{product.name}</div>
          <div className="font-mono text-sm font-semibold mt-1" style={{ color: SHOP_GOLD }}>
            {product.quote_only ? "Price on request" : formatMoney(unit)}
            {!product.quote_only && unit < listUnit && <span className="ml-2 line-through" style={{ color: c.textFaint }}>{formatMoney(listUnit)}</span>}
            {!product.quote_only && unit >= listUnit && product.compare_at_price > listUnit && <span className="ml-2 line-through" style={{ color: c.textFaint }}>{formatMoney(product.compare_at_price)}</span>}
          </div>
          {(product.bundle || []).length > 0 && (
            <div className="mt-2.5 font-body text-xs rounded-lg px-3 py-2" style={{ background: c.surface, border: `1px solid ${c.border}`, color: c.textDim }} data-testid="bundle-includes">
              <div className="font-semibold mb-1" style={{ color: c.text }}>This bundle includes</div>
              {product.bundle.map((b) => <div key={b.product_id}>{b.qty} × {b.name}</div>)}
            </div>
          )}
          {product.sku && <div className="font-body text-[11px] mt-1.5" style={{ color: c.textFaint }} data-testid="product-sku">SKU: {product.sku}</div>}
          {product.description && <p className="font-body text-sm mt-2.5" style={{ color: c.textDim }}>{product.description}</p>}
          {(product.tags || []).length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2.5" data-testid="product-tags">
              {product.tags.map((t) => <span key={t} className="font-body text-[11px] px-2 py-0.5 rounded-full" style={{ background: c.surface, border: `1px solid ${c.border}`, color: c.textDim }}>#{t}</span>)}
            </div>
          )}
          {/^https:\/\//i.test(product.facebook_url || "") && (
            <a href={product.facebook_url} target="_blank" rel="noopener noreferrer"
              className="mt-3 inline-flex items-center gap-2 font-body text-xs font-semibold px-3.5 py-2 rounded-full" style={{ background: "#1877F2", color: "#fff" }}>
              <Facebook size={14} /> See this on Facebook
            </a>
          )}

          {variants.length > 0 && (
            <div className="mt-3.5" data-testid="variants">
              <div className="font-body text-xs font-semibold mb-1.5" style={{ color: c.textDim }}>Choose an option</div>
              <div className="flex flex-wrap gap-2">
                {variants.map((v) => {
                  const sold = !product.preorder && v.stock_qty <= 0; const on = v.id === variantId;
                  return (
                    <button key={v.id} disabled={sold} onClick={() => pick(v)} aria-pressed={on}
                      className="font-body text-xs font-semibold px-3 py-1.5 rounded-full border"
                      style={{ background: on ? SHOP_GOLD : c.surface, color: on ? "#1a1200" : c.text, borderColor: on ? SHOP_GOLD : c.border, opacity: sold ? 0.4 : 1, textDecoration: sold ? "line-through" : "none" }}>
                      {v.name}{v.price != null && Number(v.price) !== Number(product.price) ? ` · ${formatMoney(v.price)}` : ""}
                    </button>
                  );
                })}
              </div>
              {variant && !product.preorder && variant.stock_qty <= 5 && <div className="font-body text-xs font-semibold mt-1.5" style={{ color: SHOP_GOLD }}>Only {variant.stock_qty} left</div>}
            </div>
          )}

          {breaks.length > 0 && (
            <div className="mt-3.5 rounded-lg p-2.5 font-body text-xs" style={{ background: c.surface, color: c.textDim }} data-testid="breaks">
              <div className="font-semibold mb-1" style={{ color: c.text }}>Buy more, pay less</div>
              {breaks.map((b) => <div key={b.id || b.min_qty}>{b.min_qty}+ items: {formatMoney(b.unit_price)} each</div>)}
            </div>
          )}

          {product.quote_only ? (
            <QuoteRequestForm product={product} session={session} profile={profile} c={c} />
          ) : outOfStock ? (
            <>
              <div className="mt-4 font-body text-sm text-center py-2.5 rounded-full" style={{ background: c.surface, color: c.textDim }}>Out of stock</div>
              <StockAlertForm productId={product.id} defaultContact={session?.user?.email || ""} c={c} />
            </>
          ) : (
            <>
              {product.personalisable && (
                <div className="mt-4" data-testid="personalise">
                  <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>{product.personalise_label || "Personalise (name, number or wording)"} <span style={{ color: c.textFaint, fontWeight: 400 }}>optional</span></label>
                  <textarea value={personal} onChange={(e) => setPersonal(e.target.value.slice(0, 200))} rows={2} maxLength={200} placeholder="e.g. THABO 10" aria-label="Personalisation"
                    className="w-full border rounded-lg px-3 py-2 font-body text-sm outline-none resize-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
                  <p className="font-body text-[11px] mt-1" style={{ color: c.textFaint }}>Buying more than one? Write each name or number here.</p>
                </div>
              )}
              {product.preorder && <div className="mt-4 font-body text-xs rounded-lg px-3 py-2" style={{ background: c.surface, color: c.textDim, border: `1px solid ${SHOP_GOLD}` }} data-testid="preorder-note"><b style={{ color: SHOP_GOLD }}>Pre-order.</b> {product.preorder_note || "This item ships once it arrives."} You pay now and we send it when it is in.</div>}
              <div className="flex items-center justify-center gap-4 mt-4">
                <button onClick={() => setQty((q) => Math.max(1, q - 1))} className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: c.surface, color: c.text }}><Minus size={14} /></button>
                <span className="font-mono font-bold text-base w-6 text-center">{qty}</span>
                <button onClick={() => setQty((q) => Math.min(cap || 99, q + 1))} className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: c.surface, color: c.text }}><Plus size={14} /></button>
              </div>
              <button onClick={() => onAdd(qty, variant, personal.trim())} disabled={variants.length > 0 && !variant}
                className="w-full mt-4 font-body text-sm font-semibold py-2.5 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: variants.length > 0 && !variant ? 0.5 : 1 }}>
                {variants.length > 0 && !variant ? "Choose an option" : `${product.preorder ? "Pre-order" : "Add to cart"} · ${formatMoney(unit * qty)}`}
              </button>
              {(() => {
                // Bulk orders: from BULK_QUOTE_MIN items the shopper can ask for a price on WhatsApp.
                // The message arrives pre-written with the product link and the quantity they chose.
                const n = Math.max(qty, BULK_QUOTE_MIN);
                const msg = `Hi! I'd like a quote for ${n} x ${product.name}${variant ? ` (${variant.name})` : ""}${personal.trim() ? `, personalised: ${personal.trim()}` : ""}.\n${buildProductLink(product)}`;
                const link = waLink(SHOP_WHATSAPP_NUMBER, msg);
                return link ? (
                  <a href={link} target="_blank" rel="noopener noreferrer" data-testid="bulk-quote"
                    className="w-full mt-2.5 font-body text-sm font-semibold py-2.5 rounded-full flex items-center justify-center gap-2 border" style={{ borderColor: c.borderStrong, color: c.text }}>
                    <MessageCircle size={15} /> {qty >= BULK_QUOTE_MIN ? `Ask for a quote for ${qty} on WhatsApp` : `Buying ${BULK_QUOTE_MIN} or more? Ask for a quote`}
                  </a>
                ) : null;
              })()}
            </>
          )}

          {[["also-bought", "Customers also bought", alsoBought], ["related", "You may also like", related]].map(([tid, title, list]) => list.length > 0 && (
            <div key={tid} className="mt-5 pt-4 border-t" style={{ borderColor: c.border }} data-testid={tid}>
              <div className="font-extrabold uppercase tracking-tight text-sm mb-2">{title}</div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1">
                {list.map((r) => (
                  <button key={r.id} onClick={() => onOpenRelated && onOpenRelated(r)} className="shrink-0 w-[110px] text-left" aria-label={`${r.name}, ${formatMoney(r.price)}`}>
                    <span className="block w-[110px] h-[110px] rounded-xl overflow-hidden" style={{ background: c.surfaceHover }}>
                      {r.image_url ? <ShopThumb src={r.image_url} width={240} className="w-full h-full object-cover" /> : <span className="w-full h-full flex items-center justify-center"><ImageIcon size={22} style={{ color: c.textFaint }} /></span>}
                    </span>
                    <span className="block font-body text-xs leading-tight mt-1.5 line-clamp-2" style={{ color: c.text }}>{r.name}</span>
                    <span className="block font-mono text-xs font-bold mt-0.5" style={{ color: SHOP_GOLD }}>{formatMoney(r.price)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}

          <ProductReviews product={product} session={session} profile={profile} isAdmin={isAdmin} onRequireAuth={onRequireAuth}
            showToast={showToast} onRatingsChanged={onRatingsChanged} c={c} />
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// CART
// ════════════════════════════════════════════════════════════════════

function CartView({ cart, onUpdateQty, onRemove, onCheckout, onContinue, c }) {
  const total = cart.reduce((sum, it) => sum + it.qty * it.price, 0);
  const autoRules = useAutoDiscounts();
  return (
    <div>
      <div className="flex items-center gap-2 mb-5">
        <ShoppingCart size={20} style={{ color: SHOP_GOLD }} />
        <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">Your cart</h1>
      </div>
      {cart.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>
          Your cart is empty.
          <div className="mt-3"><button onClick={onContinue} className="font-body text-sm font-semibold px-4 py-2 rounded-full" style={{ background: c.accent, color: c.accentText }}>Browse the shop</button></div>
        </div>
      ) : (
        <>
          <div className="space-y-2 mb-5">
            {cart.map((it) => (
              <div key={it.key} className="flex items-center gap-3 rounded-xl p-2.5 border" style={{ background: c.surface, borderColor: c.border }}>
                <div className="w-12 h-12 rounded-lg overflow-hidden flex items-center justify-center shrink-0" style={{ background: c.surfaceHover }}>
                  {it.image_url ? <ShopThumb src={it.image_url} width={160} className="w-full h-full object-cover" /> : <ImageIcon size={16} style={{ color: c.textFaint }} />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-body text-xs font-semibold truncate">{it.name}</div>
                  {it.personalisation && <div className="font-body text-[11px] truncate" style={{ color: c.textDim }}>Personalised: {it.personalisation}</div>}
                  <div className="font-mono text-xs" style={{ color: SHOP_GOLD }}>{formatMoney(it.price)}{it.price < it.listPrice && <span className="ml-1.5 line-through" style={{ color: c.textFaint }}>{formatMoney(it.listPrice)}</span>}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => onUpdateQty(it.key, it.qty - 1)} className="w-6 h-6 rounded-full flex items-center justify-center" style={{ background: c.surfaceHover, color: c.text }}><Minus size={11} /></button>
                  <span className="font-mono text-xs font-bold w-4 text-center">{it.qty}</span>
                  <button onClick={() => onUpdateQty(it.key, it.qty + 1)} className="w-6 h-6 rounded-full flex items-center justify-center" style={{ background: c.surfaceHover, color: c.text }}><Plus size={11} /></button>
                  <button onClick={() => onRemove(it.key)} className="w-6 h-6 rounded-full flex items-center justify-center ml-1" style={{ color: c.red }}><Trash2 size={13} /></button>
                </div>
              </div>
            ))}
          </div>
          <AutoDiscountNudge rules={autoRules} total={total} c={c} />
          <div className="flex items-center justify-between mb-4 px-1">
            <span className="font-body text-sm font-semibold" style={{ color: c.textDim }}>Total</span>
            <span className="font-mono text-lg font-bold">{formatMoney(total)}</span>
          </div>
          <button onClick={onCheckout} className="w-full font-body text-sm font-semibold py-3 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200" }}>Check out</button>
        </>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// CHECKOUT — three methods, buyer picks one
// ════════════════════════════════════════════════════════════════════

function CheckoutView({ cart, total, session, profile, rewards, eftDetails, onStockChanged, onDone, onBack, showToast, c }) {
  const [method, setMethod] = useState(SHOP_CARD_ENABLED ? "ikhokha" : (SHOP_WHATSAPP_NUMBER ? "whatsapp" : "manual_proof"));
  const [submitting, setSubmitting] = useState(false);
  const [proofFile, setProofFile] = useState(null);
  const [note, setNote] = useState("");
  const [contactPhone, setContactPhone] = useState(profile?.phone || "");
  const [email, setEmail] = useState(session?.user?.email || "");
  const [guestName, setGuestName] = useState("");
  // Delivery: options are priced by the server for this exact cart. An empty
  // list means no delivery method is switched on, so the step is skipped.
  const [deliveryOptions, setDeliveryOptions] = useState(null); // null = loading
  const [deliveryMethod, setDeliveryMethod] = useState("");
  const [addr, setAddr] = useState({ street: "", suburb: "", city: "", province: "", postal_code: "" });
  const [point, setPoint] = useState("");
  const [discount, setDiscount] = useState(null); // { code, amount } once applied
  const [gift, setGift] = useState(null); // { code, balance } once a gift card is applied
  const [usePoints, setUsePoints] = useState(false);
  const [useCredit, setUseCredit] = useState(false);

  const cartKey = cart.map((it) => `${it.productId}:${it.variantId || ""}:${it.qty}`).join(",");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc("shop_delivery_options", { p_items: cart.map((it) => ({ product_id: it.productId, variant_id: it.variantId || null, qty: it.qty })) });
      if (cancelled) return;
      const list = !error && Array.isArray(data) ? data : [];
      setDeliveryOptions(list);
      setDeliveryMethod((cur) => (list.some((o) => o.method === cur && o.available) ? cur : (list.find((o) => o.available)?.method || "")));
    })();
    return () => { cancelled = true; };
  }, [cartKey]);

  const chosenOption = (deliveryOptions || []).find((o) => o.method === deliveryMethod && o.available) || null;
  const deliveryFee = chosenOption ? Number(chosenOption.fee) || 0 : 0;
  const autoRules = useAutoDiscounts();
  const codeAmount = discount ? Math.min(total, discount.amount) : 0;
  const autoBest = bestAutoDiscount(autoRules, total);
  const autoWins = !!autoBest && autoBest.amount > codeAmount; // the server applies the better of the two
  const discountAmount = autoWins ? autoBest.amount : codeAmount;
  const discountLabel = autoWins ? autoBest.name : discount?.code;
  const grandTotal = total - discountAmount + deliveryFee;
  const giftAmount = gift ? Math.max(0, Math.min(gift.balance, grandTotal)) : 0;
  const plan = planRewards(rewards, grandTotal - giftAmount, usePoints, useCredit);
  const amountDue = plan.due;
  const applied = giftAmount + plan.pointsAmount + plan.credit;
  const covered = applied > 0 && amountDue <= 0; // gift card, points and credit pay for everything
  const deliveryRequired = (deliveryOptions || []).length > 0;

  const buyerUsername = profile?.efootball_username || session?.user?.email || guestName.trim() || "Shopper";
  // Anonymous shoppers don't have an auth-issued id, so proof uploads for
  // guest orders go into their own folder rather than a user's storage path.
  const guestFolderId = useRef(null);
  if (!session && !guestFolderId.current) {
    guestFolderId.current = (crypto.randomUUID ? crypto.randomUUID() : `guest-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  }

  const orderLines = () => cart.map((it) => `${it.qty}x ${it.name} — ${formatMoney(it.qty * it.price)}${it.personalisation ? ` [${it.personalisation}]` : ""}`).join("\n");

  const missingGuestName = !session && !guestName.trim();
  // Guests need some way to find their order again: a phone number or email.
  const missingContact = !contactPhone.trim() && !email.trim();

  // Orders are created on the server (place_shop_order): it re-checks prices
  // and stock, saves the order and reserves the stock in one step. Returns
  // { order } or { error }.
  const placeOrder = async (checkoutMethod, proofPath) => {
    const { data, error } = await supabase.rpc("place_shop_order", {
      p_items: cart.map((it) => ({ product_id: it.productId, variant_id: it.variantId || null, qty: it.qty, personalisation: it.personalisation || null })),
      p_method: checkoutMethod,
      p_buyer_name: buyerUsername,
      p_phone: contactPhone.trim() || null,
      p_email: email.trim() || null,
      p_note: note.trim() || null,
      p_proof_path: proofPath || null,
      p_discount_code: discount?.code || null,
      p_gift_code: gift?.code || null,
      p_use_credit: plan.credit > 0,
      p_use_points: plan.points,
      p_delivery: deliveryRequired ? { method: deliveryMethod, address: deliveryMethod === "courier" ? addr : null, point: point.trim() || null } : null,
    });
    if (error) {
      onStockChanged && onStockChanged(); // stock may have changed under the shopper
      return { error: /stock_qty_check/.test(error.message || "") ? "Some items in your cart just sold out. Please check your cart and try again." : error.message };
    }
    return { order: data };
  };

  const precheck = () => {
    if (deliveryOptions === null) { showToast("Checking delivery options, one moment."); return false; }
    if (deliveryRequired) {
      if (!chosenOption) { showToast("Choose how you want to receive your order."); return false; }
      if (deliveryMethod === "courier" && (!addr.street.trim() || !addr.city.trim() || !addr.postal_code.trim())) { showToast("Enter your street address, city and postal code."); return false; }
      if ((deliveryMethod === "pudo" || deliveryMethod === "paxi") && !point.trim()) { showToast(deliveryMethod === "pudo" ? "Enter the Pudo locker you want to collect from." : "Enter the PAXI point you want to collect from."); return false; }
    }
    if (missingGuestName) { showToast("Let us know your name before ordering."); return false; }
    if (missingContact) { showToast("Add a phone number or email so we can reach you and you can track the order."); return false; }
    return true;
  };

  const submitWhatsapp = async () => {
    if (!SHOP_WHATSAPP_NUMBER) { showToast("WhatsApp ordering isn't set up yet."); return; }
    if (!precheck()) return;
    setSubmitting(true);
    const { order, error } = await placeOrder("whatsapp");
    setSubmitting(false);
    if (error) { showToast(error); return; }
    const delivLine = chosenOption ? `\nDelivery: ${chosenOption.label}${deliveryMethod === "courier" ? ` to ${[addr.street, addr.suburb, addr.city, addr.postal_code].filter(Boolean).join(", ")}` : (point.trim() ? ` (${point.trim()})` : "")} — ${Number(order.delivery_fee) ? formatMoney(order.delivery_fee) : "free"}` : "";
    const msg = `Hi, I'd like to order from WeAfrica Shop:\n\nOrder ${order.order_number}\n${orderLines()}${order.discount > 0 ? `\nDiscount (${discountLabel}): -${formatMoney(order.discount)}` : ""}${delivLine}${order.gift_card > 0 ? `\nGift card: -${formatMoney(order.gift_card)}` : ""}${order.points_discount > 0 ? `\nPoints: -${formatMoney(order.points_discount)}` : ""}${order.credit > 0 ? `\nStore credit: -${formatMoney(order.credit)}` : ""}\n\nTotal to pay: ${formatMoney(order.amount_due ?? order.total ?? order.subtotal)}\n\nName: ${buyerUsername}`;
    window.open(waLink(SHOP_WHATSAPP_NUMBER, msg), "_blank", "noopener,noreferrer");
    onDone(order);
  };

  // The gift card pays for the whole order: nothing to upload or pay.
  const submitCovered = async () => {
    if (!precheck()) return;
    setSubmitting(true);
    const { order, error } = await placeOrder("manual_proof", null);
    setSubmitting(false);
    if (error) { showToast(error); return; }
    showToast("Order placed and paid.");
    onDone(order);
  };

  const submitManualProof = async () => {
    if (!precheck()) return;
    if (!proofFile) { showToast("Attach your proof of payment before submitting."); return; }
    setSubmitting(true);
    const compressedProof = await compressImage(proofFile, { maxDimension: 1600, quality: 0.85 });
    const ext = (compressedProof.name.split(".").pop() || "dat").toLowerCase();
    const path = `${session?.user?.id || `guest-${guestFolderId.current}`}/order-${Date.now()}.${ext}`;
    const { error: uploadErr } = await supabase.storage.from("shop-payment-proofs").upload(path, compressedProof, { cacheControl: "31536000" });
    if (uploadErr) { setSubmitting(false); showToast(`Couldn't upload proof: ${uploadErr.message}`); return; }
    const { order, error } = await placeOrder("manual_proof", path);
    setSubmitting(false);
    if (error) { showToast(error); return; }
    showToast("Order submitted. We'll check your payment shortly.");
    onDone(order);
  };

  const submitIkhokha = async () => {
    if (!precheck()) return;
    setSubmitting(true);
    const { order, error } = await placeOrder("ikhokha_link");
    if (error) { setSubmitting(false); showToast(error); return; }
    // The order is saved; now ask the server for the card payment page.
    const { data: pay, error: payErr } = await supabase.functions.invoke("create-shop-payment", { body: { order_id: order.id } });
    setSubmitting(false);
    if (payErr || !pay?.paylinkUrl) {
      showToast(`Order ${order.order_number} is saved, but the card page didn't open. Contact us to pay another way, quoting ${order.order_number}.`);
      onDone(order);
      return;
    }
    onDone(order);
    window.location.href = pay.paylinkUrl;
  };

  return (
    <div>
      <div className="flex items-center gap-2 mb-5">
        <CreditCard size={20} style={{ color: SHOP_GOLD }} />
        <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">Checkout</h1>
      </div>

      <div className="flex items-center justify-between mb-4 px-1">
        <span className="font-body text-sm font-semibold" style={{ color: c.textDim }}>{cart.reduce((s, it) => s + it.qty, 0)} item(s)</span>
        <span className="font-mono text-lg font-bold">{formatMoney(total)}</span>
      </div>
      <DiscountBox cart={cart} applied={discount} onChange={setDiscount} c={c} />
      <GiftCardBox applied={gift} onChange={setGift} c={c} />
      <RewardsBox rewards={rewards} usePoints={usePoints} setUsePoints={setUsePoints} useCredit={useCredit} setUseCredit={setUseCredit} plan={plan} c={c} />
      {discountAmount > 0 && (
        <div className="flex items-center justify-between mb-1 px-1 font-body text-sm" style={{ color: c.textDim }} data-testid="discount-line">
          <span>Discount ({discountLabel})</span><span className="font-mono">-{formatMoney(discountAmount)}</span>
        </div>
      )}
      {deliveryFee > 0 && (
        <div className="flex items-center justify-between mb-1 px-1 font-body text-sm" style={{ color: c.textDim }}>
          <span>Delivery</span><span className="font-mono">{formatMoney(deliveryFee)}</span>
        </div>
      )}
      {giftAmount > 0 && (
        <div className="flex items-center justify-between mb-1 px-1 font-body text-sm" style={{ color: c.textDim }} data-testid="gift-line">
          <span>Gift card ({gift.code})</span><span className="font-mono">-{formatMoney(giftAmount)}</span>
        </div>
      )}
      {plan.pointsAmount > 0 && (
        <div className="flex items-center justify-between mb-1 px-1 font-body text-sm" style={{ color: c.textDim }} data-testid="points-line">
          <span>Points ({plan.points.toLocaleString("en-ZA")})</span><span className="font-mono">-{formatMoney(plan.pointsAmount)}</span>
        </div>
      )}
      {plan.credit > 0 && (
        <div className="flex items-center justify-between mb-1 px-1 font-body text-sm" style={{ color: c.textDim }} data-testid="credit-line">
          <span>Store credit</span><span className="font-mono">-{formatMoney(plan.credit)}</span>
        </div>
      )}
      {(deliveryRequired || discountAmount > 0 || applied > 0) && (
        <div className="flex items-center justify-between mb-4 px-1 pt-1 border-t" style={{ borderColor: c.border }}>
          <span className="font-body text-sm font-semibold">Total to pay</span>
          <span className="font-mono text-lg font-bold" style={{ color: SHOP_GOLD }} data-testid="amount-due">{formatMoney(amountDue)}</span>
        </div>
      )}

      {!covered && <div className={`grid ${SHOP_CARD_ENABLED ? "grid-cols-3" : "grid-cols-2"} gap-1.5 mb-5 p-1 rounded-full`} style={{ background: c.surface }}>
        {SHOP_CARD_ENABLED && <button onClick={() => setMethod("ikhokha")} className="font-body text-[11px] font-semibold py-2 rounded-full flex flex-col items-center gap-0.5"
          style={method === "ikhokha" ? { background: c.text, color: c.bg } : { color: c.textDim }}>
          <CreditCard size={13} /> Card
        </button>}
        <button onClick={() => setMethod("whatsapp")} disabled={!SHOP_WHATSAPP_NUMBER}
          className="font-body text-[11px] font-semibold py-2 rounded-full flex flex-col items-center gap-0.5"
          style={method === "whatsapp" ? { background: c.text, color: c.bg } : { color: c.textDim, opacity: SHOP_WHATSAPP_NUMBER ? 1 : 0.4 }}>
          <MessageCircle size={13} /> WhatsApp
        </button>
        <button onClick={() => setMethod("manual_proof")}
          className="font-body text-[11px] font-semibold py-2 rounded-full flex flex-col items-center gap-0.5"
          style={method === "manual_proof" ? { background: c.text, color: c.bg } : { color: c.textDim }}>
          <Upload size={13} /> EFT proof
        </button>
      </div>}

      {!session && (
        <div className="mb-4">
          <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Your name</label>
          <input value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="So we know who the order is from"
            className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
        </div>
      )}

      <div className="mb-3">
        <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Phone number</label>
        <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} placeholder="Where can we reach you about this order?" inputMode="tel" autoComplete="tel"
          className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
      </div>
      <div className="mb-4">
        <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Email (optional if you gave a phone number)</label>
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="For your order receipt" inputMode="email" autoComplete="email" type="email"
          className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
      </div>

      {deliveryRequired && (
        <fieldset className="mb-5">
          <legend className="font-body text-sm font-semibold mb-2" style={{ color: c.text }}>How do you want to receive it?</legend>
          <div className="space-y-2">
            {deliveryOptions.map((o) => {
              const selected = deliveryMethod === o.method;
              return (
                <label key={o.method} className="flex items-start gap-3 rounded-xl border p-3 cursor-pointer"
                  style={{ background: c.surface, borderColor: selected ? SHOP_GOLD : c.border, opacity: o.available ? 1 : 0.5 }}>
                  <input type="radio" name="delivery" className="mt-1" checked={selected} disabled={!o.available} onChange={() => setDeliveryMethod(o.method)} />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-body text-sm font-semibold">{o.label}</span>
                      <span className="font-mono text-sm font-bold">{!o.available ? "" : Number(o.fee) > 0 ? formatMoney(o.fee) : "Free"}</span>
                    </span>
                    {o.available && o.days && <span className="block font-body text-xs" style={{ color: c.textFaint }}>{o.days}</span>}
                    {o.note && <span className="block font-body text-xs whitespace-pre-line" style={{ color: o.available ? c.textDim : c.red }}>{o.note}</span>}
                  </span>
                </label>
              );
            })}
          </div>
          {deliveryMethod === "courier" && (
            <div className="grid grid-cols-2 gap-2 mt-3">
              {[["street", "Street address", 2], ["suburb", "Suburb", 1], ["city", "City", 1], ["province", "Province", 1], ["postal_code", "Postal code", 1]].map(([k, label, span]) => (
                <input key={k} value={addr[k]} onChange={(e) => setAddr((a) => ({ ...a, [k]: e.target.value }))} placeholder={label} aria-label={label}
                  autoComplete={k === "postal_code" ? "postal-code" : k === "street" ? "street-address" : undefined} inputMode={k === "postal_code" ? "numeric" : undefined}
                  className={`border rounded-lg px-3 py-2.5 font-body text-sm outline-none ${span === 2 ? "col-span-2" : ""}`} style={{ background: c.surface, borderColor: c.border, color: c.text }} />
              ))}
            </div>
          )}
          {(deliveryMethod === "pudo" || deliveryMethod === "paxi") && (
            <div className="mt-3">
              <input value={point} onChange={(e) => setPoint(e.target.value)} aria-label={deliveryMethod === "pudo" ? "Pudo locker" : "PAXI point"}
                placeholder={deliveryMethod === "pudo" ? "Pudo locker name or code, and town" : "PEP store (PAXI point) name or code, and town"}
                className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
              <p className="font-body text-xs mt-1" style={{ color: c.textFaint }}>
                {deliveryMethod === "pudo" ? "Pick a locker near you on the Pudo website or app and type its name here." : "Find a PAXI point at paxi.co.za and type the store name here."}
              </p>
            </div>
          )}
        </fieldset>
      )}

      {covered && (
        <div className="space-y-3" data-testid="gift-covered">
          <p className="font-body text-sm" style={{ color: c.textDim }}>Your gift card, points and store credit cover this whole order, so there is nothing to pay.</p>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Delivery or collection note (optional)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none resize-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <button onClick={submitCovered} disabled={submitting || missingGuestName} data-testid="place-covered"
            className="w-full font-body text-sm font-semibold py-3 rounded-full" style={{ background: c.accent, color: c.accentText, opacity: (submitting || missingGuestName) ? 0.6 : 1 }}>
            {submitting ? "Placing order..." : "Place order"}
          </button>
        </div>
      )}

      {!covered && method === "whatsapp" && (
        <div className="space-y-3">
          <p className="font-body text-sm" style={{ color: c.textDim }}>
            Your order summary will be sent to us on WhatsApp, and we'll confirm payment and delivery with you directly there.
          </p>
          <button onClick={submitWhatsapp} disabled={submitting || missingGuestName}
            className="w-full font-body text-sm font-semibold py-3 rounded-full flex items-center justify-center gap-2" style={{ background: "#25D366", color: "#fff", opacity: (submitting || missingGuestName) ? 0.6 : 1 }}>
            <MessageCircle size={15} /> {submitting ? "Sending..." : "Order on WhatsApp"}
          </button>
        </div>
      )}

      {!covered && method === "manual_proof" && (
        <div className="space-y-3">
          {eftDetails && (
            <div className="rounded-xl p-3 border font-mono text-xs whitespace-pre-line" style={{ background: c.surface, borderColor: c.border, color: c.textDim }}>
              <img src="/capitec-logo.png" alt="Capitec Bank" className="h-4 w-auto object-contain mb-2" />
              {eftDetails}
            </div>
          )}
          <div className="rounded-xl p-3 border font-mono text-xs whitespace-pre-line" style={{ background: c.surface, borderColor: c.border, color: c.textDim }}>
            <img src="/mukuru-logo.png" alt="Mukuru" className="h-4 w-auto object-contain mb-2" />
            {SHOP_MUKURU_DETAILS}
          </div>
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Delivery or collection note (optional)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Anything we should know, such as gate codes or a preferred time"
              className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none resize-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <label className="flex items-center gap-2 border border-dashed rounded-lg px-3 py-3 cursor-pointer font-body text-sm" style={{ borderColor: c.borderStrong, color: proofFile ? c.text : c.textDim }}>
            <Upload size={15} />
            {proofFile ? proofFile.name : "Attach proof of payment"}
            <input type="file" accept="image/*,.pdf" className="hidden" onChange={(e) => setProofFile(e.target.files?.[0] || null)} />
          </label>
          <button onClick={submitManualProof} disabled={submitting || missingGuestName}
            className="w-full font-body text-sm font-semibold py-3 rounded-full" style={{ background: SHOP_GOLD, color: "#1a1200", opacity: (submitting || missingGuestName) ? 0.6 : 1 }}>
            {submitting ? "Submitting..." : "Submit order"}
          </button>
        </div>
      )}

      {!covered && method === "ikhokha" && SHOP_CARD_ENABLED && (
        <div className="space-y-3">
          <p className="font-body text-sm" style={{ color: c.textDim }}>
            You'll be taken to a secure iKhokha card page to pay {formatMoney(amountDue)}. Your order is confirmed automatically as soon as the payment goes through.
          </p>
          <CardBrandsBadge c={c} />
          <div>
            <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Delivery or collection note (optional)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Anything we should know, such as gate codes or a preferred time"
              className="w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none resize-none" style={{ background: c.surface, borderColor: c.border, color: c.text }} />
          </div>
          <button onClick={submitIkhokha} disabled={submitting || missingGuestName}
            className="w-full font-body text-sm font-semibold py-3 rounded-full flex items-center justify-center gap-2" style={{ background: c.accent, color: c.accentText, opacity: (submitting || missingGuestName) ? 0.6 : 1 }}>
            <CreditCard size={15} /> {submitting ? "Submitting..." : `Pay ${formatMoney(amountDue)}`}
          </button>
        </div>
      )}

      <button onClick={onBack} className="w-full mt-3 font-body text-xs" style={{ color: c.textFaint }}>Back to cart</button>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// MY ORDERS
// ════════════════════════════════════════════════════════════════════

// Invoice / receipt buttons for an order. Nothing is owed or paid on rejected,
// cancelled or refunded orders, so they get none; a receipt needs a paid order.
export function DocButtons({ status, onOpen, packing = false, hasLabel = false, c }) {
  if (NO_DOCUMENT_STATUSES.includes(status)) return null;
  const btn = { background: c.surfaceHover, color: c.text };
  return (
    <>
      {packing && ["paid", "packed", "shipped"].includes(status) && (
        <button onClick={() => onOpen("packing")} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={btn}><FileText size={12} /> Packing slip</button>
      )}
      {packing && hasLabel && ["paid", "packed", "shipped"].includes(status) && (
        <button onClick={() => onOpen("label")} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={btn}><FileText size={12} /> Shipping label</button>
      )}
      <button onClick={() => onOpen("invoice")} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={btn}><FileText size={12} /> Invoice</button>
      {RECEIPT_STATUSES.includes(status) && (
        <button onClick={() => onOpen("receipt")} className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={btn}><FileText size={12} /> Receipt</button>
      )}
    </>
  );
}

function TrackOrder({ initialNumber, business, eftDetails, onOpenQuote, c }) {
  const [doc, setDoc] = useState(null);
  const [number, setNumber] = useState(initialNumber || "");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined); // undefined = not searched, null = not found
  const find = async (e) => {
    e && e.preventDefault();
    if (!number.trim() || !contact.trim()) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("lookup_shop_order", { p_order_number: number, p_contact: contact });
    setBusy(false);
    setResult(error ? null : data);
  };
  const inputCls = "w-full border rounded-lg px-3 py-2.5 font-body text-sm outline-none";
  const inputStyle = { background: c.surface, borderColor: c.border, color: c.text };
  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <Truck size={20} style={{ color: SHOP_GOLD }} />
        <h1 className="text-2xl font-extrabold tracking-tight leading-none">Track an order</h1>
      </div>
      <p className="font-body text-sm mb-5" style={{ color: c.textDim }}>Enter your order number and the phone number or email you used at checkout.</p>
      <form onSubmit={find} className="space-y-3 mb-5">
        <div>
          <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Order number</label>
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="WA-10001" autoCapitalize="characters" className={inputCls} style={inputStyle} />
        </div>
        <div>
          <label className="font-body text-xs font-semibold block mb-1.5" style={{ color: c.textDim }}>Phone number or email</label>
          <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="The one you gave when ordering" className={inputCls} style={inputStyle} />
        </div>
        <button type="submit" disabled={busy || !number.trim() || !contact.trim()} className="w-full font-body text-sm font-semibold py-3 rounded-full"
          style={{ background: SHOP_GOLD, color: "#1a1200", opacity: (busy || !number.trim() || !contact.trim()) ? 0.6 : 1 }}>
          {busy ? "Looking..." : "Find my order"}
        </button>
        {onOpenQuote && <button type="button" onClick={onOpenQuote} className="w-full font-body text-xs underline pt-1" style={{ color: c.textDim }}>Asked for a quote? Look it up here</button>}
      </form>
      {result === null && (
        <div className="border border-dashed rounded-xl p-5 text-center font-body text-sm" style={{ borderColor: c.borderStrong, color: c.textDim }}>
          We couldn't find that order. Check the order number and use the same phone number or email you gave at checkout.
        </div>
      )}
      {result && (
        <div className="rounded-xl p-4 border" style={{ background: c.surface, borderColor: c.border }}>
          <div className="flex items-center justify-between mb-2">
            <span className="font-mono text-base font-bold" style={{ color: SHOP_GOLD }}>{result.order_number}</span>
            <StatusBadge status={result.status} c={c} />
          </div>
          <div className="font-body text-xs mb-3" style={{ color: c.textFaint }}>Placed {new Date(result.created_at).toLocaleDateString()}</div>
          <OrderProgress order={result} history={result.history} c={c} />
          <div className="mb-3" />
          {(result.items || []).map((it, i) => (
            <div key={i} className="font-body text-sm flex items-center justify-between" style={{ color: c.textDim }}>
              <span>{it.qty}x {it.product_name}{it.personalisation && <span className="block text-xs" style={{ color: c.textFaint }}>Personalised: {it.personalisation}</span>}</span>
              <span>{formatMoney(it.qty * it.unit_price)}</span>
            </div>
          ))}
          {Number(result.delivery_fee) > 0 && (
            <div className="font-body text-sm flex items-center justify-between" style={{ color: c.textDim }}>
              <span>Delivery</span><span>{formatMoney(result.delivery_fee)}</span>
            </div>
          )}
          {Number(result.gift_card_amount) > 0 && (
            <div className="font-body text-sm flex items-center justify-between" style={{ color: c.textDim }}>
              <span>Gift card</span><span>-{formatMoney(result.gift_card_amount)}</span>
            </div>
          )}
          {Number(result.points_amount) > 0 && (
            <div className="font-body text-sm flex items-center justify-between" style={{ color: c.textDim }}><span>Points</span><span>-{formatMoney(result.points_amount)}</span></div>
          )}
          {Number(result.credit_amount) > 0 && (
            <div className="font-body text-sm flex items-center justify-between" style={{ color: c.textDim }}><span>Store credit</span><span>-{formatMoney(result.credit_amount)}</span></div>
          )}
          <div className="flex items-center justify-between mt-2 pt-2 border-t" style={{ borderColor: c.border }}>
            <span className="font-body text-sm font-semibold">Total</span>
            <span className="font-mono text-base font-bold">{formatMoney(Number(result.subtotal) - Number(result.discount_amount || 0) + Number(result.delivery_fee || 0) - Number(result.gift_card_amount || 0) - Number(result.credit_amount || 0) - Number(result.points_amount || 0))}</span>
          </div>
          {result.delivery_method && (
            <div className="font-body text-xs mt-3" style={{ color: c.textDim }}>
              {DELIVERY_LABELS[result.delivery_method]}{result.delivery_point ? `: ${result.delivery_point}` : ""}
            </div>
          )}
          <TrackingBox courier={result.courier_name} number={result.tracking_number} c={c} />
          <div className="flex items-center gap-1.5 mt-3 flex-wrap">
            <DocButtons status={result.status} c={c}
              onOpen={(kind) => setDoc({ order: normalizeOrder(result, paidAtFromHistory(result.history)), kind })} />
          </div>
          <ReturnStatus ret={result.return_request} c={c} />
          {RETURNABLE_STATUSES.includes(result.status) && !returnIsOpen(result.return_request) && result.return_request?.status !== "refunded" && (
            <RequestReturn orderNumber={result.order_number} contact={contact} onDone={() => find()} c={c} />
          )}
          {(result.history || []).length > 0 && (
            <ol className="mt-4 space-y-1.5">
              {result.history.map((h, i) => (
                <li key={i} className="flex items-center justify-between font-body text-xs" style={{ color: c.textDim }}>
                  <span>{(STATUS_META[h.status]?.label) || h.status}</span>
                  <span style={{ color: c.textFaint }}>{new Date(h.at).toLocaleString()}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {doc && <OrderDocument order={doc.order} kind={doc.kind} business={business} eftDetails={eftDetails} onClose={() => setDoc(null)} />}
    </div>
  );
}

function MyOrders({ orders, business, eftDetails, onChanged, onBuyAgain, c }) {
  const [doc, setDoc] = useState(null);
  if (orders === null) return <Spinner c={c} />;
  const openDoc = async (o, kind) => {
    const paidAt = kind === "receipt" ? await fetchPaidAt(o.id) : null;
    setDoc({ order: normalizeOrder(o, paidAt), kind });
  };
  return (
    <div>
      <div className="flex items-center gap-2 mb-5">
        <ClipboardList size={20} style={{ color: SHOP_GOLD }} />
        <h1 className="text-2xl font-extrabold uppercase tracking-tight leading-none">My orders</h1>
      </div>
      {orders.length === 0 ? (
        <div className="border border-dashed rounded-xl p-8 text-center font-body" style={{ borderColor: c.borderStrong, color: c.textDim }}>No orders yet.</div>
      ) : (
        <div className="space-y-2.5">
          {orders.map((o) => (
            <div key={o.id} className="rounded-xl p-3 border" style={{ background: c.surface, borderColor: c.border }}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-body text-xs" style={{ color: c.textFaint }}><span className="font-mono font-bold" style={{ color: c.text }}>{o.order_number}</span> · {new Date(o.created_at).toLocaleDateString()}</span>
                <StatusBadge status={o.status} c={c} />
              </div>
              <div className="mb-2"><OrderProgress order={o} c={c} /></div>
              {(o.shop_order_items || []).map((it) => (
                <div key={it.id} className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}>
                  <span>{it.qty}x {it.product_name}{it.personalisation && <span className="block" style={{ color: c.text }} data-testid="item-personalisation"><b>Personalised:</b> {it.personalisation}</span>}</span>
                  <span>{formatMoney(it.qty * it.unit_price)}</span>
                </div>
              ))}
              {Number(o.delivery_fee) > 0 && (
                <div className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}><span>Delivery</span><span>{formatMoney(o.delivery_fee)}</span></div>
              )}
              {Number(o.gift_card_amount) > 0 && (
                <div className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}><span>Gift card</span><span>-{formatMoney(o.gift_card_amount)}</span></div>
              )}
              {Number(o.points_amount) > 0 && (
                <div className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}><span>Points</span><span>-{formatMoney(o.points_amount)}</span></div>
              )}
              {Number(o.credit_amount) > 0 && (
                <div className="font-body text-xs flex items-center justify-between" style={{ color: c.textDim }}><span>Store credit</span><span>-{formatMoney(o.credit_amount)}</span></div>
              )}
              <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t" style={{ borderColor: c.border }}>
                <span className="font-body text-xs font-semibold">Total</span>
                <span className="font-mono text-sm font-bold">{formatMoney(Number(o.subtotal) - Number(o.discount_amount || 0) + Number(o.delivery_fee || 0) - Number(o.gift_card_amount || 0) - Number(o.credit_amount || 0) - Number(o.points_amount || 0))}</span>
              </div>
              {o.delivery_method && <div className="font-body text-xs mt-1.5" style={{ color: c.textFaint }}>{deliverySummary(o)}</div>}
              <TrackingBox courier={o.courier_name} number={o.tracking_number} c={c} />
              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                <DocButtons status={o.status} onOpen={(kind) => openDoc(o, kind)} c={c} />
                {onBuyAgain && (o.shop_order_items || []).some((it) => it.product_id) && (
                  <button onClick={() => onBuyAgain(o)} data-testid="buy-again" className="font-body text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5" style={{ background: c.surfaceHover, color: c.text }}><ShoppingCart size={12} /> Buy again</button>
                )}
              </div>
              <ReturnStatus ret={latestReturn(o.shop_return_requests)} c={c} />
              {RETURNABLE_STATUSES.includes(o.status) && (!latestReturn(o.shop_return_requests) || latestReturn(o.shop_return_requests).status === "rejected") && (
                <RequestReturn orderNumber={o.order_number} contact={o.buyer_email || o.contact_phone || ""} onDone={() => onChanged && onChanged()} c={c} />
              )}
            </div>
          ))}
        </div>
      )}
      {doc && <OrderDocument order={doc.order} kind={doc.kind} business={business} eftDetails={eftDetails} onClose={() => setDoc(null)} />}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// ADMIN — PRODUCTS
// ════════════════════════════════════════════════════════════════════
