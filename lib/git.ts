import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { sameTree, snapshotState } from "./checkpoints";
import { SAFE_GIT, checkGitLink, gitBin } from "./git-safe";
import type { DiffFile } from "./types";

const run = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
  checkGitLink(cwd);
  const { stdout } = await run(gitBin(), [...SAFE_GIT, ...args], { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return stdout;
}

export async function repoRoot(dir: string): Promise<string> {
  // Git for Windows answers C:/Users/…; path.resolve makes it C:\Users\… like every other path here.
  return path.resolve((await git(dir, ["rev-parse", "--show-toplevel"])).trim());
}

/** Creates a new branch at the repo's current HEAD (or `at`), checked out in its own directory. Returns the base commit. */
export async function createWorktree(repo: string, worktreePath: string, branch: string, at = "HEAD"): Promise<string> {
  let base: string;
  try {
    base = (await git(repo, ["rev-parse", "--verify", `${at}^{commit}`])).trim();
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
    await git(worktree, ["-c", "user.name=Seamwell", "-c", "user.email=seamwell@localhost", ...commit]);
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

/**
 * Starts a new branch and worktree from another worktree's current files, uncommitted and
 * untracked ones included (never ignored ones). That state becomes one commit on the new branch;
 * when there's nothing uncommitted, the branch starts at the other worktree's HEAD. The other
 * worktree, its branch and its index are untouched. Returns the new branch's first commit.
 */
export async function forkWorktree(from: string, repo: string, worktreePath: string, branch: string, message: string): Promise<string> {
  const head = (await git(from, ["rev-parse", "HEAD"])).trim();
  const snap = snapshotState(from, message);
  const start = sameTree(from, snap, head) ? head : snap;
  await git(repo, ["worktree", "add", "-b", branch, worktreePath, start]);
  return start;
}

export async function removeWorktree(repo: string, worktreePath: string) {
  for (let i = 0; ; i++) {
    try {
      await git(repo, ["worktree", "remove", "--force", worktreePath]);
      return;
    } catch (e) {
      // Windows: a file the agent just closed can stay locked for a moment (antivirus, indexer). Try again.
      if (process.platform !== "win32" || i >= 4) throw e;
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
}

/**
 * Everything that changed since `base` (the thread's starting commit, a checkpoint or HEAD):
 * commits, edits and new files. With `to`, the changes between two commits instead.
 */
export async function worktreeDiff(worktree: string, base: string, to?: string): Promise<{ patch: string; files: DiffFile[] }> {
  // Mark new files as intent-to-add so `git diff` includes them. Ignored files stay ignored.
  if (!to) await git(worktree, ["add", "--intent-to-add", "."]);
  const range = to ? [base, to] : [base];
  const [patch, numstat] = await Promise.all([
    git(worktree, ["diff", ...range, "--no-color", "--no-ext-diff"]),
    git(worktree, ["diff", ...range, "--numstat"]),
  ]);
  const files = numstat
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...p] = line.split("\t");
      return { path: p.join("\t"), added: a === "-" ? 0 : Number(a), removed: r === "-" ? 0 : Number(r) };
    });
  return { patch, files };
}

async function exists(repo: string, ref: string) {
  try {
    await git(repo, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** The commit a branch points at, or null if it doesn't exist. */
export async function branchTip(repo: string, branch: string): Promise<string | null> {
  try {
    return (await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`])).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Where a thread's branch was merged: the remote's default branch, or a local main or master.
 * `null` while the branch has no commits of its own, isn't merged, or still points at `ignoreTip`
 * (the tip that was already counted). A squash merge isn't detected; archiving the thread starts
 * the same check.
 */
export async function mergedInto(repo: string, branch: string, base: string, ignoreTip?: string): Promise<{ into: string; tip: string } | null> {
  const tip = await branchTip(repo, branch);
  if (!tip || tip === base || tip === ignoreTip) return null;
  const targets: string[] = [];
  try {
    targets.push((await git(repo, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"])).trim());
  } catch {}
  targets.push("refs/heads/main", "refs/heads/master");
  for (const ref of targets) {
    if (!ref || ref === `refs/heads/${branch}` || !(await exists(repo, ref))) continue;
    try {
      await git(repo, ["merge-base", "--is-ancestor", tip, ref]);
      return { into: ref.replace(/^refs\/(heads|remotes)\//, ""), tip };
    } catch {}
  }
  return null;
}

/** Checks an archived thread's branch out again in its old folder, so the agent can carry on. */
export async function restoreWorktree(repo: string, worktreePath: string, branch: string) {
  if (!(await exists(repo, `refs/heads/${branch}`))) throw new Error(`The branch ${branch} no longer exists, so this thread can't be continued.`);
  await git(repo, ["worktree", "prune"]);
  await git(repo, ["worktree", "add", worktreePath, branch]);
}
