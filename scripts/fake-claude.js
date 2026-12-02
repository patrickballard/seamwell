#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`, used to test Seamwell without spending anything.
// Prompt keywords:
//   "slow"            waits 60s before finishing (for Stop tests)
//   "needs-approval"  asks Seamwell's approval tool for permission to run `npm test`, the way
//                     Claude Code does with --permission-prompt-tool, and reports the decision
// With --resume <id> --fork-session it reports the new session as "<id>-fork".
const fs = require("fs");

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("0.0.0 (fake)");
  process.exit(0);
}
const arg = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

async function askApproval(input) {
  const cfg = JSON.parse(fs.readFileSync(arg("--mcp-config"), "utf8")).mcpServers.seamwell;
  const call = async (body) => {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: { ...cfg.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    });
    return res.status === 202 ? null : res.json();
  };
  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } } });
  await call({ jsonrpc: "2.0", method: "notifications/initialized" });
  const tools = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  if (!tools.result.tools.some((t) => t.name === "approve")) throw new Error("approve tool missing");
  const res = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "approve", arguments: { tool_name: "Bash", input, tool_use_id: "t2" } } });
  return JSON.parse(res.result.content[0].text);
}

let prompt = "";
process.stdin.on("data", (d) => (prompt += d));
process.stdin.on("end", async () => {
  // --fork-session: resume the given session under a new id, as Claude Code does.
  const forked = args.includes("--fork-session") && arg("--resume");
  const session = forked ? `${arg("--resume")}-fork` : "fake-session";
  const out = (o) => console.log(JSON.stringify({ session_id: session, ...o }));
  out({ type: "system", subtype: "init", model: "fake-model" });
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "fake.txt" } }] } });
  fs.appendFileSync("fake.txt", `prompt: ${prompt}\n`);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "wrote fake.txt" }] } });

  let note = "";
  if (prompt.includes("needs-approval")) {
    if (!arg("--permission-prompt-tool")) note = " No approval tool was configured.";
    else {
      const d = await askApproval({ command: "npm test" });
      note = d.behavior === "allow" ? " Approval: allow." : ` Approval: deny (${d.message}).`;
    }
  }
  if (prompt.includes("slow")) await new Promise((r) => setTimeout(r, 60000));
  const resumed = forked ? ` (forked from ${arg("--resume")})` : args.includes("--resume") ? " (resumed)" : "";
  out({ type: "assistant", message: { content: [{ type: "text", text: `Done${resumed}.${note}` }] } });
  out({ type: "result", subtype: "success", total_cost_usd: 0.01, duration_ms: 5 });
});
