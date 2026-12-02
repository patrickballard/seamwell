import fs from "node:fs";
import { PrError, fixCiPrompt, publish } from "./pr";
import { addressCommentsPrompt, fetchComments, pendingComments } from "./pr-comments";
import { bus, isRunning, record, refreshPr, runTurn, update } from "./runtime";
import { getThread, listThreads } from "./store";
import type { PrWatch, Thread } from "./types";

/**
 * Sending CI failures and review comments to the agent, by hand (Fix CI, Address comments) or on
 * its own (Watch PR). Watching is opt-in per thread, never runs in Full auto, gives up after
 * three automatic turns per pull request, and only pushes when you ticked "push automatically".
 */

export const MAX_ATTEMPTS = 3;
// Once a minute. The fake-agent test server checks faster (SEAMWELL_WATCH_MS) so the smoke test needn't wait.
const TICK_MS = Number(process.env.SEAMWELL_WATCH_MS) || 60_000;

/** Identifies a CI failure: the commit plus the failing check names. A new push that fails again is a new failure. */
export function ciKey(t: Thread): string | undefined {
  const failing = t.pr?.ci?.checks.filter((c) => c.state === "fail").map((c) => c.name) ?? [];
  if (t.pr?.ci?.state !== "failing" || !failing.length) return undefined;
  return `${t.pr.head ?? ""}:${failing.sort().join("|")}`;
}

/** Sends the failing checks and their log tails to the agent. Returns the check names. */
export async function sendFixCi(t: Thread, origin: string): Promise<string[]> {
  if (!t.pr) throw new PrError("Open a pull request first.", 409);
  t = await refreshPr(t);
  const failing = t.pr?.ci?.checks.filter((c) => c.state === "fail") ?? [];
  if (!failing.length) throw new PrError(t.pr?.ci?.error ? `Couldn't read CI: ${t.pr.ci.error}` : "No checks are failing right now.", 409);
  const prompt = await fixCiPrompt(t.pr!, failing, t.worktreePath);
  runTurn(t, prompt, origin);
  // Watching shouldn't send the same failure again.
  const w = getThread(t.id)?.watch;
  if (w) update(t.id, { watch: { ...w, ciKey: ciKey(t) } });
  return failing.map((c) => c.name);
}

/** Sends every review comment the agent hasn't seen yet as one follow-up. Returns how many. */
export async function sendComments(t: Thread, origin: string, opts: { trustedOnly?: boolean; only?: string[] } = {}): Promise<number> {
  if (!t.pr || t.pr.state !== "open") throw new PrError("There's no open pull request.", 409);
  const { items, error } = await fetchComments(t.pr, t.worktreePath);
  if (error) throw new PrError(`Couldn't read the review comments: ${error}`, 502);
  // On its own, Watch PR only sends comments from people with write access: on a public repo anyone
  // can comment, and the agent acts on what it's sent. Others wait for you to send them.
  // `only`: Watch PR sends just the comments that arrived since it was turned on. The ones that were
  // already there are left for you to send with the button, as the docs say.
  const pending = pendingComments(items, t.pr.addressed).filter((c) => (!opts.trustedOnly || c.trusted) && (!opts.only || opts.only.includes(c.id)));
  if (!pending.length) throw new PrError("There are no new review comments.", 409);
  runTurn(t, addressCommentsPrompt(t.pr, pending), origin);
  const cur = getThread(t.id) ?? t;
  // Keep the list bounded: only ids still on the PR matter.
  const live = new Set(items.map((c) => c.id));
  const addressed = [...(cur.pr?.addressed ?? []).filter((id) => live.has(id)), ...pending.map((c) => c.id)];
  const sent = new Set(pending.map((c) => c.id));
  const left = pendingComments(items, t.pr.addressed).filter((c) => !sent.has(c.id));
  update(t.id, { pr: { ...cur.pr!, addressed, comments: { pending: left.map((c) => c.id), trusted: left.filter((c) => c.trusted).map((c) => c.id) } } });
  return pending.length;
}

/* ---------- Watch PR ---------- */

const g = globalThis as unknown as { __swWatch?: { origin: string; timer: NodeJS.Timeout; ticking: boolean } };

/** Starts the once-a-minute watcher if it isn't running. `origin` is this server's URL, for the approval tool. */
export function ensureWatcher(origin: string) {
  if (g.__swWatch) {
    g.__swWatch.origin = origin;
    return;
  }
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  g.__swWatch = { origin, timer, ticking: false };
  bus.on("turn-end", (id: string) => setImmediate(() => void afterTurn(id)));
}

