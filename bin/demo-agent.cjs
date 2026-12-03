#!/usr/bin/env node
// Seamwell's demo agent: a scripted stand-in for Claude Code, used by `npx seamwell --demo` so the
// whole flow (worktree, live activity, approval, diff, pull request) can be tried without an agent
// subscription and without spending anything. It speaks Claude Code's stream-json format and calls
// Seamwell's approval tool exactly as Claude Code does. It only touches the demo repo's worktree.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("Demo agent (scripted, no usage)");
  process.exit(0);
}
const arg = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? undefined : args[i + 1];
};
const PACE = Number(process.env.SEAMWELL_DEMO_PACE ?? 700);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const out = (o) => console.log(JSON.stringify({ session_id: "seamwell-demo", ...o }));
const tool = async (name, input, result) => {
  const id = `t${++n}`;
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  await sleep(PACE);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: result }] } });
  await sleep(PACE * 0.6);
};
const say = async (text) => {
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  await sleep(PACE * 1.4);
};
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");

/** Asks Seamwell's approval tool, the way Claude Code's --permission-prompt-tool does. */
async function approve(input) {
  const file = arg("--mcp-config");
  if (!file || !arg("--permission-prompt-tool")) return { behavior: "allow" };
  const cfg = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.seamwell;
  const call = async (body) => {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: { ...cfg.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    });
    return res.status === 202 ? null : res.json();
  };
  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "seamwell-demo", version: "1" } } });
  await call({ jsonrpc: "2.0", method: "notifications/initialized" });
  const res = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "approve", arguments: { tool_name: "Bash", input, tool_use_id: `b${n}` } } });
  return JSON.parse(res.result.content[0].text);
}

