import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkpointPrefix, createCheckpoint, deleteCheckpoints, listCheckpointRefs, restoreCheckpoint, snapshotState } from "./checkpoints";
import { createWorktree, forkWorktree, worktreeDiff } from "./git";

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `sw-cp-${name}-`));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
// Git for Windows checks files out with CRLF line endings (core.autocrlf=true), restores included.
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n");
const write = (dir: string, f: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), text);
};
const exists = (dir: string, f: string) => fs.existsSync(path.join(dir, f));

/** A repo with a tracked file, a tracked folder and a .gitignore, plus a thread worktree with ignored files in it. */
async function setup() {
  const repo = tmp("repo");
  sh(repo, "init", "-q", "-b", "main");
  write(repo, "README.md", "hi\n");
  write(repo, "src/app.ts", "export const a = 1;\n");
  write(repo, ".gitignore", ".env*\nnode_modules\n");
  sh(repo, "add", ".");
  sh(repo, ...ID, "commit", "-qm", "init");
  const wt = path.join(tmp("wt"), "t1");
  await createWorktree(repo, wt, "sw/test-t1");
  write(wt, ".env.local", "SECRET=1\n");
  write(wt, "node_modules/dep/index.js", "module.exports = 1;\n");
  return { repo, wt };
}

const state = (wt: string) => ({
  head: sh(wt, "rev-parse", "HEAD"),
  branch: sh(wt, "rev-parse", "--abbrev-ref", "HEAD"),
  index: sh(wt, "ls-files", "--stage"),
  status: sh(wt, "status", "--porcelain"),
});

test("a checkpoint holds tracked changes and untracked files, never ignored ones, and moves nothing", async () => {
  const { repo, wt } = await setup();
  write(wt, "src/app.ts", "export const a = 2;\n");
  write(wt, "notes/new.md", "untracked\n");
  fs.rmSync(path.join(wt, "README.md"));
  const before = state(wt);

  const commit = createCheckpoint(wt, "t1", 3);
  assert.deepEqual(state(wt), before, "HEAD, branch, index and status are untouched");
  assert.equal(sh(repo, "rev-parse", `${checkpointPrefix("t1")}3`), commit, "the ref is visible from the main checkout");
  assert.equal(sh(repo, "rev-parse", `${commit}^`), before.head, "a child of HEAD");
  const files = sh(repo, "ls-tree", "-r", "--name-only", commit).split("\n");
  assert.deepEqual(files.sort(), [".gitignore", "notes/new.md", "src/app.ts"]);
  assert.equal(sh(repo, "show", `${commit}:src/app.ts`), "export const a = 2;");
  assert.ok(!files.some((f) => f.startsWith(".env") || f.startsWith("node_modules")), "ignored files are left out");
  assert.equal(sh(repo, "branch", "--list", "sw/*"), "+ sw/test-t1", "no branch was created");
});

test("restore puts files back, removes new untracked files, leaves ignored files alone, and can be undone", async () => {
  const { wt } = await setup();
  write(wt, "draft.txt", "before the turn\n");
  const cp = createCheckpoint(wt, "t2", 1);
  const head = sh(wt, "rev-parse", "HEAD");
  const index = sh(wt, "ls-files", "--stage");

  // The agent's turn: edits, deletes, new files and folders, a new ignored file, and an edit to an ignored one.
  write(wt, "src/app.ts", "export const a = 99;\n");
  fs.rmSync(path.join(wt, "README.md"));
  fs.rmSync(path.join(wt, "draft.txt"));
  write(wt, "src/extra/deep.ts", "new\n");
  write(wt, "scratch.txt", "new\n");
  write(wt, ".env.local", "SECRET=2\n");
  write(wt, "node_modules/dep/new.js", "x\n");
  const after = snapshotState(wt, "the agent's state");

  const res = restoreCheckpoint(wt, "t2", cp);
  assert.equal(read(wt, "src/app.ts"), "export const a = 1;\n");
  assert.equal(read(wt, "README.md"), "hi\n", "deleted tracked file is back");
  assert.equal(read(wt, "draft.txt"), "before the turn\n", "deleted untracked file is back");
  assert.ok(!exists(wt, "scratch.txt") && !exists(wt, "src/extra"), "new files and the folders they left empty are gone");
  assert.equal(read(wt, ".env.local"), "SECRET=2\n", "ignored files are never touched");
  assert.ok(exists(wt, "node_modules/dep/new.js") && exists(wt, "node_modules/dep/index.js"));
  assert.equal(sh(wt, "rev-parse", "HEAD"), head, "HEAD didn't move");
  assert.equal(sh(wt, "ls-files", "--stage"), index, "the real index is untouched");
  assert.deepEqual([res.written, res.removed], [3, 2]);
  assert.equal(sh(wt, "rev-parse", `${checkpointPrefix("t2")}before-restore`), res.undo);
  assert.equal(sh(wt, "rev-parse", `${res.undo}^{tree}`), sh(wt, "rev-parse", `${after}^{tree}`), "the undo point is the state before restoring");

  // Undo restore: back to the agent's state.
  restoreCheckpoint(wt, "t2", res.undo);
  assert.equal(read(wt, "src/app.ts"), "export const a = 99;\n");
  assert.equal(read(wt, "scratch.txt"), "new\n");
  assert.equal(read(wt, "src/extra/deep.ts"), "new\n");
  assert.ok(!exists(wt, "README.md") && !exists(wt, "draft.txt"));
  assert.equal(read(wt, ".env.local"), "SECRET=2\n");
});

