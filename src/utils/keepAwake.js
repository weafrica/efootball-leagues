// Keep long work (photo uploads, saving products) going when the phone would
// otherwise stop it:
//  - holds a screen wake lock so the screen doesn't lock mid-upload, and takes
//    it again if the app is switched away from and back to;
//  - asks the browser before the page is closed or reloaded while work is
//    still running;
//  - fires "wa:resume-work" the moment the app is visible / back online so
//    waiting retries don't sit out their timers.
// holdAwake() returns a release function; holds stack, so nested work is fine.
let holds = 0;
let lock = null;
let wired = false;
// A browser lock held for as long as work is running. Chrome does not freeze a
// page that is holding one, so an upload carries on after the person switches
// to another app (it is only a request not to pause us; the phone can still
// stop an app if it badly needs the memory or the battery).
let busyLock = null;

function takeBusyLock() {
  try {
    if (busyLock || !navigator.locks?.request) return;
    let letGo;
    const held = new Promise((resolve) => { letGo = resolve; });
    busyLock = letGo;
    navigator.locks.request("wa-background-work", () => held).catch(() => { busyLock = null; });
  } catch { busyLock = null; /* not supported — carry on without it */ }
}
function dropBusyLock() {
  if (busyLock) { try { busyLock(); } catch { /* ignore */ } busyLock = null; }
}

// Tells the person a save finished (or needs them) when they are in another
// app. Only if they have already allowed notifications; this never asks.
export async function notifyIfAway(title, body) {
  try {
    if (typeof document === "undefined" || document.visibilityState === "visible") return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker?.ready;
    await reg?.showNotification(title, { body, tag: "wa-shop-save", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png" });
  } catch { /* notifications unavailable — fine */ }
}

async function acquire() {
  try {
    if (holds > 0 && !lock && document.visibilityState === "visible" && navigator.wakeLock?.request) {
      lock = await navigator.wakeLock.request("screen");
      lock.addEventListener?.("release", () => { lock = null; });
    }
  } catch { lock = null; /* denied (battery saver etc.) — carry on without it */ }
}
function onVisible() {
  if (document.visibilityState !== "visible") return;
  acquire();
  if (holds > 0) window.dispatchEvent(new Event("wa:resume-work"));
}
function onOnline() { if (holds > 0) window.dispatchEvent(new Event("wa:resume-work")); }
function beforeUnload(e) {
  if (holds > 0) { e.preventDefault(); e.returnValue = ""; }
}
function wire() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);
  window.addEventListener("beforeunload", beforeUnload);
}

export function holdAwake() {
  wire();
  holds += 1;
  acquire();
  takeBusyLock();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
    if (holds === 0) dropBusyLock();
    if (holds === 0 && lock) { try { lock.release(); } catch { /* already released */ } lock = null; }
  };
}
