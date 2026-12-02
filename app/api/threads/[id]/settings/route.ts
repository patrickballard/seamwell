import fs from "node:fs";
import { ADAPTERS } from "@/lib/agents";
import { body, error, guard, json } from "@/lib/http";
import { cleanEffort, cleanModel } from "@/lib/models";
import { BusyError, drainQueue, isRunning, runTurn, update, view } from "@/lib/runtime";
import { capReached, parseCap } from "@/lib/spend";
import { getThread } from "@/lib/store";
import type { Thread } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the agent is told when you raise the cap after it stopped mid-turn. */
const CONTINUE_PROMPT = "Carry on from where you stopped.";

/**
 * Changes a thread's model, effort or spend cap. A new model or effort applies from the next turn.
 * With `continue: true` after raising the cap, Seamwell picks up again: the next queued message,
 * or, if the cap stopped the agent mid-turn, a message asking it to carry on.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  const b = await body<{ model: string; effort: string; spendCap: number | string | null; continue: boolean }>(req);
  const adapter = ADAPTERS[t.agent];
  const patch: Partial<Thread> = {};

  if ("model" in b) {
    const model = cleanModel(b.model);
    if (model === null) return error(400, "That model name doesn't look right. Use letters, numbers, dots and dashes.");
    patch.model = model || undefined;
  }
  if ("effort" in b) {
    const effort = cleanEffort(t.agent, b.effort);
    if (effort === null) return error(400, "Pick an effort level from the list.");
    patch.effort = effort || undefined;
  }
  if ("spendCap" in b) {
    const cap = parseCap(b.spendCap);
    if (cap === undefined) return error(400, "Write the spend cap as a dollar amount of at least $0.01, like 5 or 2.50.");
    if (cap !== null && !adapter.reportsCost) return error(400, `${adapter.label} doesn't report what it spends, so a cap can't be enforced.`);
    patch.spendCap = cap ?? undefined;
    if (!capReached(patch.spendCap, t.costUsd)) patch.capped = undefined;
  }

  const wasCapped = t.capped;
  const next = update(t.id, patch) ?? t;

  if (b.continue && wasCapped && !next.capped && !isRunning(t.id)) {
    const origin = new URL(req.url).origin;
    if (!drainQueue(t.id, origin) && wasCapped.interrupted && fs.existsSync(t.worktreePath)) {
      try {
        runTurn(next, CONTINUE_PROMPT, origin);
      } catch (e) {
        if (e instanceof BusyError) return error(409, e.message);
        throw e;
      }
    }
  }
  return json(view(getThread(t.id)!));
}
