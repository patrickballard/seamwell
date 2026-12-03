import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./store";

/**
 * An empty folder Seamwell owns, used as git's hooks folder so no hook ever runs. Not `/dev/null`:
 * on Windows git reads that as `C:\dev\null`, a folder any user can create and fill with hooks.
 */
export const NO_HOOKS_DIR = path.join(DATA_DIR, "no-hooks");

function emptyHooksDir() {
  try {
    fs.mkdirSync(NO_HOOKS_DIR, { recursive: true, mode: 0o700 });
    // Nothing belongs here. If something appeared, clear it rather than let git run it.
    if (fs.readdirSync(NO_HOOKS_DIR).length) {
      fs.rmSync(NO_HOOKS_DIR, { recursive: true, force: true, maxRetries: 5 });
      fs.mkdirSync(NO_HOOKS_DIR, { recursive: true, mode: 0o700 });
    }
  } catch {
    // A hooks folder git can't read runs no hooks either.
  }
}
emptyHooksDir();

/**
 * Put before every git command Seamwell runs on a repo or worktree. A worktree's files are written
 * by the agent, and git runs programs named in config or found in hook folders (a tracked
 * `.husky` folder, say): with these, Seamwell's own git commands never run any of them.
 * `core.longpaths` lets git on Windows handle paths over 260 characters (deep node_modules);
 * other systems ignore it.
 */
export const SAFE_GIT = ["-c", `core.hooksPath=${NO_HOOKS_DIR}`, "-c", "core.fsmonitor=false", "-c", "core.longpaths=true"];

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
  // Windows paths ignore case: C:\Wt\evil is inside c:\wt.
  const inside = process.platform === "win32" ? target.toLowerCase().startsWith(root.toLowerCase()) : target.startsWith(root);
  if (inside || !/[\\/]worktrees[\\/][^\\/]+$/.test(target)) {
    throw new Error(`${link} was changed to point at ${target}. Seamwell won't run git in this worktree.`);
  }
}

/** The same settings as environment variables, for tools like gh that run git themselves. */
export const SAFE_GIT_ENV: Record<string, string> = {
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "core.hooksPath",
  GIT_CONFIG_VALUE_0: NO_HOOKS_DIR,
  GIT_CONFIG_KEY_1: "core.fsmonitor",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.longpaths",
  GIT_CONFIG_VALUE_2: "true",
};
