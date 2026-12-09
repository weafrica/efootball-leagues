// Crash-safe drafts for the product form.
//
// While a product is being edited, a copy of the form (including the chosen
// photo files) is kept in this browser's IndexedDB. If a save fails, the page
// is refreshed, the tab is closed or the phone loses signal, the work is still
// here and the shop admin picks it up again. IndexedDB (not localStorage)
// because photos are files. Every call is best-effort: if storage is blocked
// (private mode, full disk) the form simply works as it did before.
const DB_NAME = "wa-shop-drafts";
const STORE = "drafts";

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: "key" }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  try {
    const db = await open();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, mode);
      let result;
      try { const r = fn(tx.objectStore(STORE)); if (r) r.onsuccess = () => { result = r.result; }; } catch { resolve(null); return; }
      tx.oncomplete = () => { db.close(); resolve(result ?? null); };
      tx.onerror = tx.onabort = () => { db.close(); resolve(null); };
    });
  } catch { return null; }
}

export const putDraft = (draft) => run("readwrite", (s) => s.put({ ...draft, savedAt: Date.now() }));
export const getDraft = (key) => run("readonly", (s) => s.get(key));
export const delDraft = (key) => run("readwrite", (s) => s.delete(key));
export async function listDrafts() {
  const all = await run("readonly", (s) => s.getAll());
  return Array.isArray(all) ? all.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)) : [];
}
