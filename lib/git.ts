import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiffFile } from "./types";

const run = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export async function repoRoot(dir: string): Promise<string> {
  return (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
}

/** Creates a new branch at the repo's current HEAD, checked out in its own directory. Returns the base commit. */
export async function createWorktree(repo: string, worktreePath: string, branch: string): Promise<string> {
  let base: string;
  try {
    base = (await git(repo, ["rev-parse", "HEAD"])).trim();
  } catch {
    throw new Error("This repository has no commits yet. Make a first commit, then start a thread.");
  }
  await git(repo, ["worktree", "add", "-b", branch, worktreePath, base]);
  return base;
}

/** Commits any uncommitted work onto the thread's branch so removing the worktree loses nothing. */
export async function snapshotWorktree(worktree: string, message: string): Promise<boolean> {
  await git(worktree, ["add", "-A"]);
  if (!(await git(worktree, ["status", "--porcelain"])).trim()) return false;
  const commit = ["commit", "--no-verify", "-m", message];
  try {
    await git(worktree, commit);
  } catch {
    // No git identity configured on this machine: fall back to a local one.
    await git(worktree, ["-c", "user.name=Patchbay", "-c", "user.email=patchbay@localhost", ...commit]);
  }
  return true;
}

/** The branch a checkout is on, or undefined when HEAD is detached. */
export async function currentBranch(repo: string): Promise<string | undefined> {
  try {
    return (await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"])).trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function removeWorktree(repo: string, worktreePath: string) {
  await git(repo, ["worktree", "remove", "--force", worktreePath]);
}

/** Everything the agent changed since the thread started: commits, edits and new files. */
export async function worktreeDiff(worktree: string, base: string): Promise<{ patch: string; files: DiffFile[] }> {
  // Mark new files as intent-to-add so `git diff` includes them. Ignored files stay ignored.
  await git(worktree, ["add", "--intent-to-add", "."]);
  const [patch, numstat] = await Promise.all([
    git(worktree, ["diff", base, "--no-color", "--no-ext-diff"]),
    git(worktree, ["diff", base, "--numstat"]),
  ]);
  const files = numstat
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...p] = line.split("\t");
      return { path: p.join("\t"), added: a === "-" ? 0 : Number(a), removed: r === "-" ? 0 : Number(r) };
    });
  return { patch, files };
}
