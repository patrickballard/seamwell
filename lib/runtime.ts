import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import readline from "node:readline";
import { randomBytes } from "node:crypto";
import { driveAcp } from "./acp";
import { AGENTS } from "./agent-info";
import { ADAPTERS, usesApprovals, type TurnInput } from "./agents";
import { forkPrompt } from "./fork";
import { attachmentPath } from "./attachments";
import { configFor } from "./board/service";
import { APPROVAL_TOOL, APPROVAL_WAIT_MS, threadServers, writeMcpConfig } from "./fix/mcp";
import { pendingCount } from "./pending";
import { killTree, spawnTool } from "./platform";
import { installSkills, skillsNote } from "./plugins-server";
import { createCheckpoint } from "./checkpoints";
import { fetchStatus } from "./pr";
import { fetchComments, pendingComments } from "./pr-comments";
import { shouldDrain, takeNext } from "./queue";
import { prepareWorktree } from "./setup";
import { budgetForTurn, capLabel, capMessage, capReached } from "./spend";
import { appendEvent, getEvents, getThread, patchThread } from "./store";
import type { Attachment, NewEvent, PermissionMode, Thread, ThreadEvent, ThreadView } from "./types";
import type { Tokens } from "./usage";

/** What Seamwell tracks about the agent process running a thread's turn. */
interface Turn {
  child: ChildProcess;
  /** stdin still accepts messages (stream-json agents, until the turn's result). */
  inputOpen: boolean;
  permission: PermissionMode;
  /** ExitPlanMode calls shown as plan cards, so their tool results are hidden. */
  planCalls: Set<string>;
  sawPlan: boolean;
  sawText: boolean;
  /** Claude Code stopped the run at its --max-budget-usd. */
  budgetHit: boolean;
  /** The thread's total reached its cap with this turn. */
  capHit: boolean;
  /** ACP: the prompt finished, so the process is being closed on purpose. */
  done?: boolean;
  /** ACP: asks the agent to stop (session/cancel) before the process is killed. */
  cancel?: () => void;
}

const g = globalThis as unknown as {
  __swBus?: EventEmitter;
  __swProcs?: Map<string, ChildProcess>;
  __swPreparing?: Map<string, AbortController>;
  __swTurns?: Map<string, Turn>;
};

/** `event:<id>` carries a ThreadEvent, `thread:<id>` carries the updated ThreadView. */
export const bus = (g.__swBus ??= new EventEmitter().setMaxListeners(0));
const procs = (g.__swProcs ??= new Map());
/** Threads whose worktree is being set up; aborting stops the setup commands. */
const preparing = (g.__swPreparing ??= new Map());
const turns = (g.__swTurns ??= new Map());

