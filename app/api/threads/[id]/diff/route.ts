import fs from "node:fs";
import { worktreeDiff } from "@/lib/git";
import { error, guard, json } from "@/lib/http";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return json({ patch: "", files: [], removed: true });
  try {
    return json(await worktreeDiff(t.worktreePath, t.baseRef));
  } catch (e) {
    return error(500, e instanceof Error ? e.message : "git diff failed.");
  }
}
