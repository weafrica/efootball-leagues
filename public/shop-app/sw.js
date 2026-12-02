// Service worker for the standalone shop app (scope: /shop-app/).
//
// Registered from src/shop-main.jsx at /shop-app/sw.js, so its scope is
// /shop-app/ and it is more specific than the main app's /sw.js — pages
// under /shop-app/ are controlled by this one, not the Matchday worker
// (whose offline fallback is the league app's shell).
//
// Deliberately network-first with no precached JS/CSS bundles: deploys are
// frequent and a stale cached bundle would strand people on an old build.
// The only thing kept is the bare shell page, so opening the installed app
// with no connectivity shows the shop's loading screen instead of a browser
// error. Supabase/API requests are never cached (they're cross-origin or
// /api/ and fall straight through to the network).
const CACHE_NAME = "shop-app-shell-v1";
const SHELL_URL = "/shop-app/";
// Build output in /assets/ has a content hash in its file name, so a cached copy
// is never stale: serve it straight from the device and skip the network.
const ASSET_CACHE = "shop-app-assets-v1";
const IMAGE_CACHE = "shop-app-images-v1";
const IMAGE_CACHE_MAX = 120;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.add(SHELL_URL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("shop-app-") && ![CACHE_NAME, ASSET_CACHE, IMAGE_CACHE].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Hashed build files: cache-first.
  if (url.origin === self.location.origin && url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(ASSET_CACHE).then((cache) =>
        cache.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }))
      )
    );
    return;
  }

  // Same-origin pictures (e.g. the /api/image proxy): show the saved copy at once,
  // refresh it in the background, and keep only the most recent few.
  if (url.origin === self.location.origin && req.destination === "image") {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        const refresh = fetch(req).then(async (res) => {
          if (res.ok) {
            await cache.put(req, res.clone());
            const keys = await cache.keys();
            if (keys.length > IMAGE_CACHE_MAX) await Promise.all(keys.slice(0, keys.length - IMAGE_CACHE_MAX).map((k) => cache.delete(k)));
          }
          return res;
        });
        if (hit) { refresh.catch(() => {}); return hit; }
        return refresh;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Only page navigations get the offline fallback; everything else is
  // plain network.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match(SHELL_URL).then((r) => r || Response.error()))
    );
  }
});
