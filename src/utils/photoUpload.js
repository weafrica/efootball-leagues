// One way to upload a photo, copied from how league photos, result proofs and
// profile pictures do it (they never fail): shrink the photo, give it a name
// that matches what it really is, then send it with its real type.
//
// On top of that it looks after the cases that used to make product photos
// fail:
//   - a photo with no type (these come back blank when a saved draft is
//     reopened, or from some file pickers) gets its type from the file name;
//   - a format the server won't take (HEIC from some iPhones, for example) is
//     redrawn as a normal JPEG first;
//   - if it still can't be made into a JPEG, PNG, WebP or GIF, the person is
//     told in plain words instead of getting a vague upload error.
import { compressImage } from "./imageCompress";
import { uploadToR2 } from "./r2Upload";

const FILE_ENDING = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const TYPE_FROM_ENDING = { jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif" };

function withKnownType(file) {
  if (file.type) return file;
  const ending = ((file.name || "").split(".").pop() || "").toLowerCase();
  const type = TYPE_FROM_ENDING[ending];
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
}

// How many photos travel at once. Three keeps a phone connection busy without
// choking it; more than that just makes each one slower.
const MAX_AT_ONCE = 3;
let running = 0;
const queue = [];
function limited(job) {
  return new Promise((resolve, reject) => {
    const start = () => {
      running += 1;
      job().then(resolve, reject).finally(() => { running -= 1; const next = queue.shift(); if (next) next(); });
    };
    if (running < MAX_AT_ONCE) start(); else queue.push(start);
  });
}

// Photos already on their way (or finished), keyed by the file itself, so the
// same photo is never sent twice.
const started = new WeakMap();

// Returns the photo's public web address once it is uploaded.
//   bucket: where it goes (the shop uses "shop-photos")
//   options.prefix: text put in front of the file name
//   options.png: keep it a PNG (a photo with its background removed must stay
//     see-through; a JPEG would turn the clear areas black)
async function sendPhoto(bucket, rawFile, options = {}) {
  const { prefix = "", maxDimension = 1000, quality = 0.85, png = false } = options;
  if (!rawFile) throw new Error("No photo was chosen.");
  const original = withKnownType(rawFile);
  let file = await compressImage(original, { maxDimension, quality, mimeType: png ? "image/png" : "image/jpeg" });
  if (!FILE_ENDING[file.type]) {
    file = await compressImage(original, { maxDimension, quality, mimeType: "image/jpeg", force: true });
  }
  if (!FILE_ENDING[file.type]) {
    throw new Error("That photo's format isn't supported. Choose a JPEG or PNG photo, or take a new photo.");
  }
  const path = `${prefix}${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${FILE_ENDING[file.type]}`;
  return uploadToR2(bucket, path, file, file.type);
}

// Start sending a photo the moment it is chosen, while the person is still
// filling in the rest of the form (this is what makes posting feel instant, the
// way Facebook does it). Nothing waits on this call; if it fails, the real
// save simply sends the photo again.
export function preloadPhoto(bucket, rawFile, options = {}) {
  if (!rawFile || started.has(rawFile)) return;
  const job = limited(() => sendPhoto(bucket, rawFile, options));
  job.catch(() => {}); // a failed head start is not an error yet
  started.set(rawFile, job);
}

// Same as before for callers: returns the web address. Uses the head start if
// the photo was already preloaded.
export async function uploadPhoto(bucket, rawFile, options = {}) {
  const early = rawFile && started.get(rawFile);
  if (early) {
    try { return await early; } catch { started.delete(rawFile); /* send it again below */ }
  }
  return limited(() => sendPhoto(bucket, rawFile, options));
}
