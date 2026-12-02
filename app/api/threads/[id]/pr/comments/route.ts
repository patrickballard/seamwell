import fs from "node:fs";
import { error, guard, json } from "@/lib/http";
import { PrError } from "@/lib/pr";
import { sendComments } from "@/lib/pr-watch";
import { BusyError, isRunning } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Address comments": sends the PR's review comments the agent hasn't seen as one follow-up turn. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  if (isRunning(t.id)) return error(409, "The agent is still working on this thread.");
  try {
    return json({ ok: true, count: await sendComments(t, new URL(req.url).origin) });
  } catch (e) {
    if (e instanceof BusyError || e instanceof PrError) return error(e instanceof PrError ? e.status : 409, e.message);
    throw e;
  }
}
