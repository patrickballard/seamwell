import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./git";

/**
 * Worktree setup: a fresh worktree has none of the untracked files a project needs to run.
 * Before the agent starts we (1) copy the repo's ignored .env files, (2) bring in dependencies,
 * cloning node_modules copy-on-write when the lockfile matches and installing otherwise, and
 * (3) run `.seamwell/setup.sh` if the repo has one. Every step is best-effort: a failure is
 * reported in the thread and the agent still starts, since it can usually install things itself.
 */

export interface SetupStep {
  ok: boolean;
  text: string;
  detail?: string;
}

export interface SetupOptions {
  repo: string;
  worktree: string;
  onStep: (s: SetupStep) => void;
  signal?: AbortSignal;
  /** Extra environment for commands (tests use it to hide package managers). */
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** The commit the thread started from. Install files that differ from it aren't run. */
  base?: string;
}

/** Files whose contents decide what setup runs: the setup script, and what package managers read. */
const RUNS_CODE = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  "yarn.lock",
  ".yarnrc",
  ".yarnrc.yml",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  ".npmrc",
]);

/**
 * Setup files in the worktree that differ from `base`. A fork or a reopened thread starts from the
 * agent's own work, and installing runs whatever those files say, outside any approval.
 */
export async function changedSetupFiles(worktree: string, base: string): Promise<string[]> {
  const out = (args: string[]) => git(worktree, args).then((s) => s.split("\n").filter(Boolean));
  const [tracked, untracked] = await Promise.all([out(["diff", "--name-only", base, "--"]), out(["ls-files", "--others", "--exclude-standard"])]);
  return [...new Set([...tracked, ...untracked])].filter((f) => f.startsWith(".seamwell/") || RUNS_CODE.has(path.basename(f))).sort();
}

const ENV_FILE = /^\.env(\..+)?$/;
const INSTALL_TIMEOUT = 10 * 60_000;

/** `.env*` files git ignores in the repo: exactly the ones a worktree won't have. */
export async function ignoredEnvFiles(repo: string): Promise<string[]> {
  // --directory collapses wholly ignored folders (node_modules, .next), so this stays small.
  const out = await git(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]);
  return out
    .split("\0")
    .filter((p) => p && !p.endsWith("/"))
    .filter((p) => ENV_FILE.test(path.basename(p)))
    .filter((p) => !p.split("/").includes("node_modules"))
    .sort();
}

export async function copyEnvFiles(repo: string, worktree: string): Promise<string[]> {
  const copied: string[] = [];
  for (const rel of await ignoredEnvFiles(repo)) {
    const src = path.join(repo, rel);
    const dst = path.join(worktree, rel);
    if (fs.existsSync(dst) || !fs.statSync(src).isFile()) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, fs.statSync(src).mode & 0o777);
    copied.push(rel);
  }
  return copied;
}

export interface InstallPlan {
  manager: "npm" | "pnpm" | "yarn" | "bun";
  lockfile: string;
  args: string[];
  workspaces: boolean;
}

/** Which package manager the project uses, from its lockfile. Null when there's nothing to install. */
export function planInstall(dir: string): InstallPlan | null | "no-lockfile" {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (!has("package.json")) return null;
  let workspaces = has("pnpm-workspace.yaml");
  try {
    workspaces ||= !!JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).workspaces;
  } catch {}
  if (has("pnpm-lock.yaml")) return { manager: "pnpm", lockfile: "pnpm-lock.yaml", args: ["install", "--frozen-lockfile", "--prefer-offline"], workspaces };
  if (has("bun.lock")) return { manager: "bun", lockfile: "bun.lock", args: ["install", "--frozen-lockfile"], workspaces };
  if (has("bun.lockb")) return { manager: "bun", lockfile: "bun.lockb", args: ["install", "--frozen-lockfile"], workspaces };
  if (has("yarn.lock")) {
    const berry = has(".yarnrc.yml");
    return { manager: "yarn", lockfile: "yarn.lock", args: berry ? ["install", "--immutable"] : ["install", "--frozen-lockfile", "--prefer-offline"], workspaces };
  }
  if (has("package-lock.json")) return { manager: "npm", lockfile: "package-lock.json", args: ["ci", "--prefer-offline", "--no-audit", "--no-fund"], workspaces };
  return "no-lockfile";
}

interface RunResult {
  code: number;
  out: string;
  missing?: boolean;
}

function run(cmd: string, args: string[], cwd: string, opts: { signal?: AbortSignal; env?: Record<string, string | undefined>; timeout?: number }): Promise<RunResult> {
  return new Promise((resolve) => {
    let out = "";
    // Own process group, so Stop and timeouts reach everything the command started
    // (npm and shell scripts spawn children that would otherwise keep running and hold the pipes open).
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...opts.env } as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const keep = (d: Buffer) => (out = (out + d.toString()).slice(-4000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM"); // the group is already gone; make sure the leader is too
      }
    };
    opts.signal?.addEventListener("abort", kill, { once: true });
    const timer = setTimeout(kill, opts.timeout ?? INSTALL_TIMEOUT);
    const done = (r: RunResult) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      resolve(r);
    };
    child.on("error", (e: NodeJS.ErrnoException) => done({ code: -1, out: e.message, missing: e.code === "ENOENT" }));
    child.on("close", (code) => done({ code: code ?? -1, out }));
  });
}

