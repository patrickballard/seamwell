#!/usr/bin/env node
// Packs Seamwell exactly as npm would publish it, installs the tarball into an empty folder,
// and runs the installed `seamwell` command: demo mode, then a real thread with the fake agent.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolCommand } from "../bin/platform.mjs";

const win = process.platform === "win32";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "sw-pack-"));
let failed = 0;
const ok = (cond, name, extra = "") => {
  console.log(`${cond ? "✔" : "✖"} ${name}${!cond && extra ? `\n    ${extra}` : ""}`);
  if (!cond) failed++;
};
/** Runs a command the way Seamwell does (npm is a .cmd shim on Windows). */
const run = (bin, args, opts) => {
  const c = toolCommand(bin, args);
  return execFileSync(c.command, c.args, { ...opts, windowsVerbatimArguments: c.verbatim, windowsHide: true });
};
const npm = (args, cwd) => run("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** Every process's command line, to check nothing is left running. */
const processes = () =>
  (win
    ? execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }"], { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    : execFileSync("ps", ["-axo", "command"], { encoding: "utf8" })
  ).split(/\r?\n/);

// 1. Pack (prepack builds dist/app)
console.log("Building and packing…");
execFileSync(process.execPath, [path.join(root, "scripts", "package.mjs")], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
// --ignore-scripts: prepack already ran above, and its build log would corrupt the JSON output.
const packed = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", work], root));
const tgz = path.join(work, packed.at(0).filename);
const sizeMb = fs.statSync(tgz).size / 1048576;
ok(sizeMb < 15, `tarball is ${sizeMb.toFixed(1)} MB`, "expected under 15 MB");
const files = packed.at(0).files.map((f) => f.path);
ok(files.includes("bin/seamwell.mjs") && files.includes("dist/app/server.js"), "tarball has the command and the server");
ok(files.some((f) => f.startsWith("dist/app/_modules/next/")), "bundled dependencies are included");
ok(!files.some((f) => f.endsWith(".node")), "no native binaries");
ok(!files.some((f) => /(^|\/)(lib|app|scripts)\//.test(f) && !f.startsWith("dist/")), "no source files leak into the package");
ok(files.includes("bin/platform.mjs"), "the launcher's platform helper is included");

// 2. Install into an empty project
const proj = path.join(work, "project");
fs.mkdirSync(proj);
npm(["init", "-y"], proj);
const t0 = Date.now();
npm(["install", "--no-audit", "--no-fund", tgz], proj);
const installed = path.join(proj, "node_modules");
const extra = fs.readdirSync(installed).filter((d) => !d.startsWith(".") && d !== "seamwell");
ok(extra.length === 0, `installs with no extra dependencies in ${((Date.now() - t0) / 1000).toFixed(1)}s`, extra.join(", "));
// The command npm installed: a shell script, or on Windows a .cmd shim (run as `node <its target>`, like Seamwell runs agents).
const bin = path.join(installed, ".bin", "seamwell");
const launch = toolCommand(bin, []);
ok(!win || (launch.command === process.execPath && /seamwell[\\/]bin[\\/]seamwell\.mjs$/.test(launch.args[0] ?? "")), "finds the script behind npm's .cmd shim", JSON.stringify(launch));

// 3. Run it from an unrelated folder
const tokens = new Map();
/** Headers a browser opened with the launch link would send: the session cookie (and the token, for the API). */
const auth = (url) => {
  const token = tokens.get(url) ?? "";
  return { Origin: url, "X-Seamwell-Token": token, Cookie: `seamwell_${new URL(url).port}=${token}` };
};
function start(args, env = {}) {
  return new Promise((resolve, reject) => {
    const c = toolCommand(bin, [...args, "--no-open"]);
    const child = spawn(c.command, c.args, { cwd: os.tmpdir(), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    const timer = setTimeout(() => reject(new Error(`didn't become ready:\n${out}`)), 60_000);
    const onData = (d) => {
      out += d;
      // The link carries this launch's token; nothing answers without it.
      const m = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/api\/session\?t=([0-9a-f]+)/);
      if (m && /Ready at /.test(out)) {
        clearTimeout(timer);
        tokens.set(m[1], m[2]);
        resolve({ child, url: m[1], token: m[2], out: () => out });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (c) => reject(new Error(`exited with ${c}:\n${out}`)));
  });
}
/** Asks the server to stop (lib/shutdown.ts), as the desktop app does. The launcher exits with it. */
const shutdown = async (s) => {
  const done = new Promise((r) => (s.child.exitCode !== null || s.child.signalCode !== null ? r() : s.child.on("exit", r)));
  const r = await fetch(`${s.url}/api/shutdown`, { method: "POST", headers: auth(s.url) }).catch((e) => ({ status: String(e) }));
  await Promise.race([done, new Promise((r) => setTimeout(r, 10_000))]);
  return r.status;
};
/** Ctrl+C. Windows can't send that to another process, so there it's the shutdown request. */
const stop = (s) =>
  win
    ? shutdown(s)
    : new Promise((r) => {
        if (s.child.exitCode !== null || s.child.signalCode !== null) return r();
        s.child.on("exit", r);
        s.child.kill("SIGINT");
      });
const get = async (url, p) => {
  const r = await fetch(url + p, { headers: auth(url) });
  return { status: r.status, text: await r.text() };
};

const demo = await start(["--demo"]);
ok(/Ready at http:\/\/127\.0\.0\.1:\d+/.test(demo.out()), `--demo starts at ${demo.url}`);
const page = await get(demo.url, "/");
ok(page.status === 200 && page.text.includes("<title>Seamwell</title>"), "serves the app page");
const anon = await fetch(demo.url + "/api/board", { headers: { Origin: demo.url } });
ok(anon.status === 401, "the API needs the launch token", String(anon.status));
ok(/Open it with this link \(it only works for this launch\): http:\/\/127\.0\.0\.1:\d+\/api\/session\?t=[0-9a-f]{48}/.test(demo.out()), "prints the launch link");
const chunk = page.text.match(/\/_next\/static\/[^"']+\.js/)?.[0];
ok(!!chunk && (await get(demo.url, chunk)).status === 200, "serves its static assets", chunk ?? "no script found");
const board = JSON.parse((await get(demo.url, "/api/board")).text);
ok(board.demo === true && board.snapshots.length >= 5 && board.inbox.length > 0, `demo board has ${board.snapshots.length} tools and an inbox`);
ok(!!board.demoRepo, "demo mode creates its sample repo");
const demoAgents = JSON.parse((await get(demo.url, "/api/agents")).text);
ok(demoAgents.some((a) => a.label === "Demo agent" && a.installed), "demo mode uses the bundled demo agent");

// A second copy on the same data folder is turned away, saying where the first one is (lib/data-lock.ts).
const dup = await start(["--demo"]).then(
  (s) => (stop(s), new Error("started")),
  (e) => e,
);
ok(/already running at http:\/\/127\.0\.0\.1:\d+ with the same data folder/.test(dup.message), "a second copy on the same data folder is refused", dup.message.slice(0, 300));
// A second copy with its own data folder picks the next free port instead of failing.
const second = await start([], { SEAMWELL_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "sw-pack-second-")), SEAMWELL_SECRETS: "file" });
ok(second.url !== demo.url, `a second copy picks another port (${second.url})`);
const refused = await fetch(`${second.url}/api/shutdown`, { method: "POST", headers: { Origin: second.url } });
ok(refused.status === 401, "the shutdown request needs the launch token", String(refused.status));
const status = await shutdown(second);
ok(status === 202 && second.child.exitCode === 0, "a shutdown request stops the server and the launcher", `${status} → exit ${second.child.exitCode}`);
await stop(demo);
ok(demo.child.exitCode !== null || demo.child.signalCode !== null, win ? "stops on request" : "Ctrl+C stops it");

// 4. A real thread on the production build, with the fake agent
const data = fs.mkdtempSync(path.join(os.tmpdir(), "sw-pack-data-"));
// A copy of the fake agent under a name only this run uses, so its processes can be found later.
const agentBin = path.join(work, "fake-claude-pack.js");
fs.copyFileSync(path.join(root, "scripts", "fake-claude.js"), agentBin);
const live = await start([], {
  SEAMWELL_DATA: data,
  SEAMWELL_SECRETS: "file",
  SEAMWELL_CLAUDE_BIN: agentBin,
});
const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sw-pack-repo-"));
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe", windowsHide: true });
git("init", "-q", "-b", "main");
fs.writeFileSync(path.join(repo, "a.txt"), "hi\n");
git("add", ".");
git("-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "init");
const created = await fetch(`${live.url}/api/threads`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...auth(live.url) },
  body: JSON.stringify({ repoPath: repo, agent: "claude", permission: "edits", prompt: "quick", setup: false }),
}).then((r) => r.json());
let thread;
for (let i = 0; i < 60; i++) {
  thread = JSON.parse((await get(live.url, `/api/threads/${created.id}`)).text);
  if (!thread.thread.running && thread.events.some((e) => e.kind === "result")) break;
  await new Promise((r) => setTimeout(r, 250));
}
ok(thread.events.map((e) => e.kind).join(",") === "user,status,tool_call,tool_result,text,result", "runs an agent thread on the production build");
const diff = JSON.parse((await get(live.url, `/api/threads/${created.id}/diff`)).text);
ok(diff.files?.[0]?.path === "fake.txt", "shows its diff");
// Leave the event stream open while stopping, like a browser tab would: Ctrl+C must still stop it.
const sse = await fetch(`${live.url}/api/threads/${created.id}/events`, { headers: auth(live.url) });
const firstChunk = new TextDecoder().decode((await sse.body.getReader().read()).value);
ok(firstChunk.startsWith("event: thread"), "streams events over SSE");
// A slow turn is still running when the server stops: stopping must take the agent with it.
const slow = await fetch(`${live.url}/api/threads`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...auth(live.url) },
  body: JSON.stringify({ repoPath: repo, agent: "claude", permission: "edits", prompt: "slow", setup: false }),
}).then((r) => r.json());
let agentUp = false;
for (let i = 0; i < 40 && !agentUp; i++) {
  agentUp = processes().some((l) => l.includes("fake-claude-pack.js"));
  if (!agentUp) await new Promise((r) => setTimeout(r, 250));
}
ok(agentUp && !!slow.id, "a slow agent turn is running");
const stopStart = Date.now();
await Promise.race([stop(live), new Promise((r) => setTimeout(r, 10_000))]);
ok(live.child.exitCode !== null || live.child.signalCode !== null, `${win ? "a shutdown request" : "Ctrl+C"} stops it with an open event stream (${((Date.now() - stopStart) / 1000).toFixed(1)}s)`);
await new Promise((r) => setTimeout(r, 500));
const leftover = processes().filter((l) => l.includes(work) && (l.includes("server.js") || l.includes("fake-claude-pack.js")));
ok(leftover.length === 0, "no server or agent process is left behind", leftover.join("\n"));

fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `\n${failed} check(s) failed` : "\nAll package checks passed");
process.exit(failed ? 1 : 0);
