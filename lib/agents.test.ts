import assert from "node:assert/strict";
import { test } from "node:test";
import { ADAPTERS, carriedMode, claudePermissionMode, claudeUserMessage, permissionFor, unwrapShell, usesApprovals } from "./agents";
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
    "--sandbox",
    "workspace-write",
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
  assert.equal(codex.input!({ prompt: "plain text" }), "plain text");
  assert.ok(!codex.caps.approvals && !codex.caps.cost && !codex.caps.steer);
});

test("Codex args: plan runs in a read-only sandbox, never --full-auto (removed in Codex 0.17x)", () => {
  const plan = codex.args({ prompt: "x", permission: "plan" });
  assert.equal(after(plan, "--sandbox"), "read-only");
  for (const p of ["edits", "ask", "plan", "full"] as const) assert.ok(!codex.args({ prompt: "x", permission: p }).includes("--full-auto"), p);
});

test("Codex parse: file changes and MCP calls finish, item errors are warnings, turn.failed is a failed result", () => {
  const ev: { kind: string; callId?: string; isError?: boolean; text?: string; output?: string; tool?: string }[] = [];
  const emit = (e: (typeof ev)[number]) => ev.push(e);
  const p = (o: object) => codex.parse!(JSON.stringify(o), emit, () => {});
  p({ type: "item.completed", item: { id: "f1", type: "file_change", status: "completed", changes: [{ path: "a.ts", kind: "update" }] } });
  p({ type: "item.started", item: { id: "m1", type: "mcp_tool_call", server: "sentry", tool: "get_issue", arguments: { id: 1 } } });
  p({ type: "item.completed", item: { id: "m1", type: "mcp_tool_call", status: "completed", result: { content: [{ type: "text", text: "ok" }] } } });
  p({ type: "item.completed", item: { id: "e1", type: "error", message: "Retrying" } });
  p({ type: "turn.failed", error: { message: "Quota exceeded" } });
  assert.deepEqual(ev.map((e) => e.kind), ["tool_call", "tool_result", "tool_call", "tool_result", "status", "result"]);
  assert.equal(ev[1].output, "update a.ts");
  assert.equal(ev[2].tool, "sentry.get_issue");
  assert.equal(ev[3].output, "ok");
  assert.equal(ev[5].isError, true);
  assert.equal(ev[5].text, "Quota exceeded");
});

test("Codex parse: commands without the login-shell wrapper, edits as worktree-relative paths", () => {
  // Shapes from a real Codex 0.173 run.
  const ev: { tool?: string; input?: any; output?: string }[] = [];
  const p = (o: object) => codex.parse!(JSON.stringify(o), (e) => ev.push(e), () => {}, "/w/t1");
  p({ type: "item.started", item: { id: "c1", type: "command_execution", command: `/bin/zsh -lc "sed -n '1,240p' lib/a.ts && echo \\"hi\\""` } });
  p({ type: "item.started", item: { id: "c2", type: "command_execution", command: "/bin/zsh -lc 'npm test'" } });
  p({ type: "item.completed", item: { id: "f1", type: "file_change", status: "completed", changes: [{ path: "/w/t1/lib/a.ts", kind: "update" }, { path: "/w/t1/lib/b.ts", kind: "add" }] } });
  assert.equal(ev[0].input.command, `sed -n '1,240p' lib/a.ts && echo "hi"`);
  assert.equal(ev[1].input.command, "npm test");
  assert.equal(ev[2].tool, "Edit");
  assert.equal(ev[2].input.file_path, "lib/a.ts, lib/b.ts");
  assert.equal(ev[3].output, "update lib/a.ts\nadd lib/b.ts");
  assert.equal(unwrapShell("bash -lc 'echo '\\''x'\\'''"), "echo 'x'");
  assert.equal(unwrapShell("npm test"), "npm test");
  assert.equal(unwrapShell(["git", "status"]), "git status");
});

test("carriedMode: Codex's Edits only runs commands, so agents that would refuse them get Ask me", () => {
  assert.equal(carriedMode("codex", "antigravity", "edits"), "ask");
  assert.equal(carriedMode("codex", "claude", "edits"), "ask");
  assert.equal(carriedMode("antigravity", "codex", "edits"), "edits");
  assert.equal(carriedMode("claude", "gemini", "edits"), "edits");
  assert.equal(carriedMode("codex", "antigravity", "plan"), "plan");
  assert.equal(carriedMode("antigravity", "codex", "ask"), "edits");
});

test("permissionFor: modes an agent can't do fall back to edits", () => {
  assert.equal(permissionFor("codex", "ask"), "edits");
  assert.equal(permissionFor("codex", "plan"), "plan");
  assert.equal(permissionFor("gemini", "ask"), "ask");
  assert.equal(permissionFor("claude", "plan"), "plan");
  assert.equal(permissionFor("opencode", "full"), "full");
  assert.equal(permissionFor("grok", "nonsense"), "edits");
});

test("ACP agents start their own ACP server", () => {
  assert.deepEqual(ADAPTERS.gemini.args({ prompt: "x", permission: "edits" }), ["--acp"]);
  assert.deepEqual(ADAPTERS.antigravity.args({ prompt: "x", permission: "edits" }), ["acp"]);
  assert.deepEqual(ADAPTERS.grok.args({ prompt: "x", permission: "edits" }), ["agent", "stdio"]);
  assert.deepEqual(ADAPTERS.opencode.args({ prompt: "x", permission: "edits" }), ["acp"]);
  assert.equal(ADAPTERS.antigravity.bin, "agy");
  for (const a of ["gemini", "antigravity", "grok", "cursor", "opencode"] as const) assert.ok(ADAPTERS[a].acp, a);
});

test("Claude parse: ExitPlanMode becomes a plan, a budget stop is marked", () => {
  const events: { kind: string; text?: string; callId?: string; reason?: string; isError?: boolean }[] = [];
  const emit = (e: (typeof events)[number]) => events.push(e);
  claude.parse!(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan: "1. Do it" } }] } }), emit, () => {});
  claude.parse!(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 5.1 }), emit, () => {});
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
  assert.equal(cleanEffort("codex", "xhigh"), "xhigh", "Codex 0.17x takes xhigh");
  assert.equal(cleanEffort("codex", "max"), null, "not every level");
  assert.equal(cleanEffort("codex", ""), "");
  assert.equal(modelLabel("claude", "opus"), "Opus");
  assert.equal(modelLabel("claude", "claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(modelLabel("claude", undefined), "Default model");
});
