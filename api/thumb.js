// Small, fast copies of shop photos for lists and grids.
//
// The full-size product photo (up to 1000px) was being downloaded for every
// card in the shop, which is most of what makes the shop feel slow on a phone.
// This route fetches the original, shrinks it to the width asked for, and
// returns a WebP. Vercel's edge keeps each result (s-maxage, immutable), so a
// given photo is only ever resized once.
//
// Only photos from our own storage can be resized (host allow-list below), so
// this can't be used as a general-purpose proxy. If anything goes wrong the
// client just falls back to the original image (see src/ShopThumb.jsx).
import sharp from "sharp";

const ALLOWED_WIDTHS = [160, 240, 320, 480, 640, 800];
const MAX_SOURCE_BYTES = 12 * 1024 * 1024;

function allowedHosts() {
  const hosts = new Set();
  for (const v of [process.env.R2_PUBLIC_BASE_URL, process.env.VITE_SUPABASE_URL]) {
    try { if (v) hosts.add(new URL(v).host); } catch { /* ignore a malformed env value */ }
  }
  return hosts;
}
const hostOk = (host) => allowedHosts().has(host) || host.endsWith(".public.blob.vercel-storage.com");

export default async function handler(req, res) {
  try {
    const raw = Array.isArray(req.query.url) ? req.query.url[0] : req.query.url;
    const wanted = parseInt(req.query.w, 10) || 480;
    const width = ALLOWED_WIDTHS.find((w) => w >= wanted) || ALLOWED_WIDTHS[ALLOWED_WIDTHS.length - 1];
    let src;
    try { src = new URL(raw); } catch { res.status(400).send("Bad url"); return; }
    if (src.protocol !== "https:" || !hostOk(src.host)) { res.status(400).send("Host not allowed"); return; }

    const upstream = await fetch(src.toString(), { redirect: "error" });
    if (!upstream.ok) { res.status(upstream.status === 404 ? 404 : 502).send("Upstream error"); return; }
    const type = upstream.headers.get("content-type") || "";
    if (!type.startsWith("image/")) { res.status(400).send("Not an image"); return; }
    const len = Number(upstream.headers.get("content-length") || 0);
    if (len > MAX_SOURCE_BYTES) { res.status(413).send("Image too large"); return; }
    const input = Buffer.from(await upstream.arrayBuffer());
    if (input.length > MAX_SOURCE_BYTES) { res.status(413).send("Image too large"); return; }

    const out = await sharp(input).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
    res.setHeader("Content-Type", "image/webp");
    // The source file names are unique (timestamped), so a URL's content never changes.
    res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
    res.status(200).send(out);
  } catch {
    res.status(502).send("Resize failed");
  }
}
