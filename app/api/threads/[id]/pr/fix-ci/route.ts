import fs from "node:fs";
import { error, guard, json } from "@/lib/http";
import { PrError } from "@/lib/pr";
import { sendFixCi } from "@/lib/pr-watch";
import { BusyError } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends the failing checks and the end of their logs to the agent as a follow-up turn, under the thread's own permissions. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  if (!t.pr) return error(409, "Open a pull request first.");
  try {
    return json({ ok: true, checks: await sendFixCi(t, new URL(req.url).origin) });
  } catch (e) {
    if (e instanceof BusyError || e instanceof PrError) return error(e instanceof PrError ? e.status : 409, e.message);
    throw e;
  }
}