test("restore keeps file modes and handles a file turning into a folder", async () => {
  const { wt } = await setup();
  write(wt, "run.sh", "#!/bin/sh\n");
  fs.chmodSync(path.join(wt, "run.sh"), 0o755);
  write(wt, "thing", "a file\n");
  const cp = createCheckpoint(wt, "t3", 1);
  fs.rmSync(path.join(wt, "thing"));
  write(wt, "thing/inside.txt", "now a folder\n");
  fs.chmodSync(path.join(wt, "run.sh"), 0o644);
  restoreCheckpoint(wt, "t3", cp);
  assert.equal(read(wt, "thing"), "a file\n");
  // Windows has no Unix file modes (the data folder is locked with icacls instead).
  if (process.platform !== "win32") assert.ok(fs.statSync(path.join(wt, "run.sh")).mode & 0o100, "executable bit restored");
});

test("checkpoint refs are deleted with the thread", async () => {
  const { repo, wt } = await setup();
  createCheckpoint(wt, "t4", 1);
  createCheckpoint(wt, "t4", 5);
  createCheckpoint(wt, "other", 1);
  restoreCheckpoint(wt, "t4", sh(wt, "rev-parse", `${checkpointPrefix("t4")}1`));
  assert.equal(listCheckpointRefs(repo, "t4").length, 3, "two turns and the undo point");
  assert.equal(deleteCheckpoints(repo, "t4"), 3);
  assert.deepEqual(listCheckpointRefs(repo, "t4"), []);
  assert.equal(listCheckpointRefs(repo, "other").length, 1, "other threads keep theirs");
  assert.equal(deleteCheckpoints(repo, "t4"), 0);
});

test("diff scopes: since a checkpoint, between two checkpoints, and uncommitted", async () => {
  const { wt } = await setup();
  write(wt, "one.txt", "turn one\n");
  const cp1 = createCheckpoint(wt, "t5", 1);
  write(wt, "two.txt", "turn two\n");
  sh(wt, ...ID, "add", "two.txt");
  sh(wt, ...ID, "commit", "-qm", "agent commit");
  const cp2 = createCheckpoint(wt, "t5", 2);
  write(wt, "three.txt", "turn three\n");

  const last = await worktreeDiff(wt, cp2);
  assert.deepEqual(last.files.map((f) => f.path), ["three.txt"], "last turn: only what changed since its checkpoint");
  const turn = await worktreeDiff(wt, cp1, cp2);
  assert.deepEqual(turn.files.map((f) => f.path), ["two.txt"], "one turn: between its checkpoint and the next");
  const uncommitted = await worktreeDiff(wt, "HEAD");
  assert.deepEqual(uncommitted.files.map((f) => f.path).sort(), ["one.txt", "three.txt"]);
});

test("fork: a new branch and worktree from the current files; the parent is untouched", async () => {
  const { repo, wt } = await setup();
  write(wt, "src/app.ts", "export const a = 7;\n");
  write(wt, "wip.txt", "untracked work\n");
  const before = state(wt);

  const forkPath = path.join(tmp("fork"), "f1");
  const start = await forkWorktree(wt, repo, forkPath, "sw/fork-f1", "Seamwell: fork of test");
  assert.deepEqual(state(wt), before, "the parent's HEAD, index and files are unchanged");
  assert.equal(sh(forkPath, "rev-parse", "--abbrev-ref", "HEAD"), "sw/fork-f1");
  assert.equal(sh(forkPath, "rev-parse", "HEAD"), start);
  assert.equal(sh(forkPath, "rev-parse", "HEAD^"), before.head, "the fork's first commit sits on the parent's HEAD");
  assert.equal(read(forkPath, "src/app.ts"), "export const a = 7;\n");
  assert.equal(read(forkPath, "wip.txt"), "untracked work\n");
  assert.equal(sh(forkPath, "status", "--porcelain"), "", "the fork starts clean");
  assert.ok(!exists(forkPath, ".env.local") && !exists(forkPath, "node_modules"), "ignored files aren't copied (setup does that)");

  // With nothing uncommitted, the fork starts at the parent's HEAD.
  const clean = await setup();
  const head = sh(clean.wt, "rev-parse", "HEAD");
  const p2 = path.join(tmp("fork"), "f2");
  assert.equal(await forkWorktree(clean.wt, clean.repo, p2, "sw/fork-f2", "x"), head);
});
