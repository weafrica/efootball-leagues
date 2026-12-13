// Lets the shop survive a page refresh.
//
// The shop is opened from inside the front page / app without changing the
// web address, so a refresh used to start again from the front page. While the
// shop is open we leave a small note for this browser tab, and when the page
// reloads a moment later we read it and put the person straight back in the
// shop. Closing the app and opening it again later still starts at the front
// page: the note only counts if the page was left a few seconds ago AND the
// browser says this load is a refresh.
const OPEN_KEY = "wa_shop_open";
const LEFT_KEY = "wa_shop_left";
const REFRESH_WINDOW_MS = 20000;

export function markShopOpen(on) {
  try { sessionStorage.setItem(OPEN_KEY, on ? "1" : "0"); } catch (e) { /* storage unavailable */ }
}

function wasRefreshedInShop() {
  try {
    if (sessionStorage.getItem(OPEN_KEY) !== "1") return false;
    const nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
    const reloaded = nav ? nav.type === "reload" : (performance.navigation && performance.navigation.type === 1);
    if (!reloaded) return false;
    return Date.now() - Number(sessionStorage.getItem(LEFT_KEY) || 0) < REFRESH_WINDOW_MS;
  } catch (e) { return false; }
}

// Worked out once, at start-up, before anything has a chance to change the note.
export const RESUME_SHOP = typeof window !== "undefined" && wasRefreshedInShop();

if (typeof window !== "undefined") {
  const stamp = () => {
    try { if (sessionStorage.getItem(OPEN_KEY) === "1") sessionStorage.setItem(LEFT_KEY, String(Date.now())); } catch (e) { /* ignore */ }
  };
  window.addEventListener("pagehide", stamp);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") stamp(); });
}