async function tick() {
  const w = g.__swWatch;
  if (!w || w.ticking) return;
  w.ticking = true;
  try {
    for (const t of listThreads()) {
      if (!t.watch?.on) continue;
      try {
        await checkThread(t, w.origin);
      } catch (e) {
        record(t.id, { kind: "error", text: `Watching the pull request failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  } finally {
    w.ticking = false;
  }
}

function stopWatching(t: Thread, why: string, note?: string) {
  update(t.id, { watch: { ...t.watch!, on: false, busy: undefined, stopped: why } });
  if (note) record(t.id, { kind: "status", text: note });
}

/**
 * What watching should do about a refreshed PR: Fix CI for a failure it hasn't acted on (a new
 * failing check, or the same one failing on a new commit), else Address comments for comments
 * that arrived after watching started and weren't sent yet. "capped" once three automatic turns
 * were spent on this PR.
 */
export function nextAction(t: Thread): { action: "ci" | "comments" | "capped" | null; watch: PrWatch; key?: string; fresh: string[] } {
  let watch: PrWatch = t.watch!;
  if (t.pr && watch.prNumber !== t.pr.number) watch = { ...watch, prNumber: t.pr.number, attempts: 0 };
  const key = ciKey(t);
  const seen = new Set([...(watch.seen ?? []), ...(t.pr?.addressed ?? [])]);
  const fresh = (t.pr?.comments?.trusted ?? []).filter((id) => !seen.has(id));
  const wanted = key && key !== watch.ciKey ? "ci" : fresh.length ? "comments" : null;
  if (wanted && watch.attempts >= MAX_ATTEMPTS) return { action: "capped", watch, key, fresh };
  return { action: wanted, watch, key, fresh };
}

/** One look at a watched thread's pull request: sends Fix CI or Address comments when something new needs it. */
export async function checkThread(t: Thread, origin: string): Promise<"ci" | "comments" | "capped" | null> {
  if (!t.watch?.on || t.archived || isRunning(t.id) || !fs.existsSync(t.worktreePath)) return null;
  if (t.permission === "full") {
    stopWatching(t, "Watching doesn't run in Full auto.");
    return null;
  }
  if (!t.pr || t.pr.state !== "open") {
    stopWatching(t, t.pr?.state === "merged" ? "The pull request was merged." : "The pull request is closed.");
    return null;
  }
  t = await refreshPr(t);
  if (t.pr?.state !== "open") {
    stopWatching(t, t.pr?.state === "merged" ? "The pull request was merged." : "The pull request is closed.");
    return null;
  }
  const { action, watch, key, fresh } = nextAction(t);
  if (!action) return null;

  if (action === "capped") {
    stopWatching(
      { ...t, watch },
      `Stopped after ${MAX_ATTEMPTS} automatic attempts.`,
      `Stopped watching the pull request after ${MAX_ATTEMPTS} automatic attempts. Check it yourself, then turn watching on again if you want.`,
    );
    return "capped";
  }
  const attempt = watch.attempts + 1;
  update(t.id, { watch: { ...watch, attempts: attempt, busy: action, stopped: undefined } });
  t = getThread(t.id)!;
  record(t.id, {
    kind: "status",
    text:
      action === "ci"
        ? `Checks failed on #${t.pr!.number}, so Seamwell sent them to the agent (automatic attempt ${attempt} of ${MAX_ATTEMPTS}).`
        : `New review comments on #${t.pr!.number}, so Seamwell sent them to the agent (automatic attempt ${attempt} of ${MAX_ATTEMPTS}).`,
  });
  try {
    if (action === "ci") await sendFixCi(t, origin);
    else await sendComments(t, origin, { trustedOnly: true, only: fresh });
  } catch (e) {
    const cur = getThread(t.id)!;
    // Don't retry the same thing every minute: it waits for the next new failure or comment.
    update(t.id, { watch: { ...cur.watch!, busy: undefined, ...(action === "ci" ? { ciKey: key } : { seen: [...(cur.watch!.seen ?? []), ...fresh] }) } });
    record(t.id, { kind: "error", text: `Couldn't send it to the agent: ${e instanceof Error ? e.message : String(e)}` });
  }
  return action;
}

/** After an automatic turn: push the fix if you asked for that, otherwise leave Push changes to you. */
export async function afterTurn(id: string) {
  const t = getThread(id);
  if (!t?.watch?.busy) return;
  const what = t.watch.busy;
  update(id, { watch: { ...t.watch, busy: undefined } });
  if (t.status !== "idle" || !t.pr || t.pr.state !== "open") return;
  if (!t.watch.autoPush) {
    record(id, { kind: "status", text: "The agent has finished. Check its changes, then push them to the pull request." });
    return;
  }
  try {
    await publish(t, { title: what === "ci" ? "Fix CI" : "Address review comments", body: "" });
    update(id, { pushedAt: Date.now() });
    record(id, { kind: "status", text: `Pushed the agent's changes to #${t.pr.number}.` });
  } catch (e) {
    record(id, { kind: "error", text: `Couldn't push automatically: ${e instanceof Error ? e.message : String(e)}` });
  }
}
