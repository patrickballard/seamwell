import assert from "node:assert/strict";
import { test } from "node:test";
import { canResume, forkBranch, forkPrompt } from "./fork";
import type { ThreadEvent } from "./types";

const ev = (kind: ThreadEvent["kind"], text: string, seq: number): ThreadEvent => ({ kind, text, seq, ts: 0 });
const events = [ev("user", "Fix the checkout crash", 1), ev("text", "Looking.", 2), ev("text", "Fixed: priceId was undefined.\nAdded a test.", 3)];

test("fork: Claude Code resumes the parent's session, so the message goes as is", () => {
  const parent = { agent: "claude" as const, sessionId: "s-1", title: "Checkout" };
  assert.ok(canResume(parent));
  assert.equal(forkPrompt(parent, events, "Try a different approach"), "Try a different approach");
});

test("fork: Codex (or a thread with no session yet) gets the parent's task and last summary", () => {
  for (const parent of [{ agent: "codex" as const, sessionId: "t-1", title: "Checkout" }, { agent: "claude" as const, title: "Checkout" }]) {
    assert.ok(!canResume(parent));
    const p = forkPrompt(parent, events, "Try a different approach");
    assert.match(p, /^This continues another thread, "Checkout"\. This worktree already has that thread's changes\./);
    assert.match(p, /Its task was:\n> Fix the checkout crash/);
    assert.match(p, /Its agent's last message was:\n> Fixed: priceId was undefined\.\n> Added a test\./);
    assert.ok(!p.includes("Looking."), "only the last message");
    assert.match(p, /## What to do now\nTry a different approach$/);
  }
});

test("fork branch names follow new threads", () => {
  assert.equal(forkBranch("Checkout crash (fork)", "ab12cd34"), "sw/checkout-crash-fork-ab12cd34");
  assert.equal(forkBranch("!!!", "ab12cd34"), "sw/fork-ab12cd34");
});
