import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { acpServers, acpTokens, driveAcp, PLAN_PREFIX, pickValue, resultFor, toolOf, UpdateMapper, verdict } from "./acp";
import type { NewEvent } from "./types";

test("verdict: what each permission mode lets through without asking", () => {
  assert.equal(verdict("full", "execute"), "allow");
  assert.equal(verdict("edits", "edit"), "allow");
  assert.equal(verdict("edits", "execute"), "deny");
  assert.equal(verdict("ask", "read"), "allow");
  assert.equal(verdict("ask", "execute"), "ask");
  assert.equal(verdict("ask", "fetch"), "ask");
  assert.equal(verdict("plan", "read"), "allow");
  assert.equal(verdict("plan", "edit"), "deny");
  assert.equal(verdict("plan", "execute"), "ask");
  assert.equal(verdict("plan", "switch_mode"), "deny");
  assert.equal(verdict("ask", "switch_mode"), "allow");
});

test("toolOf: ACP tool calls get Claude Code's tool names, so approval keys and cards match", () => {
  assert.deepEqual(toolOf({ kind: "execute", title: "Run tests", rawInput: { command: ["npm", "test"] } }), {
    tool: "Bash",
    kind: "execute",
    input: { command: "npm test", description: "Run tests" },
  });
  assert.equal(toolOf({ kind: "read", locations: [{ path: "/w/a.ts" }] }).input && (toolOf({ kind: "read", locations: [{ path: "/w/a.ts" }] }).input as { file_path: string }).file_path, "/w/a.ts");
  assert.equal(toolOf({ kind: "other", title: "sentry.get_issue" }).tool, "sentry.get_issue");
});

test("toolOf: paths inside the worktree show relative to it; the edit's own path wins over raw input", () => {
  // Shapes from a real Antigravity 1.5.22 run.
  const read = toolOf({ kind: "read", locations: [{ path: "/w/t1/lib/a.ts" }] }, "/w/t1");
  assert.equal((read.input as any).file_path, "lib/a.ts");
  const edit = toolOf({ kind: "edit", rawInput: { file_path: "/w/t1/lib/a.ts", Replacement: "x" } }, "/w/t1");
  assert.equal((edit.input as any).file_path, "lib/a.ts");
  assert.equal((edit.input as any).Replacement, "x");
  assert.equal((toolOf({ kind: "read", locations: [{ path: "/etc/hosts" }] }, "/w/t1").input as any).file_path, "/etc/hosts");
});

test("UpdateMapper: chunks join into one message, tool calls finish once, cost is kept", () => {
  const ev: NewEvent[] = [];
  const m = new UpdateMapper((e) => ev.push(e));
  m.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking " } });
  m.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hard" } });
  m.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } });
  m.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "there" } });
  m.update({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", title: "ls", status: "pending", rawInput: { command: "ls" } });
  m.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" });
  m.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "a.ts" } }] });
  m.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  m.update({ sessionUpdate: "usage_update", used: 10, size: 100, cost: { amount: 0.42, currency: "USD" } });
  m.update({ sessionUpdate: "plan", entries: [{ content: "Fix it", status: "in_progress" }] });
  m.update({ sessionUpdate: "plan", entries: [{ content: "Fix it", status: "in_progress" }] });
  m.flush();
  assert.deepEqual(
    ev.map((e) => e.kind),
    ["reasoning", "text", "tool_call", "tool_result", "status"],
  );
  assert.equal(ev[0].text, "Thinking hard");
  assert.equal(ev[1].text, "Hello there");
  assert.equal(ev[3].output, "a.ts");
  assert.equal(m.costUsd, 0.42);
});

test("resultFor, acpTokens, pickValue, acpServers", () => {
  assert.equal(resultFor("end_turn").isError, undefined);
  assert.equal(resultFor("refusal").isError, true);
  assert.deepEqual(acpTokens({ inputTokens: 100, outputTokens: 20, cachedReadTokens: 50 }), { input: 100, output: 20, cached: 50 });
  assert.equal(acpTokens({}), undefined);
  assert.equal(pickValue([{ value: "m-1", name: "Pro" }], "pro"), "m-1");
  assert.equal(pickValue([{ value: "default", name: "Ask" }, { value: "plan", name: "Plan" }], /plan/i), "plan");
  const s = acpServers(
    {
      sentry: { type: "stdio", command: "npx", args: ["-y", "x"], env: { T: "1" } },
      gh: { type: "http", url: "https://x", headers: { Authorization: "Bearer y" } },
    },
    false,
  );
  assert.deepEqual(s, [{ name: "sentry", command: "npx", args: ["-y", "x"], env: [{ name: "T", value: "1" }] }]);
});

