// Attachments, the follow-up queue and the spend cap: pure rules first, then the storage behind them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MAX_IMAGE_BYTES, MAX_IMAGES, checkBatch, checkFile, sniffImage } from "./attachment-rules";
import { AttachmentError, ATTACHMENTS_DIR, attachmentPath, claimAttachments, cleanName, stageImage } from "./attachments";
import { QueueError, editQueued, enqueue, removeQueued, shouldDrain, takeNext } from "./queue";
import { budgetForTurn, capLabel, capMessage, capReached, parseCap } from "./spend";
import { DATA_DIR, WORKTREES_DIR } from "./store";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const GIF = new TextEncoder().encode("GIF89a....");
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");

test("Attachments: images are recognised by their bytes, not their name", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(JPEG), "image/jpeg");
  assert.equal(sniffImage(GIF), "image/gif");
  assert.equal(sniffImage(WEBP), "image/webp");
  assert.equal(sniffImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), null, "SVG can carry script");
  assert.equal(sniffImage(new TextEncoder().encode("%PDF-1.7")), null);
  assert.equal(sniffImage(new Uint8Array()), null);
});

test("Attachments: type, size and count limits", () => {
  assert.equal(checkFile({ name: "a.png", type: "image/png", size: 1000 }), null);
  assert.match(checkFile({ name: "a.svg", type: "image/svg+xml", size: 10 })!, /isn't a PNG, JPEG, GIF or WebP/);
  assert.match(checkFile({ name: "doc.pdf", type: "application/pdf", size: 10 })!, /isn't a PNG/);
  assert.match(checkFile({ name: "big.png", type: "image/png", size: MAX_IMAGE_BYTES + 1 })!, /up to 5 MB/);
  assert.match(checkFile({ name: "e.png", type: "image/png", size: 0 })!, /empty/);
  assert.equal(checkBatch(Array.from({ length: MAX_IMAGES }, () => ({ size: 1 }))), null);
  assert.match(checkBatch(Array.from({ length: MAX_IMAGES + 1 }, () => ({ size: 1 })))!, /up to 10 images/);
  assert.match(checkBatch(Array.from({ length: 5 }, () => ({ size: MAX_IMAGE_BYTES })))!, /up to 20 MB/);
});

test("Attachments: staged outside the worktrees, then moved into the thread's own folder", () => {
  const dir = path.resolve(ATTACHMENTS_DIR);
  assert.ok(dir.startsWith(path.resolve(DATA_DIR) + path.sep) && !dir.startsWith(path.resolve(WORKTREES_DIR) + path.sep), "never inside a worktree");
  const a = stageImage(PNG, "../../etc/screen shot.png");
  assert.match(a.id, /^[a-f0-9]{16}$/);
  assert.equal(a.type, "image/png");
  assert.equal(a.name, "screen shot.png", "path parts are dropped");
  const [claimed] = claimAttachments("thr1", [{ ...a, size: 1 }]);
  assert.equal(claimed.size, PNG.length, "size is read from disk, not trusted from the client");
  const p = attachmentPath("thr1", claimed);
  assert.equal(path.dirname(p), path.join(ATTACHMENTS_DIR, "thr1"));
  assert.ok(fs.existsSync(p));
  // Windows has no Unix file modes (the data folder is locked with icacls instead).
  if (process.platform !== "win32") assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  // Claiming again (a queued message being sent) finds it in place.
  assert.equal(claimAttachments("thr1", [claimed]).length, 1);
});

test("Attachments: refuses non-images, oversize files, forged ids and expired uploads", () => {
  assert.throws(() => stageImage(new TextEncoder().encode("hello"), "a.png"), AttachmentError);
  assert.throws(() => stageImage(new Uint8Array(MAX_IMAGE_BYTES + 1), "a.png"), /up to 5 MB/);
  assert.throws(() => stageImage(new Uint8Array(), "a.png"), /empty/);
  assert.throws(() => claimAttachments("thr2", [{ id: "../../x", type: "image/png", name: "x", size: 1 }]), AttachmentError);
  assert.throws(() => claimAttachments("thr2", [{ id: "0123456789abcdef", type: "image/svg+xml", name: "x", size: 1 }]), AttachmentError);
  assert.throws(() => claimAttachments("thr2", [{ id: "0123456789abcdef", type: "image/png", name: "x", size: 1 }]), /expired/);
  assert.throws(() => claimAttachments("thr2", "nope"), AttachmentError);
  assert.deepEqual(claimAttachments("thr2", undefined), []);
  const many = Array.from({ length: MAX_IMAGES + 1 }, () => stageImage(PNG, "p.png"));
  assert.throws(() => claimAttachments("thr2", many), /up to 10 images/);
  assert.equal(cleanName("a\u0000b.png"), "ab.png");
  assert.equal(cleanName(""), "image");
});

test("Queue: add, edit, remove and take in order", () => {
  let q = enqueue([], "  first  ", "a", 1);
  q = enqueue(q, "second", "b", 2, [{ id: "0123456789abcdef", name: "x.png", type: "image/png", size: 3 }]);
  assert.deepEqual(
    q.map((m) => m.text),
    ["first", "second"],
  );
  assert.equal(q[1].attachments?.length, 1);
  q = editQueued(q, "a", "first, edited");
  assert.equal(q[0].text, "first, edited");
  assert.throws(() => editQueued(q, "a", "  "), QueueError);
  assert.throws(() => editQueued(q, "zz", "x"), /already sent or removed/);
  assert.throws(() => enqueue(q, " ", "c", 3), /Write a message/);
  const { next, rest } = takeNext(q);
  assert.equal(next?.id, "a");
  assert.deepEqual(
    rest.map((m) => m.id),
    ["b"],
  );
  const r = removeQueued(q, "b");
  assert.equal(r.removed?.id, "b");
  assert.deepEqual(
    r.queue.map((m) => m.id),
    ["a"],
  );
  assert.equal(removeQueued(q, "nope").removed, undefined);
  assert.equal(takeNext([]).next, undefined);
  let full: ReturnType<typeof enqueue> = [];
  for (let i = 0; i < 20; i++) full = enqueue(full, `m${i}`, `id${i}`, i);
  assert.throws(() => enqueue(full, "one more", "x", 99), /Up to 20/);
});

test("Queue: drains only after a successful turn, never when failed, stopped, capped or archived", () => {
  const queue = enqueue([], "next", "a", 1);
  const base = { queue, status: "idle" as const, archived: false, capped: undefined };
  assert.equal(shouldDrain(base, true), true);
  assert.equal(shouldDrain(base, false), false, "turn failed");
  assert.equal(shouldDrain({ ...base, status: "error" }, true), false);
  assert.equal(shouldDrain({ ...base, status: "stopped" }, true), false);
  assert.equal(shouldDrain({ ...base, capped: { at: 1, interrupted: false } }, true), false);
  assert.equal(shouldDrain({ ...base, archived: true }, true), false);
  assert.equal(shouldDrain({ ...base, queue: [] }, true), false);
});

test("Spend cap: parsing, labels and when it's reached", () => {
  assert.equal(parseCap("5"), 5);
  assert.equal(parseCap("$2.50"), 2.5);
  assert.equal(parseCap(0.002), undefined, "rounds to $0.00, so it's refused, not dropped");
  assert.equal(parseCap("0"), undefined);
  assert.equal(parseCap("0.00"), undefined);
  assert.equal(parseCap(0.01), 0.01);
  assert.equal(parseCap(" 10 "), 10);
  assert.equal(parseCap(7.256), 7.26);
  assert.equal(parseCap(""), null);
  assert.equal(parseCap(null), null);
  for (const bad of ["0", "-1", "abc", "1.234", "5e3", "20000", 0, -2, Infinity]) assert.equal(parseCap(bad), undefined, String(bad));
  assert.equal(capLabel(5), "$5");
  assert.equal(capLabel(2.5), "$2.50");
  assert.equal(capMessage(5), "Stopped at the $5 spend cap");
  assert.equal(capReached(undefined, 100), false, "no cap");
  assert.equal(capReached(5, 4.99), false);
  assert.equal(capReached(5, 5), true);
  assert.equal(capReached(5, 5.2), true);
});

test("Spend cap: each Claude Code run gets what's left of the cap", () => {
  assert.equal(budgetForTurn(undefined, 3), undefined);
  assert.equal(budgetForTurn(5, 0), 5);
  assert.equal(budgetForTurn(5, 1.234), 3.76, "rounded down to the cent");
  assert.equal(budgetForTurn(5, 4.999), 0.01, "never zero or negative");
});
