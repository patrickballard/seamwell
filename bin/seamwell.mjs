#!/usr/bin/env node
// `npx seamwell`: checks what Seamwell needs, starts the packaged server on a free local port,
// and opens it in the browser.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasCommand, killTree } from "./platform.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
const app = path.join(here, "..", "dist", "app");

const HELP = `Seamwell ${pkg.version}
Your production signals, joined up and handed to the coding agent you already pay for.

Usage
  npx seamwell [options]

Options
  --demo         Open with sample data and nothing connected. A safe first look.
  --port <n>     Port to use (default: the first free one from 3100).
  --no-open      Don't open the browser.
  -v, --version  Print the version.
  -h, --help     Show this help.

Seamwell only listens on 127.0.0.1. Your data lives in ${path.join("~", ".seamwell")}.`;

// ---- arguments ----
const args = process.argv.slice(2);
const flag = (...names) => names.some((n) => args.includes(n));
if (flag("-h", "--help")) {
  console.log(HELP);
  process.exit(0);
}
if (flag("-v", "--version")) {
  console.log(pkg.version);
  process.exit(0);
}
const known = new Set(["--demo", "--no-open", "--port"]);
const portAt = args.indexOf("--port");
for (const [i, a] of args.entries()) {
  if (i === portAt + 1 && portAt !== -1) continue;
  if (!known.has(a)) fail(`Unknown option ${a}. Run npx seamwell --help.`);
}
const demo = flag("--demo");
const open = !flag("--no-open");
let wantPort = 3100;
if (portAt !== -1) {
  wantPort = Number(args[portAt + 1]);
  if (!Number.isInteger(wantPort) || wantPort < 1 || wantPort > 65535) fail("--port needs a number between 1 and 65535.");
}

function fail(msg) {
  console.error(`\n  ${msg}\n`);
  process.exit(1);
}

// ---- requirements ----
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20 || (major === 20 && minor < 9)) fail(`Seamwell needs Node.js 20.9 or newer. You have ${process.versions.node}.`);
if (!fs.existsSync(path.join(app, "server.js"))) fail("This copy of Seamwell is incomplete (dist/app is missing). Reinstall it with npx seamwell@latest.");

// Found on PATH (with PATHEXT on Windows, where npm-installed agents are .cmd files).
const has = (cmd) => hasCommand(cmd);
if (!has("git")) fail(`Seamwell needs git. Install it from https://git-scm.com${process.platform === "win32" ? " (Git for Windows)" : ""} and try again.`);
const agents = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["agy", "Antigravity (Gemini)"],
  ["gemini", "Gemini CLI (API key)"],
  ["grok", "Grok Build"],
  ["cursor-agent", "Cursor CLI"],
  ["opencode", "OpenCode"],
]
  .filter(([cmd]) => has(cmd))
  .map(([, label]) => label);

// ---- port ----
function free(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}
async function pickPort() {
  if (portAt !== -1) {
    if (await free(wantPort)) return wantPort;
    fail(`Port ${wantPort} is in use. Pick another with --port, or leave it out to find a free one.`);
  }
  for (let p = wantPort; p < wantPort + 50; p++) if (await free(p)) return p;
  fail(`No free port between ${wantPort} and ${wantPort + 49}. Pick one with --port.`);
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const cmdArgs = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, cmdArgs, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
  } catch {}
}

// ---- start ----
const port = await pickPort();
const url = `http://127.0.0.1:${port}`;
// A new token each launch. Only the browser opened with it can use Seamwell (lib/session.ts).
const token = randomBytes(24).toString("hex");
const link = `${url}/api/session?t=${token}`;
const env = {
  ...process.env,
  SEAMWELL_LAUNCH_TOKEN: token,
  NODE_ENV: "production",
  PORT: String(port),
  HOSTNAME: "127.0.0.1",
  NEXT_TELEMETRY_DISABLED: "1",
  // Bundled dependencies ship as _modules (npm won't publish node_modules); see scripts/package.mjs.
  NODE_PATH: path.join(app, "_modules"),
  // Listen for the shutdown message below (lib/shutdown.ts).
  SEAMWELL_IPC: "1",
};
// Windows: nothing the server starts looks for programs in its current folder (often a worktree).
if (process.platform === "win32") env.NoDefaultCurrentDirectoryInExePath = "1";
if (demo) {
  env.SEAMWELL_DEMO = "1";
  // A scripted agent, so Fix with agent can be tried end to end without spending anything.
  env.SEAMWELL_DEMO_AGENT = path.join(here, "demo-agent.cjs");
  env.SEAMWELL_SECRETS = "file";
  // In your home folder, not the shared temp folder, where another user could plant links in it first.
  env.SEAMWELL_DATA = path.join(os.homedir(), ".seamwell-demo");
}

console.log(`\n  Seamwell ${pkg.version}${demo ? " (demo data)" : ""}`);
if (!agents.length && !demo) {
  console.log("  No coding agent found. Install Claude Code (https://claude.com/claude-code), Codex, Antigravity (Gemini), Grok Build, Cursor CLI or OpenCode to start threads.");
  console.log("  You can still connect services and look around, or try npx seamwell --demo.");
}
console.log("  Starting…");

// An IPC channel, so stopping asks the server to stop its agents first (Windows has no signals to forward).
const child = spawn(process.execPath, [path.join(app, "server.js")], { cwd: app, env, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true });
let log = "";
child.stdout.on("data", (d) => (log = (log + d).slice(-4000)));
child.stderr.on("data", (d) => {
  log = (log + d).slice(-4000);
  if (ready) process.stderr.write(d); // after startup, real errors should be visible
});

let ready = false;
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  // The server stops its agents, then exits (lib/shutdown.ts). Without the channel, a signal does the same elsewhere.
  try {
    if (child.connected) child.send({ type: "seamwell:shutdown" });
    else killTree(child);
  } catch {
    killTree(child);
  }
  // Backstop: if the server hasn't exited in 5 seconds, force it (and anything it started).
  setTimeout(() => killTree(child, "SIGKILL"), 5000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
if (process.platform === "win32") {
  // Ctrl+Break, and closing the console window.
  process.on("SIGBREAK", stop);
  process.on("SIGHUP", stop);
}
child.on("exit", (code, signal) => {
  if (stopping) {
    console.log("  Stopped.");
    process.exit(0);
  }
  if (!ready && code === 3) {
    // Another Seamwell (the desktop app, or another terminal) has the same data folder (lib/data-lock.ts).
    fail(log.match(/^seamwell: (.*)$/m)?.[1] ?? "Another Seamwell is using the same data folder.");
  }
  if (!ready) {
    console.error(`\n  Seamwell stopped while starting (${signal ?? `exit ${code}`}). Its output:\n\n${log}`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});

const deadline = Date.now() + 60_000;
while (!ready) {
  if (Date.now() > deadline) {
    killTree(child);
    fail(`Seamwell didn't start within 60 seconds. Its output:\n\n${log}`);
  }
  try {
    const r = await fetch(`${url}/api/agents`, { headers: { "X-Seamwell-Token": token }, signal: AbortSignal.timeout(2000) });
    if (r.ok) ready = true;
  } catch {}
  if (!ready) await new Promise((r) => setTimeout(r, 250));
}

console.log(`\n  Ready at ${url}`);
console.log(`  Open it with this link (it only works for this launch): ${link}`);
if (agents.length) console.log(`  Agents found: ${agents.join(", ")}`);
console.log("  Press Ctrl+C to stop.\n");
if (open) openBrowser(link);
