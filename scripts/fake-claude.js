#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`, used to test Seamwell without spending anything.
// Reads the prompt as plain text, or with `--input-format stream-json` as JSON user messages (text and
// image blocks), one per line. Unknown flags are ignored.
// Prompt keywords:
//   "slow"            waits 60s before finishing (for Stop tests), or until a message arrives mid-turn
//   "needs-approval"  asks Seamwell's approval tool for permission to run `npm test`, the way
//                     Claude Code does with --permission-prompt-tool, and reports the decision
//   "expensive"       costs $2.00; with --max-budget-usd below that, stops like Claude Code at its budget
// With `--permission-mode plan` it writes nothing and presents a plan through ExitPlanMode.
// With --resume <id> --fork-session it reports the new session as "<id>-fork".
const fs = require("fs");
const readline = require("readline");

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("0.0.0 (fake)");
  process.exit(0);
}
const arg = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const streamInput = arg("--input-format") === "stream-json";
// --fork-session: resume the given session under a new id, as Claude Code does.
const forked = args.includes("--fork-session") && arg("--resume");
const session = forked ? `${arg("--resume")}-fork` : "fake-session";
const out = (o) => console.log(JSON.stringify({ session_id: session, ...o }));

async function askApproval(toolName, input) {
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
  const res = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "approve", arguments: { tool_name: toolName, input, tool_use_id: "t2" } } });
  return JSON.parse(res.result.content[0].text);
}

/** Text and image count from one stream-json user message. */
function readMessage(line) {
  const m = JSON.parse(line);
  const content = m.message?.content;
  if (typeof content === "string") return { text: content, images: 0 };
  const blocks = Array.isArray(content) ? content : [];
  return {
    text: blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n"),
    images: blocks.filter((b) => b.type === "image" && b.source?.data).length,
  };
}

// Messages that arrive mid-turn (steering) wake a "slow" wait.
const notes = [];
let wake = () => {};

async function run(prompt, images) {
  // Seamwell adds a note about the thread's skills to a session's first message (plugins-server.ts).
  // Leave it out of fake.txt, so the smoke test's file checks don't depend on which skills are on.
  prompt = prompt.replace(/\n\nSkills for this task are in \.agents\/skills\/[^\n]*$/, "");
  out({ type: "system", subtype: "init", model: arg("--model") ?? "fake-model" });
  const resumed = forked ? ` (forked from ${arg("--resume")})` : args.includes("--resume") ? " (resumed)" : "";

  if (arg("--permission-mode") === "plan") {
    const plan = `1. Read the code\n2. Make the change for: ${prompt.split("\n")[0]}\n3. Run the tests`;
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan } }] } });
    let msg = "Plan mode: not approved here.";
    if (arg("--permission-prompt-tool")) msg = await askApproval("ExitPlanMode", { plan }).then((d) => d.message ?? "allowed", () => "Seamwell's approval tool couldn't be reached.");
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "p1", content: msg, is_error: true }] } });
    out({ type: "assistant", message: { content: [{ type: "text", text: `Plan ready${resumed}.` }] } });
    out({ type: "result", subtype: "success", total_cost_usd: 0.01, duration_ms: 5 });
    return 0;
  }

  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "fake.txt" } }] } });
  fs.appendFileSync("fake.txt", `prompt: ${prompt}\n${images ? `images: ${images}\n` : ""}`);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "wrote fake.txt" }] } });

  let note = "";
  if (prompt.includes("needs-approval")) {
    if (!arg("--permission-prompt-tool")) note = " No approval tool was configured.";
    else {
      const d = await askApproval("Bash", { command: "npm test" });
      note = d.behavior === "allow" ? " Approval: allow." : ` Approval: deny (${d.message}).`;
    }
  }
  if (prompt.includes("slow") && !notes.length) await new Promise((r) => ((wake = r), setTimeout(r, 60000)));
  if (notes.length) note += ` Steered: ${notes.join(" / ")}.`;
  if (prompt.includes("expensive")) {
    const budget = Number(arg("--max-budget-usd") ?? Infinity);
    if (budget < 2) {
      out({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: budget + 0.05, duration_ms: 5 });
      return 1;
    }
  }
  out({ type: "assistant", message: { content: [{ type: "text", text: `Done${resumed}.${note}` }] } });
  out({ type: "result", subtype: "success", total_cost_usd: prompt.includes("expensive") ? 2 : 0.01, duration_ms: 5 });
  return 0;
}

if (streamInput) {
  // Like Claude Code: the first line starts the turn, later lines are read mid-turn, and the
  // process exits once the turn is done and stdin has closed.
  let started = false;
  let done;
  const finished = new Promise((r) => (done = r));
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const m = readMessage(line);
    if (!started) {
      started = true;
      run(m.text, m.images).then(done);
    } else {
      notes.push(m.text);
      wake();
    }
  });
  rl.on("close", async () => {
    if (!started) process.exit(0);
    process.exit(await finished);
  });
} else {
  let prompt = "";
  process.stdin.on("data", (d) => (prompt += d));
  process.stdin.on("end", async () => process.exit(await run(prompt, 0)));
}
