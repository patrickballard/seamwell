// The runtime against the fake agent (scripts/fake-claude.js): queued follow-ups, steering a running
// turn, the spend cap and plan detection, with real processes and real git worktrees. Costs nothing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Thread } from "./types";

// Must be set before the adapters load: they read the agent binary once.
process.env.SEAMWELL_CLAUDE_BIN = path.resolve("scripts/fake-claude.js");
process.env.SEAMWELL_GEMINI_BIN = path.resolve("scripts/fake-acp.js");
delete process.env.SEAMWELL_DEMO;

const load = async () => ({ ...(await import("./runtime")), ...(await import("./store")), ...(await import("./git")) });
const ORIGIN = "http://127.0.0.1:9"; // nothing listens here: these threads never reach the approval tool
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, what: string, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function makeThread(id: string, extra: Partial<Thread> = {}): Promise<Thread> {
  const { createWorktree, putThread, WORKTREES_DIR } = await load();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sw-rt-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "hi\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "init");
  const worktreePath = path.join(WORKTREES_DIR, id);
  const baseRef = await createWorktree(repo, worktreePath, `sw/${id}`);
  const now = Date.now();
  const t: Thread = {
    id,
    title: id,
    agent: "claude",
    permission: "edits",
    repoPath: repo,
    worktreePath,
    branch: `sw/${id}`,
    baseRef,
    createdAt: now,
    updatedAt: now,
    status: "idle",
    costUsd: 0,
    ...extra,
  };
  putThread(t);
  return t;
}

test("Queue: a message queued mid-turn is sent when the turn ends, and steering reaches the running turn", async () => {
  const rt = await load();
  const t = await makeThread("rtq00001");
  rt.runTurn(t, "slow first", ORIGIN);
  assert.ok(rt.isRunning(t.id));
  rt.update(t.id, { queue: [{ id: "q1", text: "second", createdAt: Date.now() }] });
  // Wait until the fake has started (its first tool call is logged), then steer.
  await until(() => rt.getEvents(t.id).some((e) => e.kind === "tool_result"), "the first tool call");
  assert.ok(rt.canSteer(t.id));
  assert.equal(rt.steer(t.id, "use tabs"), true);
  await until(() => !rt.isRunning(t.id) && !(rt.getThread(t.id)!.queue?.length) && rt.getEvents(t.id).filter((e) => e.kind === "result").length === 2, "both turns");
  const ev = rt.getEvents(t.id);
  const texts = ev.filter((e) => e.kind === "text").map((e) => e.text);
  assert.equal(texts[0], "Done. Steered: use tabs.", "the steering message reached the running turn");
  assert.equal(texts[1], "Done (resumed).", "the queued message ran as the next turn, resuming the session");
  assert.deepEqual(
    ev.filter((e) => e.kind === "user").map((e) => e.text),
    ["slow first", "use tabs", "second"],
  );
  assert.equal(rt.getThread(t.id)!.status, "idle");
  assert.equal(rt.steer(t.id, "too late"), false, "nothing to steer once the turn is over");
});

test("Queue: a failed or stopped turn leaves queued messages waiting", async () => {
  const rt = await load();
  const t = await makeThread("rtq00002");
  rt.runTurn(t, "slow", ORIGIN);
  rt.update(t.id, { queue: [{ id: "q1", text: "after", createdAt: Date.now() }] });
  await until(() => rt.getEvents(t.id).some((e) => e.kind === "tool_result"), "the agent to start");
  rt.stopTurn(t.id);
  await until(() => !rt.isRunning(t.id), "the stop");
  await sleep(100);
  const after = rt.getThread(t.id)!;
  assert.equal(after.status, "stopped");
  assert.equal(after.queue?.length, 1, "still queued");
  assert.equal(rt.drainQueue(t.id, ORIGIN), false, "a stopped thread doesn't drain");
});

test("Spend cap: Claude Code's budget stop ends the thread cleanly and holds the queue", async () => {
  const rt = await load();
  const t = await makeThread("rtc00001", { spendCap: 1 });
  rt.runTurn(t, "expensive task", ORIGIN);
  rt.update(t.id, { queue: [{ id: "q1", text: "next", createdAt: Date.now() }] });
  await until(() => !rt.isRunning(t.id), "the turn");
  await sleep(100);
  const after = rt.getThread(t.id)!;
  assert.equal(after.status, "stopped");
  assert.equal(after.capped?.interrupted, true);
  assert.ok(after.costUsd >= 1);
  assert.equal(after.queue?.length, 1, "queued messages wait for a higher cap");
  const ev = rt.getEvents(t.id);
  assert.ok(ev.some((e) => e.kind === "status" && e.text === "Stopped at the $1 spend cap"));
  assert.ok(ev.some((e) => e.kind === "result" && e.reason === "budget"));
  assert.ok(!ev.some((e) => e.kind === "error"), "not reported as a crash");
  assert.throws(() => rt.runTurn(rt.getThread(t.id)!, "more", ORIGIN), rt.CapError);
});

