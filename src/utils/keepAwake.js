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
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
    if (holds === 0 && lock) { try { lock.release(); } catch { /* already released */ } lock = null; }
  };
}
