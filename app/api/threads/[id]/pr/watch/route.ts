import { body, error, guard, json } from "@/lib/http";
import { ciKey, ensureWatcher } from "@/lib/pr-watch";
import { refreshPr, update, view } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Turns Watch PR on or off. Only failures and comments that arrive after it's turned on are sent
 * automatically; what's already there stays with the Fix CI and Address comments buttons.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  let t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  const b = await body<{ on: boolean; autoPush: boolean }>(req);
  if (!b.on) {
    const next = t.watch ? update(t.id, { watch: { ...t.watch, on: false, busy: undefined, stopped: undefined } }) : t;
    return json(view(next ?? t));
  }
  if (t.permission === "full") return error(409, "Watching only runs in Ask me or Edits only, so the agent never acts on GitHub's text without limits.");
  if (!t.pr || t.pr.state !== "open") return error(409, "Open a pull request first.");
  ensureWatcher(new URL(req.url).origin);
  t = await refreshPr(t);
  const next = update(t.id, {
    watch: {
      on: true,
      autoPush: !!b.autoPush,
      attempts: 0,
      prNumber: t.pr!.number,
      ciKey: ciKey(t),
      seen: [...(t.pr!.comments?.pending ?? [])],
    },
  });
  return json(view(next ?? t));
}
