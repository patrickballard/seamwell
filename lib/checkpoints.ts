import { execFileSync } from "node:child_process";
import { SAFE_GIT, checkGitLink, gitBin } from "./git-safe";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Per-turn checkpoints. Before each agent turn, the worktree's full state (tracked changes and
 * untracked files, never ignored ones) is committed with a temporary index and kept under
 * refs/seamwell/checkpoints/<thread>/<seq>. The branch, HEAD and the real index are never touched.
 *
 * These run synchronously on purpose: a checkpoint must exist before the agent starts, and
 * runTurn's callers rely on it starting synchronously. Copying the real index as a stat cache
 * keeps `git add -A` to milliseconds on a typical repo.
 */

const SEAMWELL_ID = {
  GIT_AUTHOR_NAME: "Seamwell",
  GIT_AUTHOR_EMAIL: "seamwell@localhost",
  GIT_COMMITTER_NAME: "Seamwell",
  GIT_COMMITTER_EMAIL: "seamwell@localhost",
};

function g(cwd: string, args: string[], opts: { env?: Record<string, string>; input?: string } = {}): string {
  checkGitLink(cwd);
  return execFileSync(gitBin(), [...SAFE_GIT, ...args], {
    cwd,
    env: { ...process.env, ...opts.env },
    input: opts.input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 120_000,
    windowsHide: true,
  }).toString();
}

export const checkpointPrefix = (threadId: string) => `refs/seamwell/checkpoints/${threadId}/`;

/** Runs `fn` with a private copy of the worktree's index in GIT_INDEX_FILE. */
function withTempIndex<T>(worktree: string, copyReal: boolean, fn: (env: Record<string, string>) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-index-"));
  const index = path.join(dir, "index");
  try {
    if (copyReal) {
      const real = path.resolve(worktree, g(worktree, ["rev-parse", "--git-path", "index"]).trim());
      if (fs.existsSync(real)) fs.copyFileSync(real, index);
    }
    return fn({ GIT_INDEX_FILE: index });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Commits everything in the worktree that git doesn't ignore, as a child of HEAD, without moving
 * any branch. Uses your git identity when there is one, else a local Seamwell one.
 */
export function snapshotState(worktree: string, message: string): string {
  const tree = withTempIndex(worktree, true, (env) => {
    g(worktree, ["add", "-A"], { env });
    return g(worktree, ["write-tree"], { env }).trim();
  });
  const args = ["commit-tree", tree, "-m", message];
  try {
    args.push("-p", g(worktree, ["rev-parse", "--verify", "-q", "HEAD"]).trim());
  } catch {}
  try {
    return g(worktree, args).trim();
  } catch {
    return g(worktree, args, { env: SEAMWELL_ID }).trim();
  }
}

/** Snapshots the worktree before a turn and keeps it under the thread's checkpoint refs. */
export function createCheckpoint(worktree: string, threadId: string, seq: number): string {
  const commit = snapshotState(worktree, `Seamwell checkpoint: thread ${threadId}, before message ${seq}`);
  g(worktree, ["update-ref", `${checkpointPrefix(threadId)}${seq}`, commit]);
  return commit;
}

const GITLINK = "160000";

/**
 * Makes the worktree's files match `target`. `current` must be a snapshot of the worktree as it is
 * now (see snapshotState): files in it but not in the target are removed, the rest are written.
 * Ignored files aren't in either snapshot, so they're never touched. HEAD and the index stay put.
 */
export function restoreFiles(worktree: string, current: string, target: string): { written: number; removed: number } {
  const raw = g(worktree, ["diff-tree", "-r", "-z", "--no-renames", current, target]);
  // -z raw records: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0"
  const fields = raw.split("\0");
  const write: string[] = [];
  const remove: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = fields[i].replace(/^:/, "").split(" ");
    const file = fields[i + 1];
    if (meta.length < 5 || !file) continue;
    const [oldMode, newMode, , , status] = meta;
    if (oldMode === GITLINK || newMode === GITLINK) continue; // nested repositories are left alone
    if (status === "D") remove.push(file);
    else write.push(file);
  }

  const root = path.resolve(worktree);
  for (const file of remove) {
    const abs = path.resolve(root, file);
    if (!abs.startsWith(root + path.sep)) continue;
    fs.rmSync(abs, { force: true, maxRetries: 5 });
    // Tidy folders this left empty. rmdir refuses non-empty ones, so ignored files keep their folder.
    for (let dir = path.dirname(abs); dir !== root && dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(dir);
      } catch {
        break;
      }
    }
  }
  if (write.length) {
    withTempIndex(worktree, false, (env) => {
      g(worktree, ["read-tree", target], { env });
      g(worktree, ["checkout-index", "-f", "-z", "--stdin"], { env, input: write.join("\0") });
    });
  }
  return { written: write.length, removed: remove.length };
}

/**
 * Restores the worktree's files to `target`, after saving the current state under
 * refs/seamwell/checkpoints/<thread>/before-restore. Returns that snapshot: restoring it undoes this.
 */
export function restoreCheckpoint(worktree: string, threadId: string, target: string): { undo: string; written: number; removed: number } {
  const undo = snapshotState(worktree, `Seamwell checkpoint: thread ${threadId}, before a restore`);
  g(worktree, ["update-ref", `${checkpointPrefix(threadId)}before-restore`, undo]);
  return { undo, ...restoreFiles(worktree, undo, target) };
}

/** Every checkpoint ref the thread has. */
export function listCheckpointRefs(repo: string, threadId: string): string[] {
  return g(repo, ["for-each-ref", "--format=%(refname)", checkpointPrefix(threadId)]).split("\n").filter(Boolean);
}

/** Deletes the thread's checkpoint refs (on archive). The commits become unreachable and git's gc clears them. */
export function deleteCheckpoints(repo: string, threadId: string): number {
  const refs = listCheckpointRefs(repo, threadId);
  if (refs.length) g(repo, ["update-ref", "--stdin"], { input: refs.map((r) => `delete ${r}\n`).join("") });
  return refs.length;
}

/** True when two commits have the same files. */
export function sameTree(cwd: string, a: string, b: string): boolean {
  return g(cwd, ["rev-parse", `${a}^{tree}`]).trim() === g(cwd, ["rev-parse", `${b}^{tree}`]).trim();
}