// If the server exits for any reason, take running agents with it so none keep editing unattended.
const gx = globalThis as unknown as { __swExitHook?: boolean };
if (!gx.__swExitHook) {
  gx.__swExitHook = true;
  process.on("exit", () => stopAll({ sync: true }));
  // Ctrl+C or a stop signal must end the server promptly. Left to itself, the HTTP server waits
  // for open connections, and a browser tab keeps a thread's event stream open indefinitely.
  // Exiting runs the "exit" handler above, which stops agents and setup commands first.
  const shutdown = () => process.exit(0);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

/**
 * Stops every running agent and setup command, with everything they started. Used on the way out
 * (the "exit" handler, `/api/shutdown`, the launcher's IPC message): on Windows there are no
 * signals to forward, so a server that exits without this would leave agents running unattended.
 * `sync` waits for each to be killed (Windows' taskkill), as an "exit" handler must.
 */
export function stopAll(opts: { sync?: boolean } = {}): number {
  let n = 0;
  for (const p of procs.values()) {
    killTree(p, "SIGTERM", { sync: opts.sync });
    n++;
  }
  for (const ac of preparing.values()) {
    ac.abort();
    n++;
  }
  return n;
}

export function isRunning(id: string) {
  return procs.has(id) || preparing.has(id);
}

/** Whether a message can be sent into the running turn right now (see `steer`). */
export function canSteer(id: string) {
  return !!turns.get(id)?.inputOpen;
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
  const open = c.error ? undefined : pendingComments(c.items, t.pr.addressed);
  const pending = open ? open.map((x) => x.id) : (t.pr.comments?.pending ?? []);
  const trusted = open ? open.filter((x) => x.trusted).map((x) => x.id) : (t.pr.comments?.trusted ?? []);
  const pr = { ...t.pr, state: s.state, ci: s.ci, head: s.head, autoMerge: s.autoMerge, ...(s.mergedAt ? { mergedAt: s.mergedAt } : {}), comments: { pending, trusted, ...(c.error ? { error: c.error } : {}) } };
  // Only write when something changed: every write moves the thread to the top of the list.
  if (JSON.stringify(pr) === JSON.stringify(t.pr)) return t;
  return update(t.id, { pr }) ?? t;
}

/** The turn can't start (or the message can't be sent) right now. Routes answer 409 with the message. */
export class BusyError extends Error {}
/** The thread has reached its spend cap. */
export class CapError extends BusyError {}

function userEvent(text: string, attachments: Attachment[]): NewEvent {
  return { kind: "user", text, ...(attachments.length ? { attachments } : {}) };
}

function turnInput(threadId: string, prompt: string, attachments: Attachment[]): TurnInput {
  return { prompt, images: attachments.map((a) => ({ path: attachmentPath(threadId, a), type: a.type })) };
}

/** Builds stdin for one message, reading any images from disk. */
function encode(thread: Thread, prompt: string, attachments: Attachment[]): string {
  const adapter = ADAPTERS[thread.agent];
  if (!adapter.input) return prompt;
  try {
    return adapter.input(turnInput(thread.id, prompt, attachments));
  } catch {
    throw new BusyError("Couldn't read one of the attached images. Remove it and attach it again.");
  }
}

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
export function runTurn(thread: Thread, prompt: string, origin: string, opts: { echoed?: boolean; attachments?: Attachment[] } = {}) {
  if (isRunning(thread.id)) throw new BusyError("The agent is still working on this thread.");
  const adapter = ADAPTERS[thread.agent];
  const id = thread.id;
  const attachments = opts.attachments ?? [];
  const cap = adapter.caps.cost ? thread.spendCap : undefined;
  if (capReached(cap, thread.costUsd)) {
    throw new CapError(`This thread reached its ${capLabel(cap!)} spend cap. Raise the cap to continue.`);
  }
  // Skills go into the worktree each turn (cheap, and survives a restore). A fresh session is told where they are.
  let note = "";
  try {
    const names = installSkills(thread);
    if (!thread.sessionId) note = skillsNote(names);
  } catch (e) {
    record(id, { kind: "status", text: `Couldn't write the skills into the worktree: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` });
  }
  const payload = encode(thread, prompt + note, attachments);

  // Claude Code asks for approvals through Seamwell's own MCP tool, which needs the thread's token.
  // ACP agents ask over the protocol itself.
  if (adapter.id === "claude" && usesApprovals(thread.permission) && !thread.mcpToken) {
    thread = update(id, { mcpToken: randomBytes(24).toString("hex") }) ?? thread;
  }
  const mcpConfigPath = adapter.id === "claude" ? writeMcpConfig(thread, origin, configFor) : undefined;

  const userSeq = opts.echoed ? getEvents(id).findLast((e) => e.kind === "user")?.seq : record(id, userEvent(prompt, attachments)).seq;
  saveCheckpoint(thread, userSeq);

  const args = adapter.args({
    prompt,
    sessionId: thread.sessionId,
    permission: thread.permission,
    mcpConfigPath,
    approvalTool: usesApprovals(thread.permission) ? APPROVAL_TOOL : undefined,
    model: thread.model,
    effort: thread.effort,
    budgetUsd: budgetForTurn(cap, thread.costUsd),
    imagePaths: attachments.map((a) => attachmentPath(id, a)),
  });
  // A forked thread's first turn resumes the parent's Claude Code session as a new session.
  if (thread.forkSession && thread.sessionId && adapter.caps.forkSession) args.push("--fork-session");
  const child = spawnTool(adapter.bin, args, {
    cwd: thread.worktreePath,
    // Approvals can take a while: give MCP tool calls an hour before the agent gives up waiting.
    // Claude Code 2.1 also aborts a remote MCP call that sends nothing for 5 minutes, which is what
    // the approval tool does while it waits for you; the idle timeout raises that to an hour too.
    env: { ...process.env, MCP_TOOL_TIMEOUT: APPROVAL_WAIT_MS, CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: APPROVAL_WAIT_MS },
    stdio: ["pipe", "pipe", "pipe"],
  });
  procs.set(id, child);
  const turn: Turn = {
    child,
    inputOpen: !!adapter.caps.steer && !adapter.acp,
    permission: thread.permission,
    planCalls: new Set(),
    sawPlan: false,
    sawText: false,
    budgetHit: false,
    capHit: false,
  };
  turns.set(id, turn);
  // After registering the process, so the view sent to open tabs says `running: true`.
  update(id, { status: "running" });

  let finished = false;
  let stderr = "";
  const finish = (fn: () => void) => {
    if (finished) return;
    finished = true;
    procs.delete(id);
    turns.delete(id);
    bus.emit("turn-end", id);
    fn();
  };
  // A stream-json agent keeps reading stdin until it closes; closing it after the result lets it exit.
  const closeInput = () => {
    if (!turn.inputOpen) return;
    turn.inputOpen = false;
    child.stdin?.end();
  };

  const review = thread.team?.role === "review";
  const onEvent = (e: NewEvent) => {
    switch (e.kind) {
      case "plan":
        if (e.callId) turn.planCalls.add(e.callId);
        turn.sawPlan = true;
        // A review runs in plan mode to stay read-only, but what it writes is a review, not a plan to approve.
        if (review) {
          if (e.text) record(id, { kind: "text", text: e.text });
        } else record(id, e);
        return;
      case "tool_result":
        // ExitPlanMode's result is Claude Code (or Seamwell) declining to start work: the card covers it.
        if (e.callId && turn.planCalls.has(e.callId)) return;
        break;
      case "text":
        turn.sawText = true;
        break;
      case "result": {
        closeInput();
        if (e.reason === "budget") turn.budgetHit = true;
        // Plan first, but no ExitPlanMode call: the plan is the agent's last message, so the card points at it.
        if (turn.permission === "plan" && !review && !e.isError && !turn.sawPlan && turn.sawText) record(id, { kind: "plan" });
        turn.sawPlan = false;
        turn.sawText = false;
        if (e.tokens && adapter.tokensAreCumulative) e = { ...e, tokens: tokenShare(id, e.tokens) };
        if (e.costUsd) {
          // Claude Code reports the session's running total, and a resumed session keeps counting.
          // Store the total on the thread and show this turn's share on the event.
          const before = getThread(id)?.costUsd ?? 0;
          const total = adapter.costIsCumulative ? Math.max(before, e.costUsd) : before + e.costUsd;
          record(id, { ...e, costUsd: total - before });
          update(id, { costUsd: total });
          if (capReached(cap, total)) turn.capHit = true;
        } else record(id, e);
        return;
      }
    }
    record(id, e);
  };
  const setSession = (sessionId: string) => {
    const cur = getThread(id);
    if (cur?.sessionId !== sessionId || cur?.forkSession) update(id, { sessionId, forkSession: undefined });
  };

  child.stdin?.on("error", () => {}); // the process may exit before reading stdin
  if (adapter.acp) {
    driveAcp(
      child,
      {
        threadId: id,
        label: adapter.label,
        login: AGENTS[adapter.id].login,
        note: AGENTS[adapter.id].note,
        cwd: thread.worktreePath,
        prompt: prompt + note,
        images: turnInput(id, prompt, attachments).images ?? [],
        sessionId: thread.sessionId,
        permission: thread.permission,
        model: thread.model,
        effort: thread.effort,
        servers: threadServers(thread, configFor),
        carryOver: () => carryOver(id),
        review,
      },
      {
        emit: onEvent,
        setSession,
        approve: async (tool, input, signal) => {
          const { requestApproval } = await import("./approvals");
          return (await requestApproval(id, tool, input, signal)).allow;
        },
      },
      (cancel) => (turn.cancel = cancel),
    )
      .catch((e) => {
        // If the agent died on its own, the exit handler has already reported it (with its stderr).
        if (procs.get(id) === child) record(id, { kind: "error", text: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        // One process per turn: once the prompt is answered (or fails), let it go.
        turn.done = true;
        child.stdin?.end();
        setTimeout(() => {
          if (procs.get(id) === child) killTree(child);
        }, 3000);
      });
  } else {
    if (adapter.caps.steer) child.stdin?.write(`${payload}\n`);
    else child.stdin?.end(payload);
    readline.createInterface({ input: child.stdout! }).on("line", (line) => {
      if (line.trim()) adapter.parse?.(line, onEvent, setSession, thread.worktreePath);
    });
  }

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
      const t = getThread(id);
      if (t?.status === "stopped") {
        record(id, { kind: "status", text: "Stopped by you" });
        bus.emit(`thread:${id}`, view(t));
      } else if (turn.budgetHit || turn.capHit) {
        // The cap stopped it: Claude Code mid-turn (budgetHit), or the turn that crossed it finished.
        // Either way nothing more runs, queued messages included, until you raise the cap.
        record(id, { kind: "status", text: t?.spendCap ? capMessage(t.spendCap) : "Stopped at the spend cap" });
        update(id, { status: turn.budgetHit ? "stopped" : "idle", capped: { at: Date.now(), interrupted: turn.budgetHit } });
      } else if (turn.done) {
        // ACP: the turn ended by Seamwell closing the agent, so its exit code says nothing. The events do.
        if (failed(id)) update(id, { status: "error" });
        else {
          update(id, { status: "idle" });
          setImmediate(() => drainQueue(id, origin));
        }
      } else if (code === 0) {
        update(id, { status: "idle" });
        setImmediate(() => drainQueue(id, origin));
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

/** Whether the thread's last turn ended in an error event (ACP turns end by being closed, not by exit code). */
function failed(id: string): boolean {
  const last = getEvents(id).findLast((e) => e.kind === "result" || e.kind === "error" || e.kind === "user");
  return last?.kind === "error" || (last?.kind === "result" && !!last.isError);
}

/** This turn's tokens, from an agent that reports session totals (Codex after a resume). */
function tokenShare(id: string, total: Tokens): Tokens {
  const prev = getThread(id)?.agentTotals;
  update(id, { agentTotals: total });
  // A smaller total means a new session started counting from zero.
  if (!prev || total.input < prev.input || total.output < prev.output) return total;
  const cached = (total.cached ?? 0) - (prev.cached ?? 0);
  return { input: total.input - prev.input, output: total.output - prev.output, ...(cached > 0 ? { cached } : {}) };
}

/** A summary of the thread so far, for an agent that starts without the conversation (a hand-off, or a session it can't reopen). */
export function carryOver(id: string): string {
  const t = getThread(id);
  const events = getEvents(id);
  // forkPrompt builds "task + last message"; strip its trailing "What to do now" heading.
  const text = forkPrompt({ agent: "codex", sessionId: undefined, title: t?.title ?? "" }, events, "");
  return text.replace(/\n\n## What to do now\n$/, "").replace(/^This continues another thread, "[^"]*"\. This worktree already has that thread's changes\./, "This continues earlier work in this worktree; its changes are already here.");
}

/**
 * Sends a message into the running turn (Claude Code's stream-json input). Claude reads it once
 * its current tool calls finish. Returns false when the turn can't take one (not running, not a
 * stream-json agent, or already finishing), in which case the caller should queue it instead.
 */
export function steer(id: string, text: string, attachments: Attachment[] = []): boolean {
  const turn = turns.get(id);
  const t = getThread(id);
  if (!turn?.inputOpen || !t) return false;
  const line = encode(t, text, attachments);
  turn.child.stdin?.write(`${line}\n`);
  record(id, userEvent(text, attachments));
  return true;
}

/**
 * Sends the oldest queued message, if the thread is idle and nothing holds the queue back
 * (a failed or stopped turn, the spend cap, archiving). Returns whether a turn started.
 */
export function drainQueue(id: string, origin: string): boolean {
  const t = getThread(id);
  if (!t || isRunning(id) || !shouldDrain(t, true)) return false;
  const { next, rest } = takeNext(t.queue);
  if (!next) return false;
  const after = update(id, { queue: rest }) ?? t;
  try {
    runTurn(after, next.text, origin, { attachments: next.attachments });
    return true;
  } catch (e) {
    update(id, { queue: [next, ...rest] });
    record(id, { kind: "error", text: `Couldn't send the queued message. ${e instanceof Error ? e.message : String(e)}` });
    return false;
  }
}

/**
 * Starts a new thread: optionally sets up its worktree first (env files, dependencies, setup script),
 * then runs the first agent turn. Setup steps appear in the thread as they happen.
 */
export function startThread(thread: Thread, prompt: string, origin: string, setup: boolean, attachments: Attachment[] = []) {
  if (!setup) return runTurn(thread, prompt, origin, { attachments });
  const id = thread.id;
  const ac = new AbortController();
  preparing.set(id, ac);
  record(id, userEvent(prompt, attachments));
  update(id, { status: "preparing" });
  record(id, { kind: "status", text: "Setting up the worktree" });

  prepareWorktree({
    repo: thread.repoPath,
    worktree: thread.worktreePath,
    base: thread.baseRef,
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
      try {
        runTurn(t, prompt, origin, { echoed: true, attachments });
      } catch (e) {
        record(id, { kind: "error", text: e instanceof Error ? e.message : String(e) });
        update(id, { status: "error" });
      }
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
  const cancel = turns.get(id)?.cancel;
  if (cancel) {
    // ACP: ask the agent to stop cleanly first, so its session is saved.
    cancel();
    setTimeout(() => {
      if (procs.get(id) === p) killTree(p);
    }, 1500);
  } else killTree(p);
  setTimeout(() => {
    if (procs.get(id) === p) killTree(p, "SIGKILL");
  }, 3000);
  return true;
}