/** A tiny ACP agent: offers a model option, asks permission to run a command, reports cost. */
const FAKE = `
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
let perm = 0; const log = [];
rl.on("line", (l) => {
  const m = JSON.parse(l);
  log.push(m.method || ("reply:" + m.id));
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s-new", configOptions: [{ id: "model", category: "model", type: "select", currentValue: "a", options: [{ value: "fast-1", name: "Fast" }] }] } });
  else if (m.method === "session/load") {
    send({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD REPLAY" } } } });
    send({ id: m.id, result: {} });
  }
  else if (m.method === "session/set_config_option") send({ id: m.id, result: { configOptions: [] } });
  else if (m.method === "session/prompt") {
    const sid = m.params.sessionId;
    const text = m.params.prompt[0].text;
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Got: " + text.slice(0, 40) } } } });
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", title: "rm", status: "pending", rawInput: { command: "rm -rf x" } } } });
    perm = 900; global.pid = m.id; global.sid = sid;
    send({ id: 900, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId: "c1", kind: "execute", rawInput: { command: "rm -rf x" } }, options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }] } });
  }
  else if (m.id === 900) {
    const ok = m.result.outcome.optionId === "yes";
    send({ method: "session/update", params: { sessionId: global.sid, update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: ok ? "completed" : "failed" } } });
    send({ method: "session/update", params: { sessionId: global.sid, update: { sessionUpdate: "usage_update", used: 5, size: 10, cost: { amount: 0.05, currency: "USD" } } } });
    send({ method: "session/update", params: { sessionId: global.sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "log:" + log.join(",") } } } });
    send({ id: global.pid, result: { stopReason: "end_turn", usage: { inputTokens: 7, outputTokens: 3 } } });
  }
});
`;

async function run(opts: { permission: "ask" | "edits" | "plan"; sessionId?: string; model?: string; allow?: boolean }) {
  const child = spawn(process.execPath, ["-e", FAKE], { stdio: ["pipe", "pipe", "pipe"] });
  const ev: NewEvent[] = [];
  const asked: string[] = [];
  let session = "";
  await driveAcp(
    child,
    { threadId: "t", label: "Fake", login: "fake login", cwd: "/w", prompt: "Fix the bug", images: [], sessionId: opts.sessionId, permission: opts.permission, model: opts.model, servers: {} },
    {
      emit: (e) => ev.push(e),
      setSession: (s) => (session = s),
      approve: async (tool, input) => {
        asked.push(`${tool}:${(input as { command: string }).command}`);
        return !!opts.allow;
      },
    },
    () => {},
  );
  child.kill();
  return { ev, asked, session };
}

test("driveAcp: a full turn: new session, model set, approval asked, cost and tokens on the result", async () => {
  const { ev, asked, session } = await run({ permission: "ask", model: "fast", allow: true });
  assert.equal(session, "s-new");
  assert.deepEqual(asked, ["Bash:rm -rf x"]);
  const result = ev.find((e) => e.kind === "result")!;
  assert.equal(result.costUsd, 0.05);
  assert.deepEqual(result.tokens, { input: 7, output: 3 });
  assert.equal(ev.find((e) => e.kind === "tool_result")?.isError, false);
  const log = ev.filter((e) => e.kind === "text").map((e) => e.text).join("\n");
  assert.match(log, /session\/set_config_option/, "the model was set");
});

test("driveAcp: edits mode refuses commands without asking; plan mode adds the plan instruction", async () => {
  const edits = await run({ permission: "edits" });
  assert.deepEqual(edits.asked, []);
  assert.equal(edits.ev.find((e) => e.kind === "tool_result")?.isError, true);
  assert.ok(edits.ev.some((e) => e.kind === "status" && /Refused Bash/.test(e.text ?? "")));
  // The fake says something after the refusal, so there's no "stopped after" note.
  const stopped = edits.ev.some((e) => e.kind === "status" && /stopped after Seamwell refused/.test(e.text ?? ""));
  const spokeAfter = edits.ev.slice(edits.ev.findIndex((e) => /Refused Bash/.test(e.text ?? ""))).some((e) => e.kind === "text");
  assert.equal(stopped, !spokeAfter);
  const plan = await run({ permission: "plan" });
  assert.ok(plan.ev.some((e) => e.kind === "text" && e.text?.includes(PLAN_PREFIX.slice(0, 30))));
});

test("driveAcp: a resumed thread loads its session and drops the replayed history", async () => {
  const { ev, session } = await run({ permission: "edits", sessionId: "s-old" });
  assert.equal(session, "s-old");
  assert.ok(!ev.some((e) => e.text?.includes("OLD REPLAY")));
  assert.match(ev.filter((e) => e.kind === "text").map((e) => e.text).join(), /session\/load/);
});
