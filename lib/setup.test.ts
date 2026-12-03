import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createWorktree } from "./git";
import { ignoredEnvFiles, planInstall, prepareWorktree, type SetupStep } from "./setup";

/** A real git repo with one commit, plus a worktree of it, in a temp folder. */
async function fixture(files: Record<string, string>, untracked: Record<string, string> = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sw-setup-"));
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
  };
  for (const [rel, body] of Object.entries(files)) write(rel, body);
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "init");
  for (const [rel, body] of Object.entries(untracked)) write(rel, body);
  const worktree = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sw-wt-")), "wt");
  await createWorktree(repo, worktree, "sw/test");
  return { repo, worktree, git };
}

async function prepare(repo: string, worktree: string, extra: Partial<Parameters<typeof prepareWorktree>[0]> = {}) {
  const steps: SetupStep[] = [];
  const r = await prepareWorktree({ repo, worktree, onStep: (s) => steps.push(s), ...extra });
  return { steps, ...r };
}

const LOCK = JSON.stringify({ name: "app", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "app", version: "1.0.0" } } });
const PKG = JSON.stringify({ name: "app", version: "1.0.0" });

test("copies ignored .env files (nested too), never tracked ones or ones inside node_modules, and git stays clean", async () => {
  const { repo, worktree } = await fixture(
    { ".gitignore": ".env*\n!.env.example\nnode_modules\n", ".env.example": "A=example\n", "apps/web/page.ts": "x" },
    { ".env": "SECRET=1\n", ".env.local": "L=1\n", "apps/web/.env.development.local": "W=1\n", "node_modules/pkg/.env": "nope\n" },
  );
  fs.chmodSync(path.join(repo, ".env"), 0o600);
  assert.deepEqual(await ignoredEnvFiles(repo), [".env", ".env.local", "apps/web/.env.development.local"]);

  const { steps } = await prepare(repo, worktree);
  assert.match(steps[0].text, /^Copied 3 environment files: \.env, \.env\.local, apps\/web\/\.env\.development\.local$/);
  assert.equal(fs.readFileSync(path.join(worktree, ".env"), "utf8"), "SECRET=1\n");
  // Windows has no Unix file modes (the data folder is locked with icacls instead).
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(worktree, ".env")).mode & 0o777, 0o600, "keeps the file's permissions");
  assert.ok(!fs.existsSync(path.join(worktree, "node_modules")));
  // The copies are ignored, so archiving (git add -A) can never commit them.
  assert.equal(execFileSync("git", ["-C", worktree, "status", "--porcelain"]).toString(), "");
  assert.equal(steps.length, 1, "no package.json, no setup script: nothing else to report");
});

test("clones node_modules from the checkout when the lockfile matches", async () => {
  const { repo, worktree } = await fixture(
    { ".gitignore": "node_modules\n", "package.json": PKG, "package-lock.json": LOCK },
    { "node_modules/left-pad/index.js": "module.exports = 1;\n" },
  );
  const { steps } = await prepare(repo, worktree);
  assert.match(steps.at(-1)!.text, /^Cloned node_modules from your checkout in [\d.]+s \(package-lock\.json matches\)$/);
  assert.equal(fs.readFileSync(path.join(worktree, "node_modules/left-pad/index.js"), "utf8"), "module.exports = 1;\n");
});

test("installs instead when the checkout's lockfile has changed", async () => {
  const { repo, worktree } = await fixture({ ".gitignore": "node_modules\n", "package.json": PKG, "package-lock.json": LOCK }, { "node_modules/stale/x.js": "x" });
  fs.writeFileSync(path.join(repo, "package-lock.json"), LOCK.replace('"requires":true', '"requires":false'));
  const { steps } = await prepare(repo, worktree);
  assert.match(steps.at(-1)!.text, /^Installed dependencies with npm in [\d.]+s$/, JSON.stringify(steps));
  assert.ok(!fs.existsSync(path.join(worktree, "node_modules/stale")), "didn't clone the stale tree");
});

test("a missing package manager is reported, not fatal", async () => {
  const { repo, worktree } = await fixture({ "package.json": PKG, "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
  const { steps, aborted } = await prepare(repo, worktree, { env: { PATH: "/nonexistent" } });
  assert.equal(aborted, false);
  assert.deepEqual(steps.map((s) => [s.ok, s.text]), [[false, "pnpm isn't installed or isn't on the PATH, so dependencies weren't installed."]]);
});

test("picks the package manager from the lockfile and skips installs without one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-plan-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
  assert.equal(planInstall(dir), "no-lockfile");
  fs.writeFileSync(path.join(dir, "yarn.lock"), "");
  assert.deepEqual(planInstall(dir), { manager: "yarn", lockfile: "yarn.lock", args: ["install", "--frozen-lockfile", "--prefer-offline"], workspaces: true });
  fs.writeFileSync(path.join(dir, ".yarnrc.yml"), "");
  assert.deepEqual((planInstall(dir) as { args: string[] }).args, ["install", "--immutable"]);
  fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "");
  assert.equal((planInstall(dir) as { manager: string }).manager, "pnpm", "pnpm wins when both exist");
  assert.equal(planInstall(fs.mkdtempSync(path.join(os.tmpdir(), "sw-empty-"))), null);
});

test("runs .seamwell/setup.sh with the repo and worktree paths", async () => {
  const { repo, worktree } = await fixture({
    ".gitignore": "setup-ran\n",
    ".seamwell/setup.sh": 'echo "$SEAMWELL_REPO" > setup-ran\necho done\n',
  });
  const { steps } = await prepare(repo, worktree);
  assert.match(steps[0].text, /^Ran \.seamwell\/setup\.sh in [\d.]+s$/);
  assert.equal(steps[0].detail, "done");
  assert.equal(fs.readFileSync(path.join(worktree, "setup-ran"), "utf8").trim(), repo);
});

test("a failing setup script reports its output", async () => {
  const { repo, worktree } = await fixture({ ".seamwell/setup.sh": "echo 'missing DATABASE_URL' >&2\nexit 3\n" });
  const { steps } = await prepare(repo, worktree);
  assert.equal(steps[0].ok, false);
  assert.match(steps[0].text, /exit 3/);
  assert.equal(steps[0].detail, "missing DATABASE_URL");
});

test("stopping during setup kills the running command promptly", async () => {
  const { repo, worktree } = await fixture({ ".seamwell/setup.sh": "sleep 30\n" });
  const ac = new AbortController();
  const started = Date.now();
  setTimeout(() => ac.abort(), 200);
  const { aborted } = await prepare(repo, worktree, { signal: ac.signal });
  assert.equal(aborted, true);
  assert.ok(Date.now() - started < 5000, "didn't wait for the 30s sleep");
});
