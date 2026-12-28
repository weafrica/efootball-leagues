// Uploads a file straight from the browser to Cloudflare R2 — the
// replacement for uploadToBlob (blobUpload.js) on every NEW upload, now
// that Vercel Blob's Data Transfer quota was the bottleneck (R2 has no
// egress fee). Everything already on Blob keeps being served from there
// unchanged — this only affects uploads made from here on.
//
// Same two-step "ask the server for a token, then upload directly"
// shape as the old Blob flow, just with a presigned S3-style PUT URL
// instead of Blob's own client-upload token (see api/r2-upload.js).
// File bytes still never pass through a Vercel function.
import { logActivity } from "../activityLog";
import { withTimeout } from "./withTimeout";

// Must match api/r2-upload.js's ALLOWED_PREFIXES exactly (minus the
// trailing slash) — this is the client-side half of that allow-list.
// Same bucket names as blobUpload.js's KNOWN_BUCKETS so this is a
// drop-in replacement at every call site — just swap uploadToBlob for
// uploadToR2, same (bucket, path, file, contentType) signature.
const KNOWN_BUCKETS = new Set([
  "avatars",
  "league-photos",
  "comment-photos",
  "shop-photos",
  "comment-voice-notes",
  "result-proofs",
  "team-sale-photos",
]);

// Same rationale as blobUpload.js's UPLOAD_TIMEOUT_MS — see that file's
// header for why 55s (slow-but-real mobile uploads, not just stalled
// ones). Two legs now (mint the URL, then PUT the bytes) share this one
// timeout via withTimeout wrapping the whole thing, not each leg
// separately — minting is near-instant, so in practice the timeout is
// almost entirely budget for the PUT.
const UPLOAD_TIMEOUT_MS = 16 * 60 * 1000; // covers up to MAX_TRIES attempts of ATTEMPT_MS each, plus the pauses between them

const FRIENDLY = "Couldn't upload the photo. Check your connection and try again.";
const DIRECT_TIMEOUT_MS = 40000; // the direct-to-R2 leg: if this network can't reach R2 quickly, stop waiting
const TRY_TIMEOUT_MS = 90000; // asking the server for an upload ticket: quick, so a stalled one fails fast and gets retried
// A photo is given up to five minutes to finish going up (a slow connection is
// not a failed one). Only if it is still not done after that does the app stop
// and try again from the start.
const ATTEMPT_MS = 5 * 60 * 1000;
const MAX_TRIES = 3;