const secs = (start: number) => `${Math.max(0.1, (Date.now() - start) / 1000).toFixed(1)}s`;
const tail = (s: string) => s.trim().split("\n").slice(-12).join("\n");

function sameFile(a: string, b: string) {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

async function dependencies(o: SetupOptions) {
  const plan = planInstall(o.worktree);
  if (plan === null) return; // not a JavaScript project: nothing to say
  if (plan === "no-lockfile") {
    o.onStep({ ok: true, text: "No lockfile, so dependencies weren't installed (installing without one could change versions)." });
    return;
  }

  // Fast path: the worktree starts at the repo's HEAD, so if the lockfile matches, the repo's own
  // node_modules is already right. Clone it copy-on-write (instant and free on APFS/btrfs/XFS).
  // Workspaces keep node_modules in each package too, so those always install.
  const src = path.join(o.repo, "node_modules");
  if (!plan.workspaces && fs.existsSync(src) && sameFile(path.join(o.repo, plan.lockfile), path.join(o.worktree, plan.lockfile))) {
    const start = Date.now();
    const platform = o.platform ?? process.platform;
    const args = platform === "darwin" ? ["-cR", src, path.join(o.worktree, "node_modules")] : ["-R", "--reflink=auto", src, path.join(o.worktree, "node_modules")];
    const r = await run("cp", args, o.worktree, { signal: o.signal, timeout: 5 * 60_000 });
    if (r.code === 0) {
      o.onStep({ ok: true, text: `Cloned node_modules from your checkout in ${secs(start)} (${plan.lockfile} matches)` });
      return;
    }
    fs.rmSync(path.join(o.worktree, "node_modules"), { recursive: true, force: true });
    if (o.signal?.aborted) return;
  }

  const start = Date.now();
  const r = await run(plan.manager, plan.args, o.worktree, { signal: o.signal, env: o.env });
  if (o.signal?.aborted) return;
  if (r.missing) {
    o.onStep({ ok: false, text: `${plan.manager} isn't installed or isn't on the PATH, so dependencies weren't installed.` });
  } else if (r.code === 0) {
    o.onStep({ ok: true, text: `Installed dependencies with ${plan.manager} in ${secs(start)}` });
  } else {
    o.onStep({ ok: false, text: `${plan.manager} ${plan.args[0]} failed (exit ${r.code}). The agent will start anyway.`, detail: tail(r.out) });
  }
}

async function setupScript(o: SetupOptions) {
  const script = path.join(o.worktree, ".seamwell", "setup.sh");
  if (!fs.existsSync(script)) return;
  const start = Date.now();
  const r = await run("sh", [script], o.worktree, {
    signal: o.signal,
    env: { ...o.env, SEAMWELL_REPO: o.repo, SEAMWELL_WORKTREE: o.worktree },
  });
  if (o.signal?.aborted) return;
  if (r.code === 0) o.onStep({ ok: true, text: `Ran .seamwell/setup.sh in ${secs(start)}`, detail: tail(r.out) || undefined });
  else o.onStep({ ok: false, text: `.seamwell/setup.sh failed (exit ${r.code}). The agent will start anyway.`, detail: tail(r.out) });
}

export async function prepareWorktree(o: SetupOptions): Promise<{ aborted: boolean }> {
  try {
    const copied = await copyEnvFiles(o.repo, o.worktree);
    if (copied.length) o.onStep({ ok: true, text: `Copied ${copied.length} environment file${copied.length === 1 ? "" : "s"}: ${copied.join(", ")}` });
  } catch (e) {
    o.onStep({ ok: false, text: `Couldn't copy environment files: ${e instanceof Error ? e.message : String(e)}` });
  }
  if (o.signal?.aborted) return { aborted: true };
  if (o.base) {
    let changed: string[];
    try {
      changed = await changedSetupFiles(o.worktree, o.base);
    } catch (e) {
      changed = [`(couldn't compare: ${e instanceof Error ? e.message.split("\n")[0] : String(e)})`];
    }
    if (changed.length) {
      const list = changed.slice(0, 5).join(", ") + (changed.length > 5 ? ` and ${changed.length - 5} more` : "");
      o.onStep({
        ok: false,
        text: `Didn't install dependencies or run .seamwell/setup.sh: ${list} changed since this thread started, possibly by the agent, and installing would run them. Run setup yourself if you trust the changes.`,
      });
      return { aborted: !!o.signal?.aborted };
    }
  }
  await dependencies(o);
  if (o.signal?.aborted) return { aborted: true };
  await setupScript(o);
  return { aborted: !!o.signal?.aborted };
}
