import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { canResume, forkBranch, forkPrompt } from "@/lib/fork";
import { forkWorktree } from "@/lib/git";
import { body, error, guard, json } from "@/lib/http";
import { isRunning, startThread, view } from "@/lib/runtime";
import { getEvents, getThread, putThread, WORKTREES_DIR } from "@/lib/store";
import type { Thread } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Forks a thread: a new branch at a commit of the parent's current files (uncommitted and untracked
 * ones included, ignored ones not), checked out in a new worktree that's set up like a new thread's.
 * The parent is untouched. The fork's first turn carries the conversation over where the agent can.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const parent = getThread((await params).id);
  if (!parent || parent.archived) return error(404, "No such thread.");
  if (!fs.existsSync(parent.worktreePath)) return error(410, "This thread's worktree was removed.");
  if (isRunning(parent.id)) return error(409, "Wait for the agent to finish, or stop it, before forking.");

  const b = await body<{ prompt: string; title: string; setup: boolean }>(req);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  if (!prompt) return error(400, "Write the first message for the fork.");
  const title = ((typeof b.title === "string" && b.title.trim()) || `${parent.title} (fork)`).slice(0, 80);

  const id = randomUUID().slice(0, 8);
  const branch = forkBranch(title, id);
  const worktreePath = path.join(WORKTREES_DIR, id);
  try {
    await forkWorktree(parent.worktreePath, parent.repoPath, worktreePath, branch, `Seamwell: fork of ${parent.title}\n\nWork in progress from thread ${parent.id}.`);
  } catch (e) {
    return error(500, `Couldn't create the fork's worktree. ${e instanceof Error ? e.message.split("\n")[0] : ""}`);
  }

  const now = Date.now();
  const resume = canResume(parent);
  const thread: Thread = {
    id,
    title,
    agent: parent.agent,
    permission: parent.permission,
    repoPath: parent.repoPath,
    worktreePath,
    branch,
    // Same base as the parent, so the fork's diff and pull request include the work it started from.
    baseRef: parent.baseRef,
    baseBranch: parent.baseBranch,
    createdAt: now,
    updatedAt: now,
    status: "idle",
    costUsd: 0,
    mcp: parent.mcp,
    plugins: parent.plugins,
    allowedTools: parent.allowedTools,
    // Same model, effort and spend cap. The cap counts from zero again for the fork.
    model: parent.model,
    effort: parent.effort,
    spendCap: parent.spendCap,
    planNext: parent.planNext,
    mcpToken: parent.permission === "ask" ? randomBytes(24).toString("hex") : undefined,
    forkedFrom: { id: parent.id, title: parent.title },
    sessionId: resume ? parent.sessionId : undefined,
    forkSession: resume || undefined,
  };
  putThread(thread);
  startThread(thread, forkPrompt(parent, getEvents(parent.id), prompt), new URL(req.url).origin, b.setup !== false);
  return json(view(thread), 201);
}
