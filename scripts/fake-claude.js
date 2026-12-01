#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json` used to test Patchbay without spending.
if (process.argv.includes("--version")) { console.log("0.0.0 (fake)"); process.exit(0); }
const fs = require("fs");
let prompt = "";
process.stdin.on("data", (d) => (prompt += d));
process.stdin.on("end", async () => {
  const out = (o) => console.log(JSON.stringify({ session_id: "fake-session", ...o }));
  out({ type: "system", subtype: "init", model: "fake-model" });
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "fake.txt" } }] } });
  fs.writeFileSync("fake.txt", `prompt: ${prompt}\n`);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "wrote fake.txt" }] } });
  if (prompt.includes("slow")) await new Promise((r) => setTimeout(r, 60000));
  out({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } });
  out({ type: "result", subtype: "success", total_cost_usd: 0.01, duration_ms: 5 });
});
