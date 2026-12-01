import fs from "node:fs";
import { error, guard, json } from "@/lib/http";
import { fixCiPrompt } from "@/lib/pr";
import { BusyError, refreshPr, runTurn } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends the failing checks and the end of their logs to the agent as a follow-up turn, under the thread's own permissions. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  let t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  if (!t.pr) return error(409, "Open a pull request first.");
  t = await refreshPr(t);
  const failing = t.pr?.ci?.checks.filter((c) => c.state === "fail") ?? [];
  if (!failing.length) return error(409, t.pr?.ci?.error ? `Couldn't read CI: ${t.pr.ci.error}` : "No checks are failing right now.");
  const prompt = await fixCiPrompt(t.pr!, failing, t.worktreePath);
  try {
    runTurn(t, prompt, new URL(req.url).origin);
  } catch (e) {
    if (e instanceof BusyError) return error(409, e.message);
    throw e;
  }
  return json({ ok: true, checks: failing.map((c) => c.name) });
}
