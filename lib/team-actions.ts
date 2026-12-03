import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { agentLabel, caps } from "./agent-info";
import { ADAPTERS, carriedMode, detectAgents, isAgentId, permissionFor, usesApprovals } from "./agents";
import { forkBranch } from "./fork";
import { createWorktree, forkWorktree } from "./git";
import { BusyError, isRunning, record, runTurn, startThread, update } from "./runtime";
import { getEvents, getThread, putThread, WORKTREES_DIR } from "./store";
import { handoffPrompt, lastReview, reviewPrompt, reviewReply } from "./teamwork";
import type { AgentId, PermissionMode, Thread } from "./types";

/** A request that can't go ahead; routes answer with `status` and the message. */
export class TeamError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function checkAgent(agent: unknown): Promise<AgentId> {
  if (!isAgentId(agent)) throw new TeamError(400, "Pick one of the agents.");
  const info = (await detectAgents()).find((a) => a.id === agent);
  if (!info?.installed) throw new TeamError(400, `${ADAPTERS[agent].label} isn't installed, or "${ADAPTERS[agent].bin}" isn't on the PATH.`);
  return agent;
}

function checkThread(t: Thread | undefined): Thread {
  if (!t || t.archived) throw new TeamError(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) throw new TeamError(410, "This thread's worktree was removed.");
  if (isRunning(t.id)) throw new TeamError(409, "Wait for the agent to finish, or stop it, first.");
  return t;
}

/** The settings that carry over to another agent: the mode where it can do it, the cap where it reports cost. */
function settingsFor(agent: AgentId, from: Thread, mode?: PermissionMode): Partial<Thread> {
  const permission = carriedMode(from.agent, agent, mode ?? from.permission);
  const c = caps(agent);
  return {
    agent,
    permission,
    planNext: permission === "plan" ? permissionFor(agent, from.planNext ?? "ask") : undefined,
    spendCap: c.cost ? from.spendCap : undefined,
    mcp: c.mcp ? from.mcp : undefined,
    mcpToken: agent === "claude" && usesApprovals(permission) ? (from.mcpToken ?? randomBytes(24).toString("hex")) : undefined,
    // Model names and effort levels are per agent: the new one starts on its own defaults.
    model: undefined,
    effort: undefined,
  };
}

/**
 * Another agent carries on in the same thread and worktree. It starts a new session of its own, with
 * a summary of the work so far ahead of your message. `mode` switches the permission mode as well
 * (approving a plan); `note` is what the thread shows as your message.
 */
export async function handOff(id: string, to: unknown, origin: string, o: { prompt?: string; mode?: PermissionMode; note?: string } = {}): Promise<Thread> {
  const t = checkThread(getThread(id));
  const agent = await checkAgent(to);
  if (agent === t.agent && !o.mode) throw new TeamError(400, `This thread is already on ${agentLabel(agent)}.`);
  const prompt = handoffPrompt({ from: t.agent, to: agent, baseRef: t.baseRef, events: getEvents(id), prompt: o.prompt });
  const before = { ...t };
  const next =
    update(id, {
      ...settingsFor(agent, t, o.mode),
      sessionId: undefined,
      forkSession: undefined,
      agentTotals: undefined,
      handoffs: [...(t.handoffs ?? []), { from: t.agent, to: agent, at: Date.now() }],
    }) ?? t;
  record(id, { kind: "status", text: `Handed off from ${agentLabel(before.agent)} to ${agentLabel(agent)}, with a summary of the work so far.` });
  record(id, { kind: "user", text: o.note ?? (o.prompt?.trim() || `Carry on from where ${agentLabel(before.agent)} stopped.`) });
  try {
    runTurn(next, prompt, origin, { echoed: true });
  } catch (e) {
    // Put the thread back on its old agent, so nothing is left half switched.
    update(id, { agent: before.agent, permission: before.permission, planNext: before.planNext, sessionId: before.sessionId, model: before.model, effort: before.effort, spendCap: before.spendCap, mcp: before.mcp, handoffs: before.handoffs });
    record(id, { kind: "error", text: `Couldn't hand off: ${e instanceof Error ? e.message : String(e)}` });
    if (e instanceof BusyError) throw new TeamError(409, e.message);
    throw e;
  }
  return getThread(id)!;
}

