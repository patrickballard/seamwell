import fs from "node:fs";
import path from "node:path";

/**
 * Put before every git command Seamwell runs on a repo or worktree. A worktree's files are written
 * by the agent, and git runs programs named in config or found in hook folders (a tracked
 * `.husky` folder, say): with these, Seamwell's own git commands never run any of them.
 */
export const SAFE_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/**
 * A worktree's `.git` is a file naming the real git folder. If it was changed to name a folder
 * inside the worktree, that folder's config (written by the agent) would decide what git runs.
 */
export function checkGitLink(cwd: string) {
  const link = path.join(cwd, ".git");
  let text: string;
  try {
    if (!fs.lstatSync(link).isFile()) return;
    text = fs.readFileSync(link, "utf8");
  } catch {
    return;
  }
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!m) throw new Error(`${link} isn't a git link file. Seamwell won't run git here.`);
  const target = path.resolve(cwd, m[1]);
  const root = path.resolve(cwd) + path.sep;
  if (target.startsWith(root) || !/[\\/]worktrees[\\/][^\\/]+$/.test(target)) {
    throw new Error(`${link} was changed to point at ${target}. Seamwell won't run git in this worktree.`);
  }
}

/** The same settings as environment variables, for tools like gh that run git themselves. */
export const SAFE_GIT_ENV: Record<string, string> = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "core.hooksPath",
  GIT_CONFIG_VALUE_0: "/dev/null",
  GIT_CONFIG_KEY_1: "core.fsmonitor",
  GIT_CONFIG_VALUE_1: "false",
};
