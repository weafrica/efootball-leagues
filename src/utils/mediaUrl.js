// NOTE: uploads for the five public buckets (avatars, league-photos,
// comment-photos, shop-photos, comment-voice-notes) no longer go through
// Supabase Storage or this proxy — see src/utils/blobUpload.js. New
// uploads get a permanent Vercel Blob CDN URL back directly and that gets
// saved straight into the DB, same as this function used to return.
// api/image.js and the buckets it proxies are kept only so any row still
// holding an old direct-Supabase or already-proxied URL keeps rendering
// until the one-time backfill (scripts/backfill-to-blob.mjs) runs — see
// MIGRATION.md.

// For a private-bucket file that's already been signed (e.g. a
// long-lived signed URL that gets posted permanently into a comment). The
// signed URL itself is already the access credential — wrapping it here
// doesn't change who can view it, it just lets Vercel's edge cache hold a
// copy so repeat views of that comment don't re-hit Supabase every time.
// Only ever use this with a URL that's meant to be long-lived/reused, not
// one of the short 120s single-click download links.
export function proxiedSignedUrl(signedUrl) {
  return `/api/private-image?url=${encodeURIComponent(signedUrl)}`;
}

// Supabase project's storage origin, read from Vite's env so this matches
// whatever project this build is actually pointed at — same env var
// api/image.js resolves server-side.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "";

// Buckets api/image.js will actually proxy — must match its ALLOWED_BUCKETS
// list. Kept in sync manually; if a new public bucket is ever added to the
// proxy, add it here too, or old direct-URL rows in that bucket will just
// pass through this function untouched (safe, just not fixed).
const PROXIED_BUCKETS = new Set(["avatars", "league-photos", "comment-photos", "shop-photos", "comment-voice-notes"]);

// Rewrites a direct Supabase Storage public URL — the kind still sitting
// in the database for anything uploaded before this Blob migration, until
// scripts/backfill-to-blob.mjs runs — into the /api/image proxy path, so
// it's at least edge-cached instead of hitting Supabase egress on every
// view in the meantime. Once the backfill runs, every row holds a direct
// Blob URL and this function becomes a no-op passthrough for all of them.
//
// Anything that isn't a recognizable direct public-storage URL for one of
// the proxied buckets — a Blob URL, an already-proxied path, an external
// URL, a signed URL (those live under /object/sign/, not /object/public/),
// or null/undefined — is returned completely unchanged, so this is safe to
// wrap around any image field without first checking what kind of value it
// holds.
export function toProxiedUrl(url) {
  if (!url || !SUPABASE_URL) return url;
  const prefix = `${SUPABASE_URL}/storage/v1/object/public/`;
  if (!url.startsWith(prefix)) return url;
  const rest = url.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash === -1) return url;
  const bucket = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  if (!PROXIED_BUCKETS.has(bucket)) return url;
  return `/api/image?bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`;
}

// Builds a proxied URL straight from a bucket + storage path, for call
// sites that already have those two pieces separately (e.g. right after an
// upload) instead of a full Supabase public URL to parse — same
// /api/image proxy path toProxiedUrl above resolves to, just skipping the
// "parse a full URL apart" step since there's nothing to parse here.
// Buckets outside PROXIED_BUCKETS fall back to a direct Supabase public
// URL so this still resolves to a working link either way.
export function proxiedMediaUrl(bucket, path) {
  if (!path) return null;
  if (!PROXIED_BUCKETS.has(bucket)) {
    return SUPABASE_URL ? `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}` : null;
  }
  return `/api/image?bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`;
}

// A small resized copy of a photo, for grids, strips and cart rows (see
// api/thumb.js). Only for https photos on our own storage; anything else,
// including relative proxy paths, is returned unchanged. Pair with the
// <ShopThumb> component, which falls back to the original if the resize fails.
export function thumbUrl(url, width = 480) {
  if (!url || typeof url !== "string" || !/^https:\/\//i.test(url)) return url;
  return `/api/thumb?w=${width}&url=${encodeURIComponent(url)}`;
}