/**
 * Starts a helper thread: a review of this thread's work (in a read-only copy of its files), or a race
 * (the same task from the same starting point, in a fresh worktree).
 */
export async function startHelper(id: string, role: "review" | "race", to: unknown, origin: string, o: { prompt?: string; setup?: boolean } = {}): Promise<Thread> {
  const parent = checkThread(getThread(id));
  const agent = await checkAgent(to);
  const events = getEvents(id);
  const label = agentLabel(agent);
  const title = `${parent.title} (${role === "review" ? `${label} review` : label})`.slice(0, 80);
  const tid = randomUUID().slice(0, 8);
  const branch = forkBranch(title, tid);
  const worktreePath = path.join(WORKTREES_DIR, tid);

  let prompt: string;
  try {
    if (role === "review") {
      await forkWorktree(parent.worktreePath, parent.repoPath, worktreePath, branch, `Seamwell: review copy of ${parent.title}\n\nWork in progress from thread ${parent.id}.`);
      prompt = reviewPrompt({ author: parent.agent, baseRef: parent.baseRef, events, focus: o.prompt });
    } else {
      await createWorktree(parent.repoPath, worktreePath, branch, parent.baseRef);
      const task = events.find((e) => e.kind === "user" && e.text?.trim())?.text?.trim();
      prompt = o.prompt?.trim() || task || "";
      if (!prompt) throw new TeamError(400, "This thread has no task to race on.");
    }
  } catch (e) {
    if (e instanceof TeamError) throw e;
    throw new TeamError(500, `Couldn't create the worktree. ${e instanceof Error ? e.message.split("\n")[0] : ""}`);
  }

  const now = Date.now();
  // A review reads and runs read-only commands: plan mode, without the plan card.
  const mode: PermissionMode | undefined = role === "review" ? "plan" : undefined;
  const thread: Thread = {
    id: tid,
    title,
    repoPath: parent.repoPath,
    worktreePath,
    branch,
    // Same base as the parent, so diffs compare like with like.
    baseRef: parent.baseRef,
    baseBranch: parent.baseBranch,
    createdAt: now,
    updatedAt: now,
    status: "idle",
    costUsd: 0,
    allowedTools: parent.allowedTools,
    plugins: parent.plugins,
    team: { role, of: { id: parent.id, title: parent.title, agent: parent.agent } },
    ...(settingsFor(agent, parent, mode) as Pick<Thread, "agent" | "permission">),
  };
  putThread(thread);
  startThread(thread, prompt, origin, o.setup !== false);
  return thread;
}

/** Sends a review thread's last message back to the thread it reviewed: now if it's idle, else queued. */
export function sendReview(id: string, origin: string): Thread {
  const t = getThread(id);
  if (!t || t.team?.role !== "review") throw new TeamError(404, "This isn't a review thread.");
  if (isRunning(id)) throw new TeamError(409, "The review isn't finished yet.");
  const review = lastReview(getEvents(id));
  if (!review) throw new TeamError(409, "The reviewer hasn't written anything yet.");
  const parent = getThread(t.team.of.id);
  if (!parent || parent.archived) throw new TeamError(410, "The thread it reviewed was archived.");
  const text = reviewReply({ reviewer: t.agent, review });
  if (isRunning(parent.id) || parent.capped) {
    const queue = [...(parent.queue ?? []), { id: randomUUID().slice(0, 8), text, createdAt: Date.now() }];
    return update(parent.id, { queue }) ?? parent;
  }
  try {
    runTurn(parent, text, origin);
  } catch (e) {
    if (e instanceof BusyError) throw new TeamError(409, e.message);
    throw e;
  }
  return getThread(parent.id)!;
}
