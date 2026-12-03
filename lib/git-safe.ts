import fs from "node:fs";
import path from "node:path";
import { commandPath } from "./platform";
import { DATA_DIR } from "./store";

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * Where git looks for hooks when Seamwell runs it: somewhere no program can create a file, so no
 * hook ever runs. On macOS and Linux that's `/dev/null`. On Windows git would read `/dev/null` as
 * `C:\dev\null`, a folder any user can create, and `NUL` as a folder named NUL in the worktree
 * (creatable with a `\\?\` path). So there it's a path inside a protected system file,
 * `C:\Windows\System32\kernel32.dll\seamwell-no-hooks`: a file can't hold files, and replacing
 * kernel32.dll needs TrustedInstaller, more than an administrator has.
 *
 * `owned` is the fallback for a Windows without that file: an empty folder in the data folder,
 * checked before every git command (assertNoHooks) because anything running as you could fill it.
 */
export function hooksPathFor(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): { path: string; owned: boolean } {
  if (platform !== "win32") return { path: "/dev/null", owned: false };
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  for (const f of ["kernel32.dll", "ntdll.dll"]) {
    const file = path.join(root, "System32", f);
    if (isFile(file)) return { path: path.join(file, "seamwell-no-hooks"), owned: false };
  }
  return { path: path.join(DATA_DIR, "no-hooks"), owned: true };
}

const HOOKS = hooksPathFor();
export const HOOKS_PATH = HOOKS.path;

/** For the fallback hooks folder only: it must exist and be empty right before git runs, or git doesn't run. */
export function assertNoHooks(hooks: { path: string; owned: boolean } = HOOKS) {
  if (!hooks.owned) return;
  fs.mkdirSync(hooks.path, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(hooks.path).length) {
    throw new Error(`Something put files in ${hooks.path}, where git would run them as hooks. Seamwell won't run git until it's empty.`);
  }
}

/**
 * The git program Seamwell runs: on Windows its absolute path from PATH, never a git.exe in the
 * current folder (a worktree the agent writes). Elsewhere `git`, as before.
 */
export function gitBin(): string {
  return commandPath("git");
}

/**
 * Put before every git command Seamwell runs on a repo or worktree. A worktree's files are written
 * by the agent, and git runs programs named in config or found in hook folders (a tracked
 * `.husky` folder, say): with these, Seamwell's own git commands never run any of them.
 * `core.longpaths` lets git on Windows handle paths over 260 characters (deep node_modules);
 * other systems ignore it.
 */
export const SAFE_GIT = ["-c", `core.hooksPath=${HOOKS_PATH}`, "-c", "core.fsmonitor=false", "-c", "core.longpaths=true"];

/**
 * A worktree's `.git` is a file naming the real git folder. If it was changed to name a folder
 * inside the worktree, that folder's config (written by the agent) would decide what git runs.
 */
export function checkGitLink(cwd: string) {
  assertNoHooks();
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
  GIT_CONFIG_VALUE_0: HOOKS_PATH,
  GIT_CONFIG_KEY_1: "core.fsmonitor",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.longpaths",
  GIT_CONFIG_VALUE_2: "true",
};
