import assert from "node:assert/strict";
import { test } from "node:test";
import { ADAPTERS, claudePermissionMode, claudeUserMessage, usesApprovals } from "./agents";
import { cleanEffort, cleanModel, modelLabel } from "./models";

const claude = ADAPTERS.claude;
const codex = ADAPTERS.codex;
const after = (args: string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

test("Claude args: stream-json in and out, and the permission mode for each of Seamwell's modes", () => {
  for (const [mode, want] of [
    ["ask", "acceptEdits"],
    ["edits", "acceptEdits"],
    ["full", "bypassPermissions"],
    ["plan", "plan"],
  ] as const) {
    const args = claude.args({ prompt: "x", permission: mode, approvalTool: usesApprovals(mode) ? "mcp__seamwell__approve" : undefined });
    assert.equal(after(args, "--permission-mode"), want, mode);
    assert.equal(after(args, "--input-format"), "stream-json");
    assert.equal(after(args, "--output-format"), "stream-json");
    assert.equal(args.includes("--permission-prompt-tool"), mode === "ask" || mode === "plan", `${mode} approval tool`);
  }
  assert.equal(claudePermissionMode("plan"), "plan");
});

test("Claude args: Default passes no model, effort or budget flags", () => {
  const args = claude.args({ prompt: "x", permission: "edits" });
  for (const f of ["--model", "--effort", "--max-budget-usd", "--resume"]) assert.ok(!args.includes(f), f);
});

test("Claude args: model, effort, budget and resume", () => {
  const args = claude.args({ prompt: "x", permission: "ask", model: "opus", effort: "high", budgetUsd: 3.5, sessionId: "s1" });
  assert.equal(after(args, "--model"), "opus");
  assert.equal(after(args, "--effort"), "high");
  assert.equal(after(args, "--max-budget-usd"), "3.50");
  assert.equal(after(args, "--resume"), "s1");
});

test("Claude input: text plus base64 image blocks in one stream-json user message", () => {
  const line = claudeUserMessage({ prompt: "What's wrong here?", images: [{ path: "/a.png", type: "image/png" }] }, () => Buffer.from("PNGDATA"));
  assert.ok(!line.includes("\n"), "one line");
  const m = JSON.parse(line);
  assert.equal(m.type, "user");
  assert.equal(m.message.role, "user");
  assert.deepEqual(m.message.content[0], { type: "text", text: "What's wrong here?" });
  assert.deepEqual(m.message.content[1], { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("PNGDATA").toString("base64") } });
});

test("Codex args: model and effort go before resume, images after the prompt argument", () => {
  const args = codex.args({ prompt: "x", permission: "edits", model: "gpt-6.2-sol", effort: "high", sessionId: "th1", imagePaths: ["/d/a.png", "/d/b.jpg"] });
  assert.deepEqual(args, [
    "exec",
    "--json",
    "--full-auto",
    "-m",
    "gpt-6.2-sol",
    "-c",
    "model_reasoning_effort=high",
    "resume",
    "th1",
    "-",
    "--image=/d/a.png",
    "--image=/d/b.jpg",
  ]);
  assert.deepEqual(codex.args({ prompt: "x", permission: "full" }), ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "-"]);
  assert.equal(codex.input({ prompt: "plain text" }), "plain text");
  assert.ok(!codex.supportsPlan && !codex.reportsCost && !codex.streamInput);
});

test("Claude parse: ExitPlanMode becomes a plan, a budget stop is marked", () => {
  const events: { kind: string; text?: string; callId?: string; reason?: string; isError?: boolean }[] = [];
  const emit = (e: (typeof events)[number]) => events.push(e);
  claude.parse(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan: "1. Do it" } }] } }), emit, () => {});
  claude.parse(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 5.1 }), emit, () => {});
  assert.deepEqual(events[0], { kind: "plan", callId: "p1", text: "1. Do it" });
  assert.equal(events[1].kind, "result");
  assert.equal(events[1].reason, "budget");
  assert.equal(events[1].isError, true);
  assert.equal(events[1].text, undefined);
});

test("Model ids: Default, list items and typed ids pass; flags and odd characters don't", () => {
  assert.equal(cleanModel(""), "");
  assert.equal(cleanModel(undefined), "");
  assert.equal(cleanModel(" opus "), "opus");
  assert.equal(cleanModel("claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(cleanModel("us.anthropic.claude-sonnet-5[1m]"), "us.anthropic.claude-sonnet-5[1m]");
  for (const bad of ["--dangerously-skip-permissions", "-m", "opus; rm -rf /", "a b", "x".repeat(101), 42]) assert.equal(cleanModel(bad), null, String(bad));
  assert.equal(cleanEffort("claude", "xhigh"), "xhigh");
  assert.equal(cleanEffort("codex", "xhigh"), null, "Codex's list stops at high");
  assert.equal(cleanEffort("codex", ""), "");
  assert.equal(modelLabel("claude", "opus"), "Opus");
  assert.equal(modelLabel("claude", "claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(modelLabel("claude", undefined), "Default model");
});
