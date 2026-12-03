#!/usr/bin/env node
// Runs a package.json task with its environment set the same way on macOS, Linux and Windows
// (npm runs scripts with cmd.exe on Windows, which has no `VAR=x cmd`, `${VAR:-default}` or `$(mktemp)`).
//
//   node scripts/run.mjs <task> [extra args]
//
// Variables already set in your environment win over the defaults below, as `${VAR:-default}` did.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
const tmp = os.tmpdir();
const fresh = (prefix) => fs.mkdtempSync(path.join(tmp, prefix));
const or = (name, fallback) => process.env[name] || fallback;

/** Every unit test file, as `lib/*.test.ts lib/board/*.test.ts …` would expand. */
function testFiles() {
  const dirs = ["lib", "lib/board", "lib/fix", "lib/diff", "lib/triage", "lib/oauth"];
  return dirs.flatMap((d) =>
    fs
      .readdirSync(path.join(root, d))
      .filter((f) => f.endsWith(".test.ts"))
      .sort()
      .map((f) => path.join(d, f)),
  );
}

const tasks = {
  // A fresh data folder each run; never the system keychain.
  test: () => ({
    env: { SEAMWELL_SECRETS: "file", SEAMWELL_DATA: fresh("sw-test-") },
    args: ["--import", "tsx", "--test", ...testFiles()],
  }),
  // The fake-agent test server that `npm run smoke` drives.
  "dev:fake": () => ({
    env: {
      SEAMWELL_LAUNCH_TOKEN: or("SEAMWELL_LAUNCH_TOKEN", "dev-fake-token"),
      SEAMWELL_SECRETS: "file",
      SEAMWELL_DATA: or("SEAMWELL_DATA", path.join(tmp, "seamwell-dev")),
      SEAMWELL_CLAUDE_BIN: "./scripts/fake-claude.js",
      SEAMWELL_GH_BIN: "./scripts/fake-gh.js",
      SEAMWELL_DIST_DIR: or("SEAMWELL_DIST_DIR", ".next-fake"),
      SEAMWELL_WATCH_MS: or("SEAMWELL_WATCH_MS", "1500"),
    },
    args: [next, "dev", "-H", "127.0.0.1", "-p", or("SEAMWELL_PORT", "3101")],
  }),
  "dev:demo": () => ({
    env: {
      SEAMWELL_DEMO: "1",
      SEAMWELL_DEMO_AGENT: "./bin/demo-agent.cjs",
      SEAMWELL_SECRETS: "file",
      SEAMWELL_DATA: path.join(tmp, "seamwell-demo"),
    },
    args: [next, "dev", "-H", "127.0.0.1", "-p", "3100"],
  }),
  "docs:tools": () => ({
    env: { SEAMWELL_SECRETS: "file", SEAMWELL_DATA: path.join(tmp, "sw-docs") },
    args: ["--import", "tsx", "scripts/tools-doc.ts"],
  }),
  "live:check": () => ({
    env: { SEAMWELL_SECRETS: "file", SEAMWELL_DATA: fresh("sw-live-") },
    args: ["--import", "tsx", "scripts/live-check.ts"],
  }),
};

const [name, ...extra] = process.argv.slice(2);
const task = tasks[name];
if (!task) {
  console.error(`Unknown task ${name ?? "(none)"}. One of: ${Object.keys(tasks).join(", ")}`);
  process.exit(1);
}
const { env, args } = task();
const child = spawn(process.execPath, [...args, ...extra], { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
// Ctrl+C reaches the child directly (same terminal); a stop signal sent to this process is passed on.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
