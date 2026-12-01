import { body, error, guard, json } from "@/lib/http";
import { PrError, draft, hasUnpushed, publish } from "@/lib/pr";
import { isRunning, refreshPr, update, view } from "@/lib/runtime";
import { getEvents, getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET: the PR's status and whether there's work origin hasn't seen. Polled every minute while
 * the thread is open. With ?draft=1, also the title and body Patchbay would use.
 */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  let t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  try {
    if (new URL(req.url).searchParams.get("draft")) {
      return json({ draft: await draft(t, getEvents(t.id)), unpushed: await hasUnpushed(t) });
    }
    t = await refreshPr(t);
    return json({ pr: t.pr ?? null, pushedAt: t.pushedAt ?? null, unpushed: await hasUnpushed(t) });
  } catch (e) {
    return error(500, e instanceof Error ? e.message : String(e));
  }
}

/** Commits and pushes the thread's branch, and opens the PR the first time. Outward-facing: the UI confirms first. */
export async function POST(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (isRunning(t.id)) return error(409, "Wait for the agent to finish, or stop it, before pushing.");
  const b = await body<{ title: string; body: string }>(req);
  const title = (typeof b.title === "string" ? b.title.trim() : "").slice(0, 200) || t.title;
  const text = typeof b.body === "string" ? b.body.slice(0, 65_000) : "";
  try {
    const res = await publish(t, { title, body: text });
    const next = update(t.id, { pushedAt: Date.now(), ...(res.pr ? { pr: res.pr } : {}) })!;
    return json({ ...res, thread: view(next) });
  } catch (e) {
    if (e instanceof PrError) return json({ error: e.message, manual: e.manual }, e.status);
    return error(500, e instanceof Error ? e.message : String(e));
  }
}