/** Runs the demo repo's real tests (node --test), so what the thread shows is true. */
function runTests() {
  try {
    return { ok: true, text: execFileSync(process.execPath, ["--test", "--experimental-strip-types", "lib/checkout.test.ts"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { ok: false, text: `${e.stdout ?? ""}${e.stderr ?? ""}` || String(e.message) };
  }
}

async function fixCheckout() {
  await say("The Sentry trace points at `lineItems` in lib/checkout.ts reading `plan.priceId`, and the suspect commit a3f9c1e touched the pricing table. Checking both files.");
  await tool("Read", { file_path: "lib/pricing.ts" }, read("lib/pricing.ts"));
  await tool("Read", { file_path: "lib/checkout.ts" }, read("lib/checkout.ts"));
  await say("Confirmed: the refactor renamed `priceId` to `stripePriceId` in PLANS, but checkout still reads the old name, so Stripe gets `price: undefined`. Fixing the reference and adding a regression test.");
  fs.writeFileSync("lib/checkout.ts", read("lib/checkout.ts").replace("plan.priceId", "plan.stripePriceId"));
  await tool("Edit", { file_path: "lib/checkout.ts", old_string: "price: plan.priceId", new_string: "price: plan.stripePriceId" }, "The file lib/checkout.ts has been updated.");
  fs.writeFileSync(
    "lib/checkout.test.ts",
    `import { test } from "node:test";
import assert from "node:assert/strict";
import { PLANS } from "./pricing.ts";
import { lineItems } from "./checkout.ts";

test("every plan sends a Stripe price", () => {
  for (const plan of Object.values(PLANS)) {
    assert.match(lineItems(plan)[0].price, /^price_/);
  }
});

test("team checkout keeps the seat count", () => {
  assert.equal(lineItems(PLANS.team, 5)[0].quantity, 5);
});
`,
  );
  await tool("Write", { file_path: "lib/checkout.test.ts" }, "File created successfully at: lib/checkout.test.ts");
  const d = await approve({ command: "npm test", description: "Run the test suite" });
  if (d.behavior !== "allow") {
    await say(`Understood, I won't run the tests${d.message ? ` (${d.message})` : ""}. The fix is in lib/checkout.ts and the new test is in lib/checkout.test.ts.`);
    return;
  }
  const t = runTests();
  await tool("Bash", { command: "npm test" }, t.text.trim().split("\n").slice(-8).join("\n"));
  await say(
    t.ok
      ? "Fixed.\n\n**Cause:** the pricing refactor (a3f9c1e) renamed `priceId` to `stripePriceId`, and `lineItems` in lib/checkout.ts still read the old field, so every checkout sent Stripe an undefined price.\n\n**Change:** `lineItems` now uses `plan.stripePriceId`. Added lib/checkout.test.ts, which checks every plan sends a real Stripe price. Both tests pass. Nothing pushed or deployed."
      : "The fix is in, but the tests didn't pass on this machine; the output is above. Nothing pushed or deployed.",
  );
}

async function generic(prompt) {
  await say("This is Seamwell's demo agent: it's scripted, so it makes a small, real change and explains it rather than reasoning about your task.");
  await tool("Bash", { command: "git log --oneline -3" }, execFileSync("git", ["log", "--oneline", "-3"], { encoding: "utf8" }).trim());
  const first = prompt.trim().split("\n")[0].slice(0, 120);
  fs.appendFileSync("NOTES.md", `- ${new Date().toISOString().slice(0, 10)}: ${first}\n`);
  await tool("Write", { file_path: "NOTES.md" }, "File updated: NOTES.md");
  await say(`Noted the task in NOTES.md, so the **Changes** tab has something to show. Install a real agent (Claude Code, Codex, Gemini CLI, Grok Build, OpenCode and others) and run \`npx seamwell\` without \`--demo\` to have it do the work.`);
}

/** Plan first (`--permission-mode plan`): reads, then presents a plan the way Claude Code does, through ExitPlanMode. */
async function planOnly(prompt) {
  const bug = read("lib/checkout.ts").includes("plan.priceId");
  if (bug) {
    await tool("Read", { file_path: "lib/pricing.ts" }, read("lib/pricing.ts"));
    await tool("Read", { file_path: "lib/checkout.ts" }, read("lib/checkout.ts"));
  }
  const plan = bug
    ? "## Plan\n\n1. In lib/checkout.ts, change `lineItems` to read `plan.stripePriceId`. The pricing refactor (a3f9c1e) renamed the field, so checkout sends Stripe an undefined price.\n2. Add lib/checkout.test.ts to check every plan sends a real Stripe price and that team checkout keeps its seat count.\n3. Run the tests.\n\nNothing is pushed or deployed."
    : `## Plan\n\n1. Note the task in NOTES.md: ${prompt.trim().split("\n")[0].slice(0, 100)}\n2. Show the change in the Changes tab.`;
  const id = `t${++n}`;
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "ExitPlanMode", input: { plan } }] } });
  await sleep(PACE * 0.6);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "The user reviews plans in Seamwell.", is_error: true }] } });
  await say("The plan is ready. Approve it, or tell me what to change.");
}

async function run(prompt, images = 0) {
  out({ type: "system", subtype: "init", model: arg("--model") ? `seamwell-demo (${arg("--model")})` : "seamwell-demo" });
  if (images) await say(`I can see the ${images === 1 ? "image" : `${images} images`} you attached. The demo agent doesn't act on images.`);
  const resumed = args.includes("--resume");
  const bug = read("lib/checkout.ts").includes("plan.priceId");
  if (arg("--permission-mode") === "plan") await planOnly(prompt);
  else if (bug && ((!resumed && /priceId|checkout|payment|pricing|a3f9c1e/i.test(prompt)) || /go ahead with the plan/i.test(prompt))) await fixCheckout();
  else await generic(prompt);
  out({ type: "result", subtype: "success", total_cost_usd: 0, duration_ms: 0 });
}

if (arg("--input-format") === "stream-json") {
  // Seamwell sends one JSON user message per line and closes stdin after the result.
  // Images arrive as base64 blocks; the demo only acknowledges them.
  let started;
  require("node:readline")
    .createInterface({ input: process.stdin })
    .on("line", (line) => {
      if (started || !line.trim()) return;
      const content = JSON.parse(line).message?.content;
      const blocks = Array.isArray(content) ? content : [{ type: "text", text: String(content ?? "") }];
      const images = blocks.filter((b) => b.type === "image").length;
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      started = run(text, images);
    })
    .on("close", async () => {
      await started;
      process.exit(0);
    });
} else {
  let prompt = "";
  process.stdin.on("data", (d) => (prompt += d));
  process.stdin.on("end", () => run(prompt));
}
