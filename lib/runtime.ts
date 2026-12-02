import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import readline from "node:readline";
import { randomBytes } from "node:crypto";
import { ADAPTERS } from "./agents";
import { configFor } from "./board/service";
import { APPROVAL_TOOL, writeMcpConfig } from "./fix/mcp";
import { pendingCount } from "./pending";
import { createCheckpoint } from "./checkpoints";
import { fetchStatus } from "./pr";
import { fetchComments, pendingComments } from "./pr-comments";
import { prepareWorktree } from "./setup";
import { appendEvent, getEvents, getThread, patchThread } from "./store";
import type { NewEvent, Thread, ThreadEvent, ThreadView } from "./types";

const g = globalThis as unknown as {
  __swBus?: EventEmitter;
  __swProcs?: Map<string, ChildProcess>;
  __swPreparing?: Map<string, AbortController>;
};

/** `event:<id>` carries a ThreadEvent, `thread:<id>` carries the updated ThreadView. */
export const bus = (g.__swBus ??= new EventEmitter().setMaxListeners(0));
const procs = (g.__swProcs ??= new Map());
/** Threads whose worktree is being set up; aborting stops the setup commands. */
const preparing = (g.__swPreparing ??= new Map());

// If the server exits for any reason, take running agents with it so none keep editing unattended.
const gx = globalThis as unknown as { __swExitHook?: boolean };
if (!gx.__swExitHook) {
  gx.__swExitHook = true;
  process.on("exit", () => {
    for (const p of procs.values()) p.kill("SIGTERM");
    for (const ac of preparing.values()) ac.abort();
  });
  // Ctrl+C or a stop signal must end the server promptly. Left to itself, the HTTP server waits
  // for open connections, and a browser tab keeps a thread's event stream open indefinitely.
  // Exiting runs the "exit" handler above, which stops agents and setup commands first.
  const shutdown = () => process.exit(0);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export function isRunning(id: string) {
  return procs.has(id) || preparing.has(id);
}

export function view(t: Thread): ThreadView {
  const { mcpToken: _secret, ...rest } = t; // eslint-disable-line @typescript-eslint/no-unused-vars
  return { ...rest, running: isRunning(t.id), waiting: pendingCount(t.id) };
}

export function record(id: string, e: NewEvent): ThreadEvent {
  const full = appendEvent(id, e);
  bus.emit(`event:${id}`, full);
  return full;
}

export function update(id: string, patch: Partial<Thread>) {
  const t = patchThread(id, patch);
  if (t) bus.emit(`thread:${id}`, view(t));
  return t;
}

/**
 * Refreshes an open PR's state, CI and review comments from GitHub; open views get the change over
 * the thread stream.
 */
export async function refreshPr(t: Thread): Promise<Thread> {
  if (!t.pr || t.pr.state !== "open") return t;
  const cwd = fs.existsSync(t.worktreePath) ? t.worktreePath : t.repoPath;
  const [s, c] = await Promise.all([fetchStatus(t.pr, cwd), fetchComments(t.pr, cwd)]);
  // A failed comment fetch keeps the last list, like CI does.
  const pending = c.error ? (t.pr.comments?.pending ?? []) : pendingComments(c.items, t.pr.addressed).map((x) => x.id);
  const pr = { ...t.pr, state: s.state, ci: s.ci, head: s.head, autoMerge: s.autoMerge, comments: { pending, ...(c.error ? { error: c.error } : {}) } };
  // Only write when something changed: every write moves the thread to the top of the list.
  if (JSON.stringify(pr) === JSON.stringify(t.pr)) return t;
  return update(t.id, { pr }) ?? t;
}

export class BusyError extends Error {}

/**
 * Snapshots the worktree before a turn (see lib/checkpoints.ts), tied to the user message that
 * starts it. A failure is noted in the thread and the turn goes ahead.
 */
function saveCheckpoint(thread: Thread, seq: number | undefined) {
  if (!seq || !fs.existsSync(thread.worktreePath)) return;
  try {
    const commit = createCheckpoint(thread.worktreePath, thread.id, seq);
    const list = (getThread(thread.id)?.checkpoints ?? []).filter((c) => c.seq !== seq);
    update(thread.id, { checkpoints: [...list, { seq, commit, at: Date.now() }] });
  } catch (e) {
    const msg = e instanceof Error ? e.message.split("\n").slice(0, 3).join("\n") : String(e);
    record(thread.id, { kind: "status", text: `Couldn't save a checkpoint before this turn, so its files can't be restored later.\n${msg}` });
  }
}

/**
 * Runs one agent turn in the thread's worktree. Follow-ups resume the agent's own session.
 * `origin` is this server's own URL, which the agent uses to reach the approval tool.
 */
export function runTurn(thread: Thread, prompt: string, origin: string, opts: { echoed?: boolean } = {}) {
  if (isRunning(thread.id)) throw new BusyError("The agent is still working on this thread.");
  const adapter = ADAPTERS[thread.agent];
  const id = thread.id;

  if (thread.permission === "ask" && !thread.mcpToken) {
    thread = update(id, { mcpToken: randomBytes(24).toString("hex") }) ?? thread;
  }
  const mcpConfigPath = adapter.id === "claude" ? writeMcpConfig(thread, origin, configFor) : undefined;

  const userSeq = opts.echoed ? getEvents(id).findLast((e) => e.kind === "user")?.seq : record(id, { kind: "user", text: prompt }).seq;
  saveCheckpoint(thread, userSeq);
  update(id, { status: "running" });

  const args = adapter.args({
    prompt,
    sessionId: thread.sessionId,
    permission: thread.permission,
    mcpConfigPath,
    approvalTool: thread.permission === "ask" ? APPROVAL_TOOL : undefined,
  });
  // A forked thread's first turn resumes the parent's Claude Code session as a new session.
  if (thread.forkSession && thread.sessionId && adapter.id === "claude") args.push("--fork-session");
  const child = spawn(adapter.bin, args, {
    cwd: thread.worktreePath,
    // Approvals can take a while: give MCP tool calls an hour before the agent gives up waiting.
    env: { ...process.env, MCP_TOOL_TIMEOUT: "3600000" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  procs.set(id, child);

  let finished = false;
  let stderr = "";
  const finish = (fn: () => void) => {
    if (finished) return;
    finished = true;
    procs.delete(id);
    bus.emit("turn-end", id);
    fn();
  };

  child.stdin?.on("error", () => {}); // the process may exit before reading stdin
  child.stdin?.end(prompt);

  readline.createInterface({ input: child.stdout! }).on("line", (line) => {
    if (!line.trim()) return;
    adapter.parse(
      line,
      (e) => {
        if (e.kind === "result" && e.costUsd) {
          // Claude Code reports the session's running total, and a resumed session keeps counting.
          // Store the total on the thread and show this turn's share on the event.
          const before = getThread(id)?.costUsd ?? 0;
          const total = adapter.costIsCumulative ? Math.max(before, e.costUsd) : before + e.costUsd;
          record(id, { ...e, costUsd: total - before });
          update(id, { costUsd: total });
          return;
        }
        record(id, e);
      },
      (sessionId) => {
        const cur = getThread(id);
        if (cur?.sessionId !== sessionId || cur?.forkSession) update(id, { sessionId, forkSession: undefined });
      },
    );
  });

  child.stderr?.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-8000);
  });

  child.on("error", (err) =>
    finish(() => {
      record(id, { kind: "error", text: `Couldn't start ${adapter.label} (${adapter.bin}): ${err.message}` });
      update(id, { status: "error" });
    }),
  );

  child.on("close", (code, signal) =>
    finish(() => {
      if (getThread(id)?.status === "stopped") {
        record(id, { kind: "status", text: "Stopped by you" });
        bus.emit(`thread:${id}`, view(getThread(id)!));
      } else if (code === 0) {
        update(id, { status: "idle" });
      } else if (signal) {
        // Killed from outside (server shutdown, sleep, Activity Monitor): not the agent's fault.
        record(id, { kind: "status", text: `Interrupted (${signal}). Send a message to pick up where it left off.` });
        update(id, { status: "stopped" });
      } else {
        record(id, {
          kind: "error",
          text: `${adapter.label} exited with code ${code}.${stderr.trim() ? `\n${stderr.trim()}` : ""}`,
        });
        update(id, { status: "error" });
      }
    }),
  );
}

/**
 * Starts a new thread: optionally sets up its worktree first (env files, dependencies, setup script),
 * then runs the first agent turn. Setup steps appear in the thread as they happen.
 */
export function startThread(thread: Thread, prompt: string, origin: string, setup: boolean) {
  if (!setup) return runTurn(thread, prompt, origin);
  const id = thread.id;
  const ac = new AbortController();
  preparing.set(id, ac);
  record(id, { kind: "user", text: prompt });
  update(id, { status: "preparing" });
  record(id, { kind: "status", text: "Setting up the worktree" });

  prepareWorktree({
    repo: thread.repoPath,
    worktree: thread.worktreePath,
    signal: ac.signal,
    onStep: (s) => record(id, { kind: s.ok ? "status" : "error", text: s.detail ? `${s.text}\n${s.detail}` : s.text }),
  })
    .catch((e) => {
      record(id, { kind: "error", text: `Setup stopped unexpectedly: ${e instanceof Error ? e.message : String(e)}. The agent will start anyway.` });
      return { aborted: ac.signal.aborted };
    })
    .then(({ aborted }) => {
      preparing.delete(id);
      const t = getThread(id);
      if (!t || t.archived) return;
      if (aborted) {
        record(id, { kind: "status", text: "Stopped by you during setup. Send a message to start the agent." });
        update(id, { status: "stopped" });
        bus.emit("turn-end", id);
        return;
      }
      runTurn(t, prompt, origin, { echoed: true });
    });
}

export function stopTurn(id: string): boolean {
  const setup = preparing.get(id);
  if (setup) {
    setup.abort();
    return true;
  }
  const p = procs.get(id);
  if (!p) return false;
  update(id, { status: "stopped" });
  p.kill("SIGTERM");
  setTimeout(() => {
    if (procs.get(id) === p) p.kill("SIGKILL");
  }, 3000);
  return true;
}
