#!/usr/bin/env node
// End-to-end smoke test against a running server started with `npm run dev:fake`.
// Uses real HTTP, real git worktrees and the fake agent, so it costs nothing.
// The board section also makes three unauthenticated calls to GitHub's public API.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const BASE = process.env.SMOKE_URL ?? "http://127.0.0.1:3100";
let failed = 0;
const ok = (cond, name, extra = "") => {
  console.log(`${cond ? "✔" : "✖"} ${name}${!cond && extra ? `\n    ${extra}` : ""}`);
  if (!cond) failed++;
};
const api = async (p, init = {}) => {
  const res = await fetch(BASE + p, {
    ...init,
    headers: { "Content-Type": "application/json", Origin: BASE, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
};
const post = (p, b) => api(p, { method: "POST", body: JSON.stringify(b) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const thread = async (id) => (await api(`/api/threads/${id}`)).body;
const idle = (id) => until(async () => { const t = await thread(id); return !t.thread.running && t; }, "the turn to finish");

function repo(name, commit = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pb-smoke-${name}-`));
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  if (commit) {
    fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
    git("add", ".");
    git("-c", "user.name=smoke", "-c", "user.email=smoke@example.com", "commit", "-qm", "init");
  }
  return { dir, git };
}

const main = async () => {
  console.log(`Smoke testing ${BASE}\n`);

  // Agents
  const agents = (await api("/api/agents")).body;
  ok(agents.find((a) => a.id === "claude")?.version?.includes("fake"), "server is using the fake agent", JSON.stringify(agents));

  // Input validation
  const r = repo("main");
  const empty = repo("empty", false);
  const notGit = fs.mkdtempSync(path.join(os.tmpdir(), "pb-smoke-plain-"));
  const make = (b) => post("/api/threads", { agent: "claude", permission: "edits", prompt: "quick", repoPath: r.dir, ...b });
  ok((await make({ repoPath: "relative/path" })).status === 400, "rejects a relative path");
  ok(/No folder/.test((await make({ repoPath: "/nope/nope" })).body.error), "rejects a missing folder");
  ok(/isn't inside a git repository/.test((await make({ repoPath: notGit })).body.error), "rejects a folder that isn't a repo");
  ok(/no commits/.test((await make({ repoPath: empty.dir })).body.error), "rejects a repo with no commits");
  ok(/Write a task/.test((await make({ prompt: "  " })).body.error), "rejects an empty task");

  // Happy path
  const created = await make({ title: "Smoke: happy path" });
  ok(created.status === 201 && created.body.branch.startsWith("pb/smoke-happy-path-"), "creates a thread on a pb/ branch", JSON.stringify(created.body));
  ok(!("mcpToken" in created.body), "never returns the MCP token");
  const t1 = created.body.id;
  let d = await idle(t1);
  const kinds = d.events.map((e) => e.kind).join(",");
  ok(kinds === "user,status,tool_call,tool_result,text,result", "streams the full event sequence", kinds);
  ok(d.thread.status === "idle" && d.thread.costUsd === 0.01, "finishes idle with cost recorded");
  const diff = (await api(`/api/threads/${t1}/diff`)).body;
  ok(diff.files?.[0]?.path === "fake.txt" && diff.patch.includes("+prompt: quick"), "diff shows the agent's new file");
  ok(r.git("status", "--short").trim() === "", "your own checkout is untouched");

  // Follow-up resumes the session
  ok((await post(`/api/threads/${t1}/messages`, { prompt: "again" })).status === 200, "accepts a follow-up");
  d = await idle(t1);
  ok(d.events.some((e) => e.kind === "text" && e.text === "Done (resumed)."), "follow-up resumes the agent session");

  // Busy, stop, archive guard
  const slow = (await make({ prompt: "slow task" })).body.id;
  await until(async () => (await thread(slow)).thread.running, "the slow turn to start");
  ok((await post(`/api/threads/${slow}/messages`, { prompt: "x" })).status === 409, "refuses a second message while busy");
  ok((await api(`/api/threads/${slow}`, { method: "DELETE" })).status === 409, "refuses to archive while running");
  await post(`/api/threads/${slow}/stop`, {});
  d = await idle(slow);
  ok(d.thread.status === "stopped" && d.events.at(-1).text === "Stopped by you", "stop ends the turn");

  // Approval gate (Ask me)
  const ask = (await make({ permission: "ask", prompt: "needs-approval" })).body;
  ok(ask.permission === "ask", "creates an Ask me thread");
  const req = await until(async () => (await thread(ask.id)).events.find((e) => e.kind === "approval_request"), "an approval request");
  ok(req.tool === "Bash" && req.input.command === "npm test" && req.text === "Always allow npm commands", "agent's request reaches the UI", JSON.stringify(req));
  ok((await thread(ask.id)).thread.waiting === 1, "thread shows it needs you");
  ok((await post(`/api/threads/${ask.id}/approvals`, { id: req.callId, answer: "allow" })).status === 200, "approve is accepted");
  d = await idle(ask.id);
  ok(d.events.some((e) => e.kind === "text" && e.text.includes("Approval: allow")), "the agent receives the approval");
  ok((await post(`/api/threads/${ask.id}/approvals`, { id: req.callId, answer: "allow" })).status === 409, "an answered request can't be answered again");

  await post(`/api/threads/${ask.id}/messages`, { prompt: "needs-approval again" });
  const req2 = await until(async () => (await thread(ask.id)).events.filter((e) => e.kind === "approval_request")[1], "a second request");
  await post(`/api/threads/${ask.id}/approvals`, { id: req2.callId, answer: "deny", message: "not on prod" });
  d = await idle(ask.id);
  ok(d.events.some((e) => e.kind === "text" && e.text.includes("deny (not on prod)")), "deny sends your reason to the agent");

  await post(`/api/threads/${ask.id}/messages`, { prompt: "needs-approval three" });
  const req3 = await until(async () => (await thread(ask.id)).events.filter((e) => e.kind === "approval_request")[2], "a third request");
  await post(`/api/threads/${ask.id}/approvals`, { id: req3.callId, answer: "allow_always" });
  await idle(ask.id);
  await post(`/api/threads/${ask.id}/messages`, { prompt: "needs-approval four" });
  d = await idle(ask.id);
  ok(d.events.filter((e) => e.kind === "approval_request").length === 3 && d.events.at(-2).text.includes("Approval: allow"), "always-allow skips the next prompt");

  // Archive
  const branch = ask.branch;
  const arch = await api(`/api/threads/${ask.id}`, { method: "DELETE" });
  ok(arch.status === 200 && arch.body.snapshot === true, "archive commits the agent's work", JSON.stringify(arch.body));
  ok(r.git("log", "-1", "--format=%s", branch).startsWith("Patchbay: "), "the work is on the thread's branch");
  ok(!fs.existsSync(ask.worktreePath), "the worktree is removed");
  ok(!(await api("/api/threads")).body.some((t) => t.id === ask.id), "archived threads leave the list");

  // Security
  const evil = await api("/api/threads", { method: "POST", body: "{}", headers: { Origin: "https://evil.example" } });
  ok(evil.status === 403, "blocks cross-site requests");
  // fetch() won't send a custom Host header, so use a raw request (a DNS-rebinding attack looks like this).
  const hostStatus = await new Promise((resolve, reject) => {
    const u = new URL(`${BASE}/api/threads`);
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { Host: "attacker.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  ok(hostStatus === 403, "blocks other host names", String(hostStatus));
  const mcp = await fetch(`${BASE}/api/mcp`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  ok(mcp.status === 401, "approval endpoint needs a thread token");

  // Board with a real public repo (no token)
  const bad = await api("/api/connections/github", { method: "PUT", body: JSON.stringify({ values: { repo: "nope" } }) });
  ok(bad.status === 400 && /Not saved/.test(bad.body.error), "a bad connection isn't saved");
  const good = await api("/api/connections/github", { method: "PUT", body: JSON.stringify({ values: { repo: "octocat/Hello-World" } }) });
  ok(good.status === 200 && good.body.snapshot.ok, "connects a public GitHub repo without a token", JSON.stringify(good.body).slice(0, 200));
  const board = (await api("/api/board")).body;
  ok(board.snapshots.some((s) => s.service === "github" && s.ok), "board shows the connected service");
  const item = board.inbox[0];
  if (item) {
    const pack = await post("/api/fix/context", { service: item.service, itemId: item.id });
    ok(pack.status === 200 && pack.body.prompt.includes(item.title), "builds a context pack from a live inbox item");
  }
  await api("/api/connections/github", { method: "DELETE" });
  ok(!(await api("/api/connections")).body.connections.find((c) => c.id === "github").configured, "disconnect deletes the saved connection");

  console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
};

main().catch((e) => {
  console.error(`✖ ${e.message}`);
  process.exit(1);
});
