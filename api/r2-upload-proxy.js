// (Also handles the piecewise upload, a JSON POST with an "action": see handlePieces
// below. It lives in this file because the Vercel Hobby plan allows only 12 functions.)
// Fallback for api/r2-upload.js. When the browser can't PUT straight to the
// R2 presigned URL (CORS not set on the bucket, a blocking network or
// extension, flaky mobile data: all show up as "Failed to fetch"), the client
// sends the same file here instead, same-origin, and this route puts it into
// R2 server-side. Photos are compressed before upload, so they fit within
// Vercel's ~4.5MB request limit; larger files get a clear error.
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";

export const config = { api: { bodyParser: false } };

const ALLOWED_PREFIXES = ["avatars/", "league-photos/", "comment-photos/", "shop-photos/", "comment-voice-notes/", "result-proofs/", "team-sale-photos/"];
const IMAGE_PREFIXES = new Set(["avatars/", "league-photos/", "comment-photos/", "shop-photos/", "result-proofs/", "team-sale-photos/"]);
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const AUDIO_TYPES = new Set(["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg"]);
const MAX_BYTES = 4 * 1024 * 1024;

const r2 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED",
});

const MAX_CHUNK_BYTES = 96 * 1024;
const MAX_CHUNKS = 160; // ~15MB at the client's 96KB-or-smaller pieces
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9-]{16,48}$/;


const key = (id, i) => `_tmp/${id}/${i}`;

async function bodyToBuffer(body) {
  const parts = [];
  for await (const p of body) parts.push(p);
  return Buffer.concat(parts);
}

async function readBody(req, max = MAX_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) { const e = new Error("That photo is too large. Pick a smaller one and try again."); e.status = 413; throw e; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handlePieces(req, res, raw) {
  try {
    let b;
    try { b = JSON.parse(raw.toString("utf8") || "{}"); } catch { res.status(400).json({ error: "Bad JSON" }); return; }
    if (!ID_RE.test(b.id || "")) { res.status(400).json({ error: "Bad upload id" }); return; }
    if (b.action === "chunk") {
      const i = Number(b.i);
      if (!Number.isInteger(i) || i < 0 || i >= MAX_CHUNKS || typeof b.data !== "string") { res.status(400).json({ error: "Bad chunk" }); return; }
      const buf = Buffer.from(b.data, "base64");
      if (!buf.length || buf.length > MAX_CHUNK_BYTES) { res.status(400).json({ error: "Bad chunk size" }); return; }
      await r2.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key(b.id, i), ContentType: "application/octet-stream", Body: buf }));
      res.status(200).json({ ok: true });
      return;
    }
    if (b.action === "finish") {
      const n = Number(b.n);
      const pathname = String(b.pathname || "");
      const contentType = String(b.contentType || "");
      const prefix = ALLOWED_PREFIXES.find((p) => pathname.startsWith(p));
      if (!prefix || pathname.includes("..")) { res.status(400).json({ error: "Upload path not allowed" }); return; }
      if (!(IMAGE_PREFIXES.has(prefix) ? IMAGE_TYPES : AUDIO_TYPES).has(contentType)) { res.status(400).json({ error: "Content type not allowed for this upload" }); return; }
      if (!Number.isInteger(n) || n < 1 || n > MAX_CHUNKS) { res.status(400).json({ error: "Bad chunk count" }); return; }
      if (!process.env.R2_PUBLIC_BASE_URL) { res.status(500).json({ error: "R2_PUBLIC_BASE_URL is not set" }); return; }
      const bufs = [];
      let total = 0;
      for (let i = 0; i < n; i++) {
        let got;
        try { got = await r2.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key(b.id, i) })); }
        catch { res.status(409).json({ error: `Piece ${i + 1} of ${n} is missing — try again`, missing: i }); return; }
        const buf = await bodyToBuffer(got.Body);
        total += buf.length;
        if (total > MAX_TOTAL_BYTES) { res.status(413).json({ error: "That file is too large." }); return; }
        bufs.push(buf);
      }
      await r2.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: pathname, ContentType: contentType, Body: Buffer.concat(bufs) }));
      try {
        await r2.send(new DeleteObjectsCommand({ Bucket: process.env.R2_BUCKET_NAME, Delete: { Objects: Array.from({ length: n }, (_, i) => ({ Key: key(b.id, i) })), Quiet: true } }));
      } catch { /* leftovers are harmless; an R2 lifecycle rule can sweep _tmp/ */ }
      res.status(200).json({ publicUrl: `${process.env.R2_PUBLIC_BASE_URL}/${pathname}` });
      return;
    }
    res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Upload failed" });
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed" }); return; }
  if ((req.headers["content-type"] || "").startsWith("application/json")) {
    let raw;
    try { raw = await readBody(req, 200 * 1024); } catch (e) { res.status(e.status || 400).json({ error: e.message }); return; }
    return handlePieces(req, res, raw);
  }
  try {
    const url = new URL(req.url, "http://x");
    const pathname = url.searchParams.get("pathname") || "";
    const contentType = url.searchParams.get("contentType") || "";
    const prefix = ALLOWED_PREFIXES.find((p) => pathname.startsWith(p));
    if (!prefix || pathname.includes("..")) { res.status(400).json({ error: "Upload path not allowed" }); return; }
    if (!(IMAGE_PREFIXES.has(prefix) ? IMAGE_TYPES : AUDIO_TYPES).has(contentType)) { res.status(400).json({ error: "Content type not allowed for this upload" }); return; }
    if (!process.env.R2_PUBLIC_BASE_URL) { res.status(500).json({ error: "R2_PUBLIC_BASE_URL is not set" }); return; }
    const body = await readBody(req);
    if (!body.length) { res.status(400).json({ error: "Empty file" }); return; }
    await r2.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: pathname, ContentType: contentType, Body: body }));
    res.status(200).json({ publicUrl: `${process.env.R2_PUBLIC_BASE_URL}/${pathname}` });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Upload failed" });
  }
}