// fetch that gives up after TRY_TIMEOUT_MS instead of hanging on a bad signal.
async function timedFetch(url, opts, ms = TRY_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); } finally { clearTimeout(timer); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// An error worth another go: the request never completed (network/timeout) or
// the server had a hiccup. Validation errors (wrong type, too big) are not.
class RetryableError extends Error {}

// Same-origin fallback: send the bytes to our own server, which puts them in
// R2. Used when the direct browser-to-R2 request fails to even connect.
async function uploadViaServer(pathname, file, contentType, ms = ATTEMPT_MS) {
  let res;
  try {
    res = await timedFetch(`/api/r2-upload-proxy?pathname=${encodeURIComponent(pathname)}&contentType=${encodeURIComponent(contentType)}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
    }, ms);
  } catch (e) { throw new RetryableError(`${FRIENDLY} (server upload: ${e.name === "AbortError" ? "timed out" : e.message})`); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 413) throw new Error("That photo is too large. Pick a smaller one and try again.");
    if (res.status >= 500 || res.status === 429) throw new RetryableError(`${body.error || FRIENDLY} (server ${res.status})`);
    throw new Error(`${body.error || FRIENDLY} (server ${res.status})`);
  }
  return body.publicUrl;
}

// Some networks (certain wifi/ISP/DNS setups) can't reach R2 directly even
// though our own site works. Once the direct route has failed in this tab,
// later uploads go straight through our server instead of waiting again.
let directBlocked = false;

// Photos here are compressed to a few hundred KB, so the most dependable route
// is our own server: one same-origin request (no CORS, no third-party host
// that some wifi/ISP setups block). The direct browser-to-R2 upload is the
// backup, and the main route only for files too big for a server request.
const VIA_SERVER_MAX = 3.5 * 1024 * 1024;

async function attemptUpload(pathname, file, contentType) {
  // One attempt gets ATTEMPT_MS in total, shared by every step below, so a slow
  // first step leaves less time for the next rather than stretching the attempt.
  const t0 = Date.now();
  const left = () => Math.max(30000, ATTEMPT_MS - (Date.now() - t0));
  let serverErr = null;
  if (file.size <= VIA_SERVER_MAX) {
    try { return await uploadViaServer(pathname, file, contentType, left()); }
    catch (e) { if (!(e instanceof RetryableError)) throw e; serverErr = e; /* try the direct route below */ }
  } else if (directBlocked) {
    return uploadViaServer(pathname, file, contentType, left()); // too big for a server request, but direct is blocked: surfaces the clear "too large" error
  }
  let url, publicUrl;
  try {
    const tokenRes = await timedFetch("/api/r2-upload", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pathname, contentType }) });
    if (!tokenRes.ok) {
      const body = await tokenRes.json().catch(() => ({}));
      const err = new Error(body.error || "Couldn't authorize the upload.");
      if (tokenRes.status >= 500 || tokenRes.status === 429) throw new RetryableError(err.message);
      throw err;
    }
    ({ url, publicUrl } = await tokenRes.json());
  } catch (e) {
    if (serverErr) throw serverErr;
    if (e instanceof RetryableError) throw e;
    if (e instanceof TypeError || e.name === "AbortError") throw new RetryableError(`${FRIENDLY} (${e.name === "AbortError" ? "timed out" : e.message})`);
    throw e;
  }
  try {
    // Not blocked, just slow: keep going for whatever is left of this attempt's five minutes.
    const putRes = await timedFetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body: file }, directBlocked ? DIRECT_TIMEOUT_MS : left());
    if (putRes.ok) return publicUrl;
    directBlocked = true;
  } catch (e) { directBlocked = true; /* "Failed to fetch" / timeout: CORS or network */ }
  if (serverErr) throw serverErr; // both routes failed: report the server's error and let the retry loop go again
  return uploadViaServer(pathname, file, contentType, left());
}

// Wait only while the device is offline, instead of burning an attempt on a dead
// connection. Being in the background no longer pauses an upload: it keeps
// going while the person is in another app (see utils/keepAwake.js).
function waitUntilReady(maxMs = 300000) {
  const ready = () => typeof navigator === "undefined" || navigator.onLine !== false;
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    let t;
    const cleanup = () => { clearTimeout(t); window.removeEventListener("online", done); };
    const done = () => { if (!ready()) return; cleanup(); resolve(); };
    t = setTimeout(() => { cleanup(); resolve(); }, maxMs);
    window.addEventListener("online", done);
  });
}
async function uploadToR2Inner(bucket, path, file, contentType) {
  const pathname = `${bucket}/${path}`;
  const resolvedContentType = contentType || file.type || "application/octet-stream";
  let lastErr;
  for (let i = 0; i < MAX_TRIES; i++) {
    try {
      await waitUntilReady();
      return await attemptUpload(pathname, file, resolvedContentType);
    } catch (e) {
      lastErr = e;
      if (!(e instanceof RetryableError)) break;
      if (i < MAX_TRIES - 1) await sleep(800 * (i + 1));
    }
  }
  throw new Error(lastErr?.message || FRIENDLY);
}

export async function uploadToR2(bucket, path, file, contentType) {
  if (!KNOWN_BUCKETS.has(bucket)) {
    throw new Error(`uploadToR2: unknown bucket "${bucket}"`);
  }
  const publicUrl = await withTimeout(
    uploadToR2Inner(bucket, path, file, contentType),
    UPLOAD_TIMEOUT_MS,
    "Upload timed out — check your connection and try again."
  );
  // Same activity log every Blob upload already wrote, so usage
  // reporting doesn't lose visibility just because the backend changed.
  logActivity("blob_upload", {
    bucket,
    bytes: file.size ?? null,
    content_type: contentType || file.type || null,
    backend: "r2",
  });
  return publicUrl;
}
