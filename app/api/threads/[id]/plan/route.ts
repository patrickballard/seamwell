import fs from "node:fs";
import { body, error, guard, json } from "@/lib/http";
import { BusyError, isRunning, record, runTurn, update, view } from "@/lib/runtime";
import { capLabel, capReached } from "@/lib/spend";
import { getThread } from "@/lib/store";
import { agentLabel } from "@/lib/agent-info";
import { isAgentId } from "@/lib/agents";
import { handOff, TeamError } from "@/lib/team-actions";
import type { PermissionMode } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GO_AHEAD = "Go ahead with the plan.";
const MODE_LABEL: Record<string, string> = { ask: "Ask me", edits: "Edits only", full: "Full auto" };

/**
 * Approves the thread's plan: switches it from Plan first to the mode you pick (`mode`, else the one
 * chosen when the thread started, else Ask me) and tells the agent to go ahead. With `agent`, a
 * different agent builds it: the thread is handed off, with the plan in the summary it gets.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (t.permission !== "plan") return error(409, "This thread isn't waiting on a plan.");
  if (isRunning(t.id)) return error(409, "The agent is still planning.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  const b = await body<{ mode: PermissionMode; agent: string }>(req);
  const mode: PermissionMode = b.mode && MODE_LABEL[b.mode] ? b.mode : t.planNext && MODE_LABEL[t.planNext] ? t.planNext : "ask";

  if (capReached(t.spendCap, t.costUsd)) return error(409, `This thread reached its ${capLabel(t.spendCap!)} spend cap. Raise the cap to continue.`);

  if (isAgentId(b.agent) && b.agent !== t.agent) {
    try {
      const done = await handOff(t.id, b.agent, new URL(req.url).origin, {
        mode,
        prompt: `The user approved the plan in ${agentLabel(t.agent)}'s last message. Build it, run the tests, and say what you changed.`,
        note: `Plan approved. Build it with ${agentLabel(b.agent)}.`,
      });
      return json(view(done));
    } catch (e) {
      if (e instanceof TeamError) return error(e.status, e.message);
      throw e;
    }
  }

  const next = update(t.id, { permission: mode }) ?? t;
  try {
    record(t.id, { kind: "status", text: `Plan approved. Working in ${MODE_LABEL[mode]} mode.` });
    runTurn(next, GO_AHEAD, new URL(req.url).origin);
  } catch (e) {
    update(t.id, { permission: "plan" });
    if (e instanceof BusyError) return error(409, e.message);
    throw e;
  }
  return json(view(getThread(t.id)!));
}
