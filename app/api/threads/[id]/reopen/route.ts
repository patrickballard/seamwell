import fs from "node:fs";
import { board, configFor, DEMO } from "@/lib/board/service";
import { demoHttp } from "@/lib/board/fixtures";
import { liveHttp } from "@/lib/board/util";
import { buildContext } from "@/lib/fix/context";
import { branchTip, restoreWorktree } from "@/lib/git";
import { body, error, guard, json } from "@/lib/http";
import { BusyError, isRunning, startThread, update, view } from "@/lib/runtime";
import { getThread } from "@/lib/store";
import { reopenPrompt } from "@/lib/triage/prompt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Continues a fix thread whose problem came back: checks its branch out again if it was archived,
 * sets the worktree up again if it was rebuilt, clears the verification, and sends the agent a follow-up. Without a `prompt`, the follow-up is
 * built from the signal's current inbox item.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  if (isRunning(t.id)) return error(409, "The agent is still working on this thread.");

  const b = await body<{ prompt?: string; setup?: boolean }>(req);
  let prompt = b.prompt?.trim();
  if (!prompt) {
    const now = Date.now();
    const { snapshots } = await board();
    const item = snapshots
      .flatMap((s) => s.items)
      .find((i) => (t.source?.signal ? i.signal === t.source.signal : i.service === t.source?.service && i.id === t.source?.itemId));
    const pack = item
      ? await buildContext(item.service, item.id, { snapshots, http: DEMO ? demoHttp(now) : liveHttp, configFor, now, demo: DEMO }).catch(() => undefined)
      : undefined;
    prompt = reopenPrompt(t.verify?.reason, pack?.prompt);
  }

  // An archived thread's worktree was removed; checking it out again gives a bare tree that needs setting up.
  const restored = !fs.existsSync(t.worktreePath);
  if (restored) {
    try {
      await restoreWorktree(t.repoPath, t.worktreePath, t.branch);
    } catch (e) {
      return error(409, e instanceof Error ? e.message : "Couldn't check the thread's branch out again.");
    }
  }
  // The branch may already be merged: only a merge of newer work should start watching again.
  const tip = (await branchTip(t.repoPath, t.branch)) ?? undefined;
  // A merged or closed PR is finished: drop it so the new work can go up as a new pull request.
  const pr = t.pr?.state === "open" ? t.pr : undefined;
  const reopened = update(t.id, { archived: false, verify: undefined, watchedTip: tip, pr }) ?? t;
  try {
    startThread(reopened, prompt, new URL(req.url).origin, restored && b.setup !== false);
  } catch (e) {
    if (e instanceof BusyError) return error(409, e.message);
    throw e;
  }
  return json(view(reopened));
}
