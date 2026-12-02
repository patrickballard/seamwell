import fs from "node:fs";
import { worktreeDiff } from "@/lib/git";
import { error, guard, json } from "@/lib/http";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The thread's changes. `scope` picks what they're measured against:
 * - `thread` (default): the thread's starting commit
 * - `last`: the checkpoint before the latest turn
 * - `uncommitted`: HEAD
 * - `turn` with `seq`: what one turn changed, from its checkpoint to the next one (or to now)
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return json({ patch: "", files: [], removed: true });

  const q = new URL(req.url).searchParams;
  const scope = q.get("scope") ?? "thread";
  const cps = t.checkpoints ?? [];
  let base = t.baseRef;
  let to: string | undefined;
  if (scope === "last") {
    if (!cps.length) return error(404, "There are no turns with a checkpoint yet.");
    base = cps[cps.length - 1].commit;
  } else if (scope === "uncommitted") {
    base = "HEAD";
  } else if (scope === "turn") {
    const i = cps.findIndex((c) => c.seq === Number(q.get("seq")));
    if (i === -1) return error(404, "There's no checkpoint for that turn.");
    base = cps[i].commit;
    to = cps[i + 1]?.commit;
  } else if (scope !== "thread") {
    return error(400, "Unknown scope.");
  }
  try {
    return json(await worktreeDiff(t.worktreePath, base, to));
  } catch (e) {
    return error(500, e instanceof Error ? e.message : "git diff failed.");
  }
}
