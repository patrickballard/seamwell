import fs from "node:fs";
import { deleteCheckpoints } from "@/lib/checkpoints";
import { removeMcpConfig } from "@/lib/fix/mcp";
import { removeWorktree, snapshotWorktree } from "@/lib/git";
import { error, guard, json } from "@/lib/http";
import { isRunning, update, view } from "@/lib/runtime";
import { getEvents, getThread } from "@/lib/store";
import { startWatching } from "@/lib/triage/verify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  return json({ thread: view(t), events: getEvents(t.id) });
}

/**
 * Archives the thread: stops the agent, commits any uncommitted work to the thread's branch,
 * then removes the worktree. The branch, and so the work, stays in the repo. A fix thread then
 * moves to Watching until its signal clears or comes back.
 */
export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  if (isRunning(t.id)) return error(409, "Stop the agent before archiving this thread.");

  let snapshot = false;
  if (fs.existsSync(t.worktreePath)) {
    try {
      snapshot = await snapshotWorktree(t.worktreePath, `Seamwell: ${t.title}\n\nThread ${t.id}, ${t.agent}.`);
    } catch (e) {
      // Never remove a worktree whose work we couldn't save.
      return error(500, `Couldn't commit the thread's work, so the worktree was kept. ${e instanceof Error ? e.message : ""}`);
    }
    try {
      await removeWorktree(t.repoPath, t.worktreePath);
    } catch (e) {
      return error(500, `Work is committed on ${t.branch}, but the worktree couldn't be removed. ${e instanceof Error ? e.message : ""}`);
    }
  }
  removeMcpConfig(t.id);
  // Checkpoints only make sense with the worktree: drop their refs (the work itself is on the branch).
  try {
    deleteCheckpoints(t.repoPath, t.id);
  } catch {}
  if (t.checkpoints || t.restore || t.watch) update(t.id, { checkpoints: undefined, restore: undefined, watch: t.watch && { ...t.watch, on: false, busy: undefined } });
  // A thread started from an inbox item is now watched: each board refresh checks whether the problem cleared.
  update(t.id, { archived: true, mcpToken: undefined, verify: t.verify ?? startWatching(t, "archived", Date.now()) });
  return json({ ok: true, branch: t.branch, snapshot });
}
