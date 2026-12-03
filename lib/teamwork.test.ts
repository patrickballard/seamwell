import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffPrompt, lastReview, reviewPrompt, reviewReply, threadSummary } from "./teamwork";
import type { ThreadEvent } from "./types";

const ev = (kind: ThreadEvent["kind"], text: string, seq: number): ThreadEvent => ({ seq, ts: seq, kind, text });
const events = [
  ev("user", "Fix the coupon crash", 1),
  ev("text", "Looking at checkout.ts", 2),
  ev("user", "Also add a test", 3),
  ev("text", "Fixed it and added a test. npm test passes.", 4),
];

test("threadSummary: the task, later asks, and the agent's last message", () => {
  const s = threadSummary(events);
  assert.equal(s.task, "Fix the coupon crash");
  assert.deepEqual(s.asks, ["Also add a test"]);
  assert.equal(s.last, "Fixed it and added a test. npm test passes.");
});

test("handoffPrompt: names both agents, quotes the work so far, and ends with what to do", () => {
  const p = handoffPrompt({ from: "claude", to: "codex", baseRef: "abcdef1234567890", events });
  assert.match(p, /taking over this task from Claude Code/);
  assert.match(p, /git diff abcdef123456/);
  assert.match(p, /> Fix the coupon crash/);
  assert.match(p, /> Also add a test/);
  assert.match(p, /Claude Code's last message:\n> Fixed it/);
  assert.match(p, /## What to do now\nCheck what's already done/);
  assert.match(handoffPrompt({ from: "claude", to: "codex", baseRef: "x", events, prompt: "Just run the tests" }), /## What to do now\nJust run the tests$/);
});

test("reviewPrompt: read-only, with the focus, task and summary", () => {
  const p = reviewPrompt({ author: "gemini", baseRef: "abc", events, focus: "rounding" });
  assert.match(p, /Gemini CLI \(API key\), another coding agent, made them/);
  assert.match(p, /Don't edit any files/);
  assert.match(p, /> rounding/);
  assert.match(p, /verdict/);
});

test("reviewReply and lastReview", () => {
  assert.equal(lastReview(events), "Fixed it and added a test. npm test passes.");
  assert.equal(lastReview([...events, ev("text", "The plan is ready.", 5)]), "Fixed it and added a test. npm test passes.\n\nThe plan is ready.");
  const r = reviewReply({ reviewer: "grok", review: "Line 4 is wrong\nAdd a test" });
  assert.match(r, /^Grok Build reviewed your changes/);
  assert.match(r, /> Line 4 is wrong\n> Add a test$/);
});
