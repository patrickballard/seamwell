import fs from "node:fs";
import { restoreCheckpoint } from "@/lib/checkpoints";
import { body, error, guard, json } from "@/lib/http";
import { isRunning, record, update, view } from "@/lib/runtime";
import { getEvents, getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

/**
 * Restores the worktree's files to the checkpoint taken before a message (`seq`), or undoes the
 * last restore (`undo`). Either way the current state is saved first, so this can itself be undone.
 * Only files change: the branch, HEAD, commits, the conversation and ignored files stay as they are.
 * The UI asks for confirmation first.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  if (isRunning(t.id)) return error(409, "Stop the agent before restoring files.");
  const b = await body<{ seq: number; undo: boolean }>(req);

  let target: string;
  let seq = 0;
  if (b.undo) {
    if (!t.restore) return error(409, "There's no restore to undo.");
    target = t.restore.undo;
  } else {
    const cp = t.checkpoints?.find((c) => c.seq === Number(b.seq));
    if (!cp) return error(404, "There's no checkpoint for that message.");
    target = cp.commit;
    seq = cp.seq;
  }

  let res;
  try {
    res = restoreCheckpoint(t.worktreePath, t.id, target);
  } catch (e) {
    return error(500, `Couldn't restore the files. ${e instanceof Error ? e.message.split("\n")[0] : ""}`);
  }
  const changed = res.written + res.removed;
  const what = !changed
    ? "nothing needed changing"
    : [res.written && `${files(res.written)} written`, res.removed && `${files(res.removed)} removed`].filter(Boolean).join(", ");
  const msg = getEvents(t.id).find((e) => e.seq === seq)?.text?.split("\n")[0].trim() ?? "";
  const quoted = msg.length > 60 ? `${msg.slice(0, 60)}…` : msg;
  const ev = record(t.id, {
    kind: "status",
    text: b.undo
      ? `Undid the restore: ${what}.`
      : `Restored files to before “${quoted}”: ${what}. The conversation wasn't changed.`,
  });
  const next = update(t.id, { restore: { undo: res.undo, seq, eventSeq: ev.seq } });
  return json({ ok: true, ...res, thread: view(next ?? t) });
}
