import { body, error, guard, json } from "@/lib/http";
import { getPrefs, savePrefs } from "@/lib/prefs";
import { PrError, cancelAutoMerge, hasUnpushed, isMergeMethod, mergePr } from "@/lib/pr";
import { isRunning, refreshPr, update, view } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Merges the thread's pull request, or with `auto` turns on GitHub's auto-merge. Only ever called
 * after you confirm in the merge sheet. Never forces, never bypasses branch protection, and
 * refuses while there's work that hasn't been pushed.
 */
export async function POST(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!t.pr || t.pr.state !== "open") return error(409, "There's no open pull request to merge.");
  if (isRunning(t.id)) return error(409, "Wait for the agent to finish before merging.");
  const b = await body<{ method: string; auto: boolean }>(req);
  if (!isMergeMethod(b.method)) return error(400, "Choose squash, merge or rebase.");
  if (await hasUnpushed(t)) return error(409, "There's work that hasn't been pushed yet. Push it first, so the merge includes it.");
  try {
    const res = await mergePr(t, b.method, !!b.auto);
    // Remember the method for this repository.
    savePrefs({ mergeMethods: { ...getPrefs().mergeMethods, [t.pr.repo]: b.method } });
    let next = getThread(t.id)!;
    next = await refreshPr(next);
    // GitHub can take a moment to report the merge.
    if (res.merged && next.pr?.state === "open") next = update(t.id, { pr: { ...next.pr, state: "merged", mergedAt: Date.now() } }) ?? next;
    return json({ ...res, thread: view(next) });
  } catch (e) {
    if (e instanceof PrError) return error(e.status, e.message);
    return error(500, e instanceof Error ? e.message : String(e));
  }
}

/** Turns auto-merge off. */
export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  try {
    await cancelAutoMerge(t);
    const next = await refreshPr(update(t.id, { pr: { ...t.pr!, autoMerge: null } }) ?? t);
    return json({ ok: true, thread: view(next) });
  } catch (e) {
    if (e instanceof PrError) return error(e.status, e.message);
    return error(500, e instanceof Error ? e.message : String(e));
  }
}