test("Spend cap: a turn that ends past the cap stops what comes next", async () => {
  const rt = await load();
  const t = await makeThread("rtc00002", { spendCap: 0.01 });
  rt.runTurn(t, "cheap", ORIGIN); // the fake reports $0.01
  rt.update(t.id, { queue: [{ id: "q1", text: "next", createdAt: Date.now() }] });
  await until(() => !rt.isRunning(t.id), "the turn");
  await sleep(100);
  const after = rt.getThread(t.id)!;
  assert.equal(after.status, "idle", "the turn itself finished");
  assert.equal(after.capped?.interrupted, false);
  assert.equal(after.queue?.length, 1);
  assert.ok(rt.getEvents(t.id).some((e) => e.text === "Stopped at the $0.01 spend cap"));
});

test("Plan first: the agent's ExitPlanMode becomes a plan card and nothing is written", async () => {
  const rt = await load();
  const t = await makeThread("rtp00001", { permission: "plan", planNext: "ask" });
  rt.runTurn(t, "add dark mode", ORIGIN);
  await until(() => !rt.isRunning(t.id), "the plan");
  const ev = rt.getEvents(t.id);
  const plan = ev.find((e) => e.kind === "plan");
  assert.ok(plan?.text?.includes("add dark mode"));
  assert.ok(!ev.some((e) => e.kind === "tool_result" && e.callId === plan?.callId), "the declined ExitPlanMode result is hidden");
  assert.ok(!fs.existsSync(path.join(t.worktreePath, "fake.txt")), "plan mode writes nothing");
  assert.equal(rt.getThread(t.id)!.status, "idle");
});

test("ACP: a turn runs, asks for approval, reports cost, and a follow-up resumes the session", async () => {
  const rt = await load();
  const { pending } = await import("./pending");
  const { respond } = await import("./approvals");
  const t = await makeThread("rtacp001", { agent: "gemini", permission: "ask", plugins: ["skill-verify"] });
  rt.runTurn(t, "run the tests", ORIGIN);
  await until(() => [...pending.values()].some((p) => p.threadId === t.id), "the approval request");
  const ask = [...pending.values()].find((p) => p.threadId === t.id)!;
  assert.equal(ask.key, "Bash(exact):npm test", "approval keys match Claude Code's");
  respond(t.id, ask.id, "allow");
  await until(() => !rt.isRunning(t.id), "the first turn");
  const one = rt.getThread(t.id)!;
  assert.equal(one.status, "idle");
  assert.match(one.sessionId ?? "", /^fake-/);
  assert.equal(one.costUsd, 0.01);
  const ev = rt.getEvents(t.id);
  assert.ok(ev.some((e) => e.kind === "tool_result" && e.output === "1 passing" && !e.isError));
  const texts = ev.filter((e) => e.kind === "text").map((e) => e.text);
  assert.match(texts[0] ?? "", /^Working on: run the tests/, "text before the tool call is its own message");
  assert.equal(texts[1], "Tests ran.");
  assert.match(texts[0] ?? "", /\(skills noted\)/, "a fresh session is pointed at its skills");

  rt.runTurn(rt.getThread(t.id)!, "and again", ORIGIN);
  await until(() => !rt.isRunning(t.id), "the second turn");
  const two = rt.getThread(t.id)!;
  assert.equal(two.sessionId, one.sessionId, "the session was resumed");
  assert.equal(two.status, "idle");
  assert.equal(two.costUsd, 0.02, "cumulative cost: this turn added a cent");
  const last = rt.getEvents(t.id).filter((e) => e.kind === "text").at(-1)!;
  assert.ok(!last.text?.includes("(skills noted)"), "a resumed session isn't told again");
});

test("ACP: a failed prompt leaves the thread in error, and queued messages wait", async () => {
  const rt = await load();
  const t = await makeThread("rtacp002", { agent: "gemini", permission: "edits" });
  rt.runTurn(t, "fail please", ORIGIN);
  rt.update(t.id, { queue: [{ id: "q1", text: "next", createdAt: Date.now() }] });
  await until(() => !rt.isRunning(t.id), "the turn");
  assert.equal(rt.getThread(t.id)!.status, "error");
  assert.equal(rt.getThread(t.id)!.queue?.length, 1, "the queue holds after a failure");
  assert.ok(rt.getEvents(t.id).some((e) => e.kind === "error" && /Model overloaded/.test(e.text ?? "")));
});
