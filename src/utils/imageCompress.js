// Client-side image downscale/compress, run right before any Supabase Storage
// upload. Phone cameras and screenshots routinely come in at 3-12MB / 3000px+
// on a side; almost nowhere in this app displays an image bigger than ~1600px,
// and most spots (avatars, thumbnails) show it at well under 200px. Without
// this step we upload — and then re-download, on every single view — full
// camera-resolution files for a 32px circle.
//
// Non-image files (e.g. the PDF option on payment-proof uploads) and image
// types canvas can't safely re-encode (gif, svg) are passed through untouched.
// Any failure here (corrupt file, HEIC canvas can't decode, etc.) falls back
// to the original file rather than blocking the upload — this is an
// optimization, never a requirement.
//
// Usage: const smaller = await compressImage(file, { maxDimension: 1600 });
//        then upload `smaller` exactly where you used to upload `file`.
export async function compressImage(file, opts = {}) {
  const { maxDimension = 1600, quality = 0.82, mimeType = "image/jpeg", force = false } = opts;
  // force: redraw the photo even when that does not make it smaller (used to
  // turn a format the server will not take, such as HEIC, into a normal JPEG).

  if (!file || !file.type || !file.type.startsWith("image/")) return file;
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;

  // Fast route first (decodes and shrinks without freezing the screen); the
  // older route below is the fallback for browsers that can't do it.
  const quick = await fastCompress(file, { maxDimension, quality, mimeType, force });
  if (quick !== undefined) return quick;

  try {
    const img = await loadImage(file);
    const { width, height } = img;
    if (!width || !height) return file;

    const scale = Math.min(1, maxDimension / Math.max(width, height));

    // Already small on disk and no resize needed — re-encoding would only
    // cost quality for no size win, so skip it.
    if (!force && scale === 1 && file.size <= 400 * 1024) return file;

    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // canvas.toBlob's callback is known to sometimes never fire on mobile
    // WebViews/installed PWAs (low memory, or the tab having just come back
    // from being backgrounded for the native camera picker) — reported as
    // results uploading fine on desktop web but the app "just spinning"
    // forever on the installed app. There's no native reject path for that
    // silence, so race it against a timeout.
    let blob = await Promise.race([
      new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality)),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);

    // toBlob stalled (the WebView case above) — try toDataURL instead. It's
    // synchronous, so it doesn't share toBlob's async-callback stall issue,
    // and it still gets us a compressed image. Without this, a stalled
    // compression used to fall straight through to uploading the original,
    // full-resolution camera file (often several MB), which then blew past
    // uploadToBlob's own timeout on a slow mobile connection — turning one
    // stall into two: "just spinning", then "Upload timed out" a minute
    // later. This keeps the upload small even when toBlob won't cooperate.
    if (!blob) {
      try {
        const dataUrl = canvas.toDataURL(mimeType, quality);
        const res = await fetch(dataUrl);
        blob = await res.blob();
      } catch (e) {
        // toDataURL/fetch failed too — fall through to the original-file
        // fallback below, same as any other failure in this function.
      }
    }

    if (!blob || (!force && blob.size >= file.size)) return file; // no win, or both paths failed — keep original

    const newName = file.name.replace(/\.[^.]+$/, "") + (mimeType === "image/png" ? ".png" : ".jpg");
    return new File([blob], newName, { type: mimeType, lastModified: Date.now() });
  } catch (e) {
    return file;
  }
}

// Returns the finished file, or undefined when this browser can't use the fast
// route (the caller then uses the older one). Never throws and never hangs.
async function fastCompress(file, { maxDimension, quality, mimeType, force }) {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return undefined;
  const work = (async () => {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { return undefined; }
    try {
      const { width, height } = bmp;
      if (!width || !height) return undefined;
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      if (!force && scale === 1 && file.size <= 400 * 1024) return file;
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
      const blob = await canvas.convertToBlob({ type: mimeType, quality });
      if (!blob || blob.type !== mimeType) return undefined; // browser gave a different format: use the older route
      if (!force && blob.size >= file.size) return file;
      const newName = file.name.replace(/\.[^.]+$/, "") + (mimeType === "image/png" ? ".png" : ".jpg");
      return new File([blob], newName, { type: mimeType, lastModified: Date.now() });
    } catch { return undefined; } finally { try { bmp.close(); } catch { /* ignore */ } }
  })();
  return Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(undefined), 10000))]);
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    setTimeout(() => { URL.revokeObjectURL(url); reject(new Error("image load timed out")); }, 20000);
    img.src = url;
  });
}
