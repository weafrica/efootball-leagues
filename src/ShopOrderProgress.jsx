// Order progress for shoppers: a step bar (Placed → Paid → Packed → Shipped →
// Delivered) plus a tracking box with a copy button and a link that follows the
// parcel on any courier. Used on the Track order screen and in My orders.
import React, { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";

const GOLD = "#D4A017";
const GREEN = "#2D6A4F";

// Which step each status has reached.
const REACHED = { pending_review: 0, whatsapp_sent: 0, paid: 1, packed: 2, shipped: 3, delivered: 4, fulfilled: 4 };
const STOPPED = { rejected: "This order was rejected.", cancelled: "This order was cancelled.", refunded: "This order was refunded." };

// Pure: the steps to show for an order, with which are done and when.
// `history` is the optional [{ status, at }] list from the order lookup.
export function progressSteps(order, history = []) {
  const collection = order?.delivery_method === "collection";
  const all = [
    { key: "placed", label: "Placed", at: order?.created_at || null },
    { key: "paid", label: "Paid" },
    { key: "packed", label: collection ? "Ready" : "Packed" },
    ...(collection ? [] : [{ key: "shipped", label: "Shipped" }]),
    { key: "delivered", label: collection ? "Collected" : "Delivered" },
  ];
  const stopped = STOPPED[order?.status] || null;
  // A cancelled or refunded order still shows how far it got before that.
  const fromHistory = (history || []).reduce((n, h) => Math.max(n, REACHED[h.status] ?? 0), 0);
  let reachedIdx = stopped ? fromHistory : (REACHED[order?.status] ?? 0);
  // Collection has no "shipped" step, so everything after "packed" moves up one.
  const adjust = (idx) => (collection && idx >= 3 ? idx - 1 : idx);
  reachedIdx = Math.min(adjust(reachedIdx), all.length - 1);
  const timeFor = (key) => {
    const statusKey = key === "delivered" ? ["delivered", "fulfilled"] : [key];
    const h = (history || []).find((x) => statusKey.includes(x.status));
    return h?.at || null;
  };
  return {
    stopped,
    steps: all.map((s, i) => ({ ...s, done: i <= reachedIdx && !(stopped && i > reachedIdx), current: !stopped && i === reachedIdx + 1, at: s.at || timeFor(s.key) })),
  };
}

// One page that follows a parcel on most South African and international
// couriers from the tracking number alone, so we never guess a courier's own URL.
export const parcelTrackingUrl = (number) => `https://t.17track.net/en#nums=${encodeURIComponent(String(number || "").trim())}`;

export function OrderProgress({ order, history, c }) {
  const { steps, stopped } = progressSteps(order, history);
  return (
    <div className="mt-3" data-testid="order-progress">
      {stopped && <div className="font-body text-xs mb-2" style={{ color: c.red }}>{stopped}</div>}
      <ol className="flex items-start">
        {steps.map((s, i) => (
          <li key={s.key} className="flex-1 min-w-0 relative flex flex-col items-center text-center" data-step={s.key} data-done={s.done ? "1" : "0"}>
            {i > 0 && <span className="absolute top-3 right-1/2 w-full h-0.5" style={{ background: s.done ? GREEN : c.border }} />}
            <span className="relative z-10 w-6 h-6 rounded-full flex items-center justify-center"
              style={{ background: s.done ? GREEN : c.surface, border: `2px solid ${s.done ? GREEN : s.current ? GOLD : c.border}`, color: "#fff" }}>
              {s.done && <Check size={13} />}
            </span>
            <span className="font-body text-[11px] mt-1 font-semibold" style={{ color: s.done || s.current ? c.text : c.textFaint }}>{s.label}</span>
            {s.at && s.done && <span className="font-body text-[10px]" style={{ color: c.textFaint }}>{new Date(s.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function TrackingBox({ courier, number, c }) {
  const [copied, setCopied] = useState(false);
  if (!number) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(number); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked: the number is selectable */ }
  };
  return (
    <div className="rounded-lg px-3 py-2 mt-3 font-body text-sm" style={{ background: c.bg, border: `1px solid ${c.border}` }} data-testid="tracking-box">
      <span style={{ color: c.textFaint }}>{courier ? `${courier} tracking number` : "Tracking number"}</span>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-mono font-bold select-all mr-auto">{number}</span>
        <button onClick={copy} className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: c.surfaceHover, color: c.text }}>
          {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
        </button>
        <a href={parcelTrackingUrl(number)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: GOLD, color: "#1a1200" }}>
          Track parcel <ExternalLink size={12} />
        </a>
      </div>
    </div>
  );
}
