import React, { useEffect, useState } from "react";

// Optional "Install We Africa" prompt, shown to every visitor who lands on the
// site (unless the app is already installed). "Not now" hides it for this visit
// only, so it is offered again next time they come back.
const GOLD = "#D4A017";
let deferredPrompt = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

// Registered at import time so the browser event is never missed.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    try { localStorage.setItem("wa_app_installed", "1"); } catch (err) { /* ignore */ }
    notify();
  });
}

function isStandalone() {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  } catch (e) { return false; }
}
function isIos() {
  const ua = window.navigator.userAgent || "";
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes("Mac") && window.navigator.maxTouchPoints > 1);
}
function wasInstalled() {
  try { return localStorage.getItem("wa_app_installed") === "1"; } catch (e) { return false; }
}
function wasDismissed() {
  try { return sessionStorage.getItem("wa_install_dismissed") === "1"; } catch (e) { return false; }
}

export default function InstallPrompt() {
  const [, force] = useState(0);
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(() => wasDismissed());

  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.add(fn);
    const t = setTimeout(() => setReady(true), 2000);
    return () => { listeners.delete(fn); clearTimeout(t); };
  }, []);

  if (hidden || !ready || isStandalone() || wasInstalled()) return null;
  const ios = isIos();
  if (!deferredPrompt && !ios) return null;

  const dismiss = () => {
    try { sessionStorage.setItem("wa_install_dismissed", "1"); } catch (e) { /* ignore */ }
    setHidden(true);
  };
  const install = async () => {
    const p = deferredPrompt;
    if (!p) return;
    deferredPrompt = null;
    try {
      p.prompt();
      const choice = await p.userChoice;
      if (choice && choice.outcome === "accepted") {
        try { localStorage.setItem("wa_app_installed", "1"); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    dismiss();
  };

  return (
    <div role="dialog" aria-label="Install We Africa" data-testid="install-prompt"
      style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 9000, padding: "0 12px calc(12px + env(safe-area-inset-bottom, 0px))", pointerEvents: "none" }}>
      <div style={{ maxWidth: 420, margin: "0 auto", pointerEvents: "auto", background: "#111815", color: "#f3f1ea", border: "1px solid " + GOLD, borderRadius: 18, padding: 14, boxShadow: "0 10px 30px rgba(0,0,0,0.5)", fontFamily: "'Work Sans', sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <img src="/icons/icon-192.png" alt="" width="48" height="48" style={{ borderRadius: 12, flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>Install We Africa</div>
            <div style={{ fontSize: 13, opacity: 0.75, marginTop: 2 }}>
              {ios ? "Tap the Share button, then choose Add to Home Screen." : "Add the app to your home screen for quicker access."}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          {!ios && (
            <button onClick={install} data-testid="install-accept"
              style={{ flex: 1, background: GOLD, color: "#1a1200", fontWeight: 700, fontSize: 14, padding: "10px 0", borderRadius: 999, border: "none" }}>
              Install
            </button>
          )}
          <button onClick={dismiss} data-testid="install-dismiss"
            style={{ flex: ios ? 1 : "0 0 auto", padding: ios ? "10px 0" : "10px 18px", background: "transparent", color: "#f3f1ea", opacity: 0.8, fontSize: 14, borderRadius: 999, border: "1px solid rgba(255,255,255,0.25)" }}>
            {ios ? "Got it" : "Not now"}
          </button>
        </div>
      </div>
    </div>
  );
}