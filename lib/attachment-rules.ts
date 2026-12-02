// Image attachment rules. Browser-safe: the composer checks files before uploading, and the server
// checks them again (by their bytes, not their name or declared type) before storing them.

/** Per message. */
export const MAX_IMAGES = 10;
/** Per image. The Claude API refuses images over 5 MB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Per message, so one request stays well under the API's request size limit. */
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** For `<input accept>`. */
export const ACCEPT = Object.keys(IMAGE_TYPES).join(",");

/** The image type from the file's first bytes, or null if it isn't a PNG, JPEG, GIF or WebP. */
export function sniffImage(b: Uint8Array): string | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, j) => b[i + j] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return "image/gif";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

function mb(n: number) {
  return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
}

/** Checks one file by what the browser knows about it. Returns a reason it can't be attached, or null. */
export function checkFile(f: { name: string; type: string; size: number }): string | null {
  if (!IMAGE_TYPES[f.type]) return `${f.name} isn't a PNG, JPEG, GIF or WebP image.`;
  if (f.size === 0) return `${f.name} is empty.`;
  if (f.size > MAX_IMAGE_BYTES) return `${f.name} is ${mb(f.size)}. Images can be up to ${mb(MAX_IMAGE_BYTES)}.`;
  return null;
}

/** Checks a message's images together. Returns a reason they can't be sent, or null. */
export function checkBatch(files: { size: number }[]): string | null {
  if (files.length > MAX_IMAGES) return `Attach up to ${MAX_IMAGES} images per message.`;
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_TOTAL_BYTES) return `These images add up to ${mb(total)}. One message can carry up to ${mb(MAX_TOTAL_BYTES)}.`;
  return null;
}

/** Attachment ids are random hex, so they're safe to use in file names. */
export const ATTACHMENT_ID = /^[a-f0-9]{16}$/;
