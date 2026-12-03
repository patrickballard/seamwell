import fs from "node:fs";
import { cleanPlugins, defaultPlugins } from "@/lib/plugins";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { ADAPTERS, detectAgents, isAgentId, permissionFor, usesApprovals } from "@/lib/agents";
import { AttachmentError, claimAttachments } from "@/lib/attachments";
import { cleanEffort, cleanModel } from "@/lib/models";
import { parseCap } from "@/lib/spend";
import { board, CONNECTORS, configFor } from "@/lib/board/service";
import type { ServiceId } from "@/lib/board/types";
import { createWorktree, currentBranch, repoRoot } from "@/lib/git";
import { body, error, guard, json } from "@/lib/http";
import { cleanPastedPath } from "@/lib/paths";
import { ensureWatcher } from "@/lib/pr-watch";
import { startThread, view } from "@/lib/runtime";
import { listThreads, listWatched, putThread, WORKTREES_DIR } from "@/lib/store";
import type { AgentId, Attachment, PermissionMode, Thread, ThreadSource } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Open threads, then archived ones whose fix is still being checked (or was confirmed this week). */
export async function GET(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  // Watch PR runs on the server. The sidebar polls this list, so this starts it again after a restart.
  ensureWatcher(new URL(req.url).origin);
  return json([...listThreads(), ...listWatched()].map(view));
}

/** Records what the item was, so the fix can be checked later even after the item leaves the inbox. */
async function describeSource(service: ServiceId, itemId: string, title: string): Promise<ThreadSource> {
  const src: ThreadSource = { service, itemId, title };
  try {
    const { snapshots } = await board();
    const snap = snapshots.find((s) => s.service === service);
    const item = snap?.items.find((i) => i.id === itemId);
    if (item) {
      src.kind = item.kind;
      src.signal = item.signal;
      // Kept for matching similar problems and for postmortems once the item has left the inbox.
      Object.assign(src, { where: item.where, detail: item.detail, impact: item.impact, at: item.at, since: item.since, href: item.href });
      const r = item.signal ? snap?.readings?.[item.signal] : undefined;
      if (r?.type === "daily") src.baseline = r.baseline;
    }
  } catch {}
  return src;
}

function slugify(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .join("-")
      .slice(0, 40) || "task"
  );
}

export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;

  const b = await body<{
    repoPath: string;
    agent: AgentId;
    permission: PermissionMode;
    prompt: string;
    title: string;
    mcp: ServiceId[];
    source: { service: ServiceId; itemId: string; title: string };
    setup: boolean;
    model: string;
    effort: string;
    spendCap: number | string | null;
    planNext: PermissionMode;
    attachments: Attachment[];
    plugins: string[];
  }>(req);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  // Pasted paths may come quoted (Windows' "Copy as path").
  const repoPath = typeof b.repoPath === "string" ? cleanPastedPath(b.repoPath) : "";
  if (!isAgentId(b.agent)) return error(400, "Pick one of the agents.");
  // Modes the agent can't do (Codex has no approvals) fall back to "edits".
  const permission: PermissionMode = permissionFor(b.agent, b.permission);
  const planNext: PermissionMode | undefined =
    permission !== "plan" ? undefined : permissionFor(b.agent, b.planNext === "edits" || b.planNext === "full" ? b.planNext : "ask");
  const known = new Set(CONNECTORS.map((c) => c.id));
  const mcp = Array.isArray(b.mcp) ? b.mcp.filter((id) => known.has(id) && configFor(id)) : [];
  const source =
    b.source && known.has(b.source.service) && typeof b.source.itemId === "string"
      ? await describeSource(b.source.service, b.source.itemId, String(b.source.title ?? "").slice(0, 200))
      : undefined;

  if (!prompt) return error(400, "Write a task for the agent.");
  const model = cleanModel(b.model);
  if (model === null) return error(400, "That model name doesn't look right. Use letters, numbers, dots and dashes.");
  const effort = cleanEffort(b.agent, b.effort);
  if (effort === null) return error(400, "Pick an effort level from the list.");
  // Agents that don't report cost can't have a cap enforced, so it's only kept for those that do.
  const spendCap = ADAPTERS[b.agent].caps.cost ? parseCap(b.spendCap) : null;
  if (spendCap === undefined) return error(400, "Write the spend cap as a dollar amount of at least $0.01, like 5 or 2.50.");
  if (!path.isAbsolute(repoPath)) {
    return error(400, process.platform === "win32" ? "Use the repository's full path, like C:\\Users\\you\\code\\my-app." : "Use the repository's full path, starting with /.");
  }
  if (!fs.existsSync(repoPath) || !fs.statSync(repoPath).isDirectory()) {
    return error(400, `No folder at ${repoPath}.`);
  }

  const agentInfo = (await detectAgents()).find((a) => a.id === b.agent);
  if (!agentInfo?.installed) {
    return error(400, `${ADAPTERS[b.agent].label} isn't installed, or "${ADAPTERS[b.agent].bin}" isn't on the PATH.`);
  }

  let root: string;
  try {
    root = await repoRoot(repoPath);
  } catch {
    return error(400, `${repoPath} isn't inside a git repository.`);
  }

  const id = randomUUID().slice(0, 8);
  const branch = `sw/${slugify(typeof b.title === "string" && b.title.trim() ? b.title : prompt)}-${id}`;
  const worktreePath = path.join(WORKTREES_DIR, id);

  let attachments: Attachment[];
  try {
    attachments = claimAttachments(id, b.attachments);
  } catch (e) {
    if (e instanceof AttachmentError) return error(400, e.message);
    throw e;
  }

  const baseBranch = await currentBranch(root);
  let baseRef: string;
  try {
    baseRef = await createWorktree(root, worktreePath, branch);
  } catch (e) {
    return error(400, e instanceof Error ? e.message : "Couldn't create the worktree.");
  }

  const now = Date.now();
  const thread: Thread = {
    id,
    title: (typeof b.title === "string" && b.title.trim() ? b.title.trim() : prompt.split("\n")[0]).slice(0, 80),
    agent: b.agent,
    permission,
    repoPath: root,
    worktreePath,
    branch,
    baseRef,
    baseBranch,
    createdAt: now,
    updatedAt: now,
    status: "idle",
    costUsd: 0,
    mcp: ADAPTERS[b.agent].caps.mcp && mcp.length ? mcp : undefined,
    plugins: cleanPlugins(b.plugins) ?? defaultPlugins(),
    source,
    mcpToken: b.agent === "claude" && usesApprovals(permission) ? randomBytes(24).toString("hex") : undefined,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(spendCap ? { spendCap } : {}),
    ...(planNext ? { planNext } : {}),
  };
  putThread(thread);
  // Set up the worktree (env files, dependencies, setup script) unless the caller opted out.
  startThread(thread, prompt, new URL(req.url).origin, b.setup !== false, attachments);
  return json(view(thread), 201);
}
