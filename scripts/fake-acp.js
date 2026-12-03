#!/usr/bin/env node
// Stand-in for an Agent Client Protocol agent (`gemini --acp`, `opencode acp`…), used to test Seamwell's
// ACP path without spending anything. Sessions persist in this process only, which is enough because
// Seamwell resumes with session/load and ignores the replay.
// Prompt keywords:
//   "run"   asks permission to run `npm test` (an execute tool call) and reports what it was told
//   "fail"  answers the prompt with a JSON-RPC error
//   "login" answers session/new with auth_required
// Every turn adds $0.01 to the session's running cost.
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
let pending = null;
let nextId = 1000;
const say = (sid, text) => update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

function finish(sid, id, text, turns) {
  say(sid, text);
  update(sid, { sessionUpdate: "usage_update", used: 10, size: 1000, cost: { amount: 0.01 * turns, currency: "USD" } });
  send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 10 } } });
}

let turns = 0;
rl.on("line", (line) => {
  const m = JSON.parse(line);
  switch (m.method) {
    case "initialize":
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false } }, authMethods: [] } });
    case "session/new":
      if (process.env.FAKE_ACP_LOGIN) return send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
      return send({ id: m.id, result: { sessionId: "fake-" + Date.now().toString(36) } });
    case "session/load":
      turns = 1; // a previous turn happened in this session
      return send({ id: m.id, result: {} });
    case "session/set_config_option":
    case "session/set_mode":
      return send({ id: m.id, result: {} });
    case "session/prompt": {
      const sid = m.params.sessionId;
      const text = m.params.prompt.map((b) => b.text || "").join(" ");
      turns++;
      if (/\bfail\b/.test(text)) return send({ id: m.id, error: { code: -32603, message: "Model overloaded" } });
      say(sid, `Working on: ${text.split("\n")[0].slice(0, 60)}.${text.includes(".agents/skills/") ? " (skills noted)" : ""} `);
      if (/\brun\b/.test(text)) {
        update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "npm test", kind: "execute", status: "pending", rawInput: { command: "npm test" } });
        const ask = nextId++;
        pending = { ask, prompt: m.id, sid };
        return send({ id: ask, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId: "t1", kind: "execute", title: "npm test", rawInput: { command: "npm test" } }, options: [{ optionId: "a", kind: "allow_once", name: "Allow" }, { optionId: "r", kind: "reject_once", name: "Reject" }] } });
      }
      return finish(sid, m.id, "Done.", turns);
    }
    case "session/cancel":
      if (pending) send({ id: pending.prompt, result: { stopReason: "cancelled" } });
      pending = null;
      return;
    default:
      if (m.id !== undefined && pending && m.id === pending.ask) {
        const ok = m.result?.outcome?.optionId === "a";
        update(pending.sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: ok ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: ok ? "1 passing" : "denied" } }] });
        const p = pending;
        pending = null;
        return finish(p.sid, p.prompt, ok ? "Tests ran." : "Couldn't run the tests.", turns);
      }
      if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
  }
});
