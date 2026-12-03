import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ATTACHMENT_ID, IMAGE_TYPES, MAX_IMAGE_BYTES, checkBatch, sniffImage } from "./attachment-rules";
import { DATA_DIR, renameRetry } from "./store";
import type { Attachment } from "./types";

/**
 * Images live under DATA_DIR/attachments, never in the worktree, so they can't be committed.
 * An upload lands in `_staged/` first (the thread may not exist yet) and moves to the thread's own
 * folder when the message that carries it is sent or queued.
 */
export const ATTACHMENTS_DIR = path.join(DATA_DIR, "attachments");
const STAGED = path.join(ATTACHMENTS_DIR, "_staged");
const STAGED_TTL_MS = 24 * 3600_000;

export class AttachmentError extends Error {}

function fileName(a: Pick<Attachment, "id" | "type">) {
  return `${a.id}.${IMAGE_TYPES[a.type]}`;
}

/** Where a thread's attachment is stored. */
export function attachmentPath(threadId: string, a: Pick<Attachment, "id" | "type">) {
  return path.join(ATTACHMENTS_DIR, threadId, fileName(a));
}

/** A display name with no path and no control characters. */
export function cleanName(name: unknown): string {
  const base = typeof name === "string" ? name.split(/[\\/]/).pop() ?? "" : "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || "image";
}

/** Validates an uploaded image by its bytes and stores it in the staging folder. */
export function stageImage(bytes: Uint8Array, name: unknown): Attachment {
  if (bytes.length === 0) throw new AttachmentError("That file is empty.");
  if (bytes.length > MAX_IMAGE_BYTES) throw new AttachmentError(`Images can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  const type = sniffImage(bytes);
  if (!type) throw new AttachmentError("Only PNG, JPEG, GIF and WebP images can be attached.");
  sweepStaged();
  const a: Attachment = { id: randomBytes(8).toString("hex"), name: cleanName(name), type, size: bytes.length };
  fs.mkdirSync(STAGED, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(STAGED, fileName(a)), bytes, { mode: 0o600 });
  return a;
}

/** Removes staged uploads nobody sent within a day. */
function sweepStaged(now = Date.now()) {
  try {
    for (const f of fs.readdirSync(STAGED)) {
      const p = path.join(STAGED, f);
      if (now - fs.statSync(p).mtimeMs > STAGED_TTL_MS) fs.rmSync(p, { force: true, maxRetries: 5 });
    }
  } catch {}
}

/**
 * Moves a message's staged images into the thread's folder and returns their records as stored.
 * Accepts images already in the thread's folder (a queued message being sent). Anything the client
 * sent is re-checked: the id format, the type, and the size on disk.
 */
export function claimAttachments(threadId: string, input: unknown): Attachment[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new AttachmentError("Attachments must be a list.");
  const out: Attachment[] = [];
  for (const raw of input) {
    const r = raw as Partial<Attachment>;
    if (!r || typeof r.id !== "string" || !ATTACHMENT_ID.test(r.id) || typeof r.type !== "string" || !IMAGE_TYPES[r.type]) {
      throw new AttachmentError("One of the images isn't valid. Remove it and attach it again.");
    }
    const a = { id: r.id, type: r.type };
    const dest = attachmentPath(threadId, a);
    const staged = path.join(STAGED, fileName(a));
    if (!fs.existsSync(dest)) {
      if (!fs.existsSync(staged)) throw new AttachmentError(`${cleanName(r.name)} has expired. Attach it again.`);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      renameRetry(staged, dest);
    }
    out.push({ id: a.id, type: a.type, name: cleanName(r.name), size: fs.statSync(dest).size });
  }
  const problem = checkBatch(out);
  if (problem) throw new AttachmentError(problem);
  return out;
}

/** Absolute paths of a thread's images, for agents that take files (Codex's `--image`). */
export function attachmentPaths(threadId: string, list: Attachment[] = []) {
  return list.map((a) => attachmentPath(threadId, a));
}

/** Removes a thread's attachments, e.g. when a queued message that carried them is deleted. */
export function removeAttachments(threadId: string, list: Attachment[] = []) {
  for (const a of list) fs.rmSync(attachmentPath(threadId, a), { force: true, maxRetries: 5 });
}
