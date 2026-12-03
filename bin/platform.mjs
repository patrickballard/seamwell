// Starting and stopping other programs the same way on macOS, Linux and Windows.
// Plain JavaScript so the launcher (bin/seamwell.mjs), the scripts and the server (lib/platform.ts)
// share it, and so packaging stays free of native modules.
//
// Windows is where this matters. npm-installed CLIs (`claude`, `codex`, `npm` itself) are `.cmd`
// batch files there, which Node's `spawn` can't find (it only tries `.com` and `.exe`) and won't run
// without a shell. So commands are looked up on PATH × PATHEXT, npm's batch shims are run as
// `node <their target>.js` (no shell, so no quoting problems, and stopping them stops the real
// program), and any other batch file goes through `cmd.exe` with every argument escaped. Unlike
// Windows itself, the current folder is never searched: it's usually a worktree the agent writes.
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Scripts run with this Node rather than through their shebang (which Windows ignores). */
const NODE_SCRIPT = /\.(?:js|cjs|mjs)$/i;
const BATCH = /\.(?:cmd|bat)$/i;

/** Reads an environment variable the way Windows does (names ignore case), preferring the exact name. */
export function envValue(env, name, platform = process.platform) {
  if (env[name] !== undefined || platform !== "win32") return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return isFile(p);
  } catch {
    return false;
  }
}

/** File extensions Windows tries, in order. `.js`/`.vbs`-style script hosts are left out on purpose. */
function pathExts(env, platform) {
  const list = (envValue(env, "PATHEXT", platform) || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^\.(?:com|exe|bat|cmd)$/.test(e));
  return list.length ? list : [".com", ".exe", ".bat", ".cmd"];
}

/**
 * The file `name` would run, or undefined when it isn't installed. A name with a path in it is
 * checked where it points; a bare name is looked up on PATH (with PATHEXT on Windows).
 */
export function resolveCommand(name, { env = process.env, platform = process.platform } = {}) {
  if (!name) return undefined;
  const win = platform === "win32";
  const hasDir = name.includes("/") || (win && name.includes("\\"));
  if (!win) {
    if (hasDir) return isExecutable(name) ? path.resolve(name) : undefined;
    for (const dir of (envValue(env, "PATH", platform) ?? "").split(":")) {
      if (!dir) continue;
      const p = path.join(dir, name);
      if (isExecutable(p)) return p;
    }
    return undefined;
  }
  const exts = pathExts(env, platform);
  const candidates = (base) => (path.extname(base) && isFile(base) ? [base] : []).concat(exts.map((e) => base + e));
  if (hasDir || path.isAbsolute(name)) return candidates(path.resolve(name)).find(isFile);
  for (const raw of (envValue(env, "PATH", platform) ?? "").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    // A relative entry (".", "bin") means the current folder again: skip it.
    if (!dir || !path.isAbsolute(dir)) continue;
    const hit = candidates(path.join(dir, name)).find(isFile);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The Node script an npm-made `.cmd` shim runs, or undefined when it isn't one. Understands
 * cmd-shim's `"%dp0%\node_modules\pkg\cli.js" %*` (npm, pnpm, yarn installs) and npm's own
 * `SET "NPM_CLI_JS=%~dp0\node_modules\npm\bin\npm-cli.js"` … `"%NPM_CLI_JS%" %*`.
 */
export function shimTarget(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const dir = path.dirname(file) + path.sep;
  // Every value each variable is set to: npm.cmd sets NPM_CLI_JS twice (the second only if a file exists).
  const vars = new Map();
  for (const m of text.matchAll(/^\s*SET\s+"?(\w+)=([^"\r\n]*)"?\s*$/gim)) {
    const k = m[1].toUpperCase();
    vars.set(k, [...(vars.get(k) ?? []), m[2]]);
  }
  /** Every way `s` can expand, a few levels deep. */
  const expand = (s, depth = 0) => {
    s = s.replace(/%~dp0%?|%dp0%/gi, dir);
    const m = /%(\w+)%/.exec(s);
    if (!m || depth > 3) return [s];
    const values = vars.get(m[1].toUpperCase());
    if (!values) return [];
    return values.flatMap((v) => expand(s.slice(0, m.index) + v + s.slice(m.index + m[0].length), depth + 1));
  };
  // The line that passes the arguments on (`%*`) names the script.
  for (const line of text.split(/\r?\n/).reverse()) {
    if (!line.includes("%*")) continue;
    for (const m of line.matchAll(/"([^"]+)"/g)) {
      for (const e of expand(m[1])) {
        const p = path.normalize(e.replace(/[\\/]+/g, path.sep));
        if (NODE_SCRIPT.test(p) && isFile(p)) return p;
      }
    }
  }
  return undefined;
}

// cmd.exe's special characters, escaped with ^ (the approach cross-spawn uses).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Quotes one argument for a program's own parser (CommandLineToArgvW rules). */
function quoteArg(arg) {
  return `"${String(arg).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
}

/** One argument for `cmd /c "<batch file>" …`: quoted, then every cmd.exe metacharacter escaped (twice for batch files, which re-parse). */
export function cmdArg(arg) {
  return quoteArg(arg).replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/**
 * Where a Windows command that isn't installed "is": an absolute path that doesn't exist, so
 * starting it fails with ENOENT. Never the bare name: Windows (and Node's spawn there) would look
 * for it in the current folder first, which is usually a worktree the agent can write a git.exe into.
 */
export function notInstalled(bin) {
  return path.join(path.parse(os.tmpdir()).root, "seamwell-not-installed", path.basename(bin));
}

/**
 * How to start `bin` with `args`: the program, its arguments, and whether those are already
 * quoted (`verbatim`, for cmd.exe). On Windows the program is always an absolute path found on
 * PATH (never in the current folder); when it can't be found, starting it fails with ENOENT.
 */
export function toolCommand(bin, args = [], { env = process.env, platform = process.platform } = {}) {
  if (NODE_SCRIPT.test(bin)) return { command: process.execPath, args: [bin, ...args], verbatim: false };
  if (platform !== "win32") return { command: bin, args, verbatim: false };
  const file = resolveCommand(bin, { env, platform });
  if (!file) {
    const named = bin.includes("/") || bin.includes("\\") || path.isAbsolute(bin);
    return { command: named ? path.resolve(bin) : notInstalled(bin), args, verbatim: false };
  }
  if (NODE_SCRIPT.test(file)) return { command: process.execPath, args: [file, ...args], verbatim: false };
  if (BATCH.test(file)) {
    const script = shimTarget(file);
    if (script) return { command: process.execPath, args: [script, ...args], verbatim: false };
    const comspec = envValue(env, "ComSpec", platform) || "cmd.exe";
    const line = [`"${file}"`, ...args.map(cmdArg)].join(" ");
    return { command: comspec, args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
  }
  return { command: file, args, verbatim: false };
}

/**
 * An environment for a child process. On Windows, names ignore case, so `{ ...process.env, PATH }`
 * would hold both `Path` and `PATH` and the child would see either: the later one wins here.
 */
export function childEnv(env, platform = process.platform) {
  if (!env || platform !== "win32") return env;
  const out = {};
  const keys = new Map();
  for (const [k, v] of Object.entries(env)) {
    const prev = keys.get(k.toUpperCase());
    if (prev !== undefined) delete out[prev];
    keys.set(k.toUpperCase(), k);
    out[k] = v;
  }
  return out;
}

function toolOptions(c, opts) {
  return { ...opts, ...(opts?.env ? { env: childEnv(opts.env) } : {}), windowsHide: true, windowsVerbatimArguments: c.verbatim || undefined };
}

/** `child_process.spawn` for another program (an agent, git, gh, npm…), found and started as above. */
export function spawnTool(bin, args = [], opts = {}) {
  const c = toolCommand(bin, args, { env: childEnv(opts.env ?? process.env) });
  return spawn(c.command, c.args, toolOptions(c, opts));
}

/** `child_process.spawnSync`, the same way. */
export function spawnToolSync(bin, args = [], opts = {}) {
  const c = toolCommand(bin, args, { env: childEnv(opts.env ?? process.env) });
  return spawnSync(c.command, c.args, toolOptions(c, opts));
}

/** `child_process.execFile`, the same way (callback style, so it can be promisified). */
export function execTool(bin, args, opts, cb) {
  const c = toolCommand(bin, args, { env: childEnv(opts?.env ?? process.env) });
  return execFile(c.command, c.args, toolOptions(c, opts), cb);
}

const commandCache = new Map();

/**
 * The program to start for a command Seamwell runs itself (git): on Windows its absolute path,
 * found on PATH once and remembered, so a git.exe in the current folder (a worktree) is never
 * the one that runs. Elsewhere the name, as before. Throws on Windows when it isn't installed.
 */
export function commandPath(name, { env = process.env, platform = process.platform } = {}) {
  if (platform !== "win32") return name;
  const key = `${name}\0${envValue(env, "PATH", platform) ?? ""}\0${envValue(env, "PATHEXT", platform) ?? ""}`;
  const hit = commandCache.get(key) ?? resolveCommand(name, { env, platform });
  if (!hit) throw Object.assign(new Error(`${name} isn't installed, or isn't on the PATH.`), { code: "ENOENT" });
  commandCache.set(key, hit);
  return hit;
}

/** Whether a command is installed (found on PATH, or where its path points). */
export function hasCommand(name, opts) {
  return !!resolveCommand(name, opts);
}

/**
 * Stops a child process and everything it started. On Windows that's `taskkill /T /F` (there are
 * no signals to send, and killing only the top process would leave its children running). Elsewhere
 * it sends `signal` to the process, or with `group` to its whole process group (spawned `detached`).
 * `sync` waits for taskkill, for use in an "exit" handler.
 */
export function killTree(child, signal = "SIGTERM", { group = false, sync = false, platform = process.platform } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === "win32") {
    if (!child.pid) return;
    const args = ["/pid", String(child.pid), "/T", "/F"];
    try {
      if (sync) spawnSync("taskkill", args, { stdio: "ignore", windowsHide: true });
      else spawn("taskkill", args, { stdio: "ignore", windowsHide: true }).on("error", () => child.kill()).unref();
    } catch {
      child.kill();
    }
    return;
  }
  try {
    if (group && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal); // the group is already gone; make sure the leader is too
  }
}

/** Escapes text for use in a RegExp. */
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches `cwd` followed by a separator, ignoring case and either slash on Windows. */
function cwdPrefix(cwd, platform, flags = "") {
  const base = cwd.replace(/[\\/]+$/, "");
  if (platform !== "win32") return new RegExp(`${reEscape(base)}/`, flags);
  const body = base.split(/[\\/]+/).map(reEscape).join("[\\\\/]");
  return new RegExp(`${body}[\\\\/]`, `${flags}i`);
}

/**
 * `p` relative to `cwd` when it's inside it, else `p` unchanged. On Windows the folder matches with
 * either slash and any case, and the result uses `/` like git does.
 */
export function relPath(cwd, p, platform = process.platform) {
  if (!cwd || typeof p !== "string") return p;
  const m = cwdPrefix(cwd, platform).exec(p);
  if (!m || m.index !== 0) return p;
  const rest = p.slice(m[0].length);
  return platform === "win32" ? rest.replace(/\\/g, "/") : rest;
}

/** Removes every `cwd/` prefix from a block of text (tool output that names files in the worktree). */
export function stripCwd(text, cwd, platform = process.platform) {
  if (!cwd || typeof text !== "string") return text;
  return text.replace(cwdPrefix(cwd, platform, "g"), "");
}

/**
 * Git for Windows' `sh.exe`, for running a repo's shell scripts on Windows. Found next to `git`
 * (`…\Git\cmd\git.exe` → `…\Git\usr\bin\sh.exe`), else as `sh` on PATH. Never WSL's `bash.exe`,
 * which runs in Linux with different paths. The real shell in `usr\bin` is preferred over the
 * `bin\sh.exe` launcher, so stopping it stops the script and not just a launcher in front of it;
 * its folder must then go first on PATH (the launcher would have done that), which `dir` is for.
 */
export function gitShell({ env = process.env, platform = process.platform } = {}) {
  const git = resolveCommand("git", { env, platform });
  if (git) {
    for (const up of ["..", path.join("..", ".."), path.join("..", "..", "..")]) {
      const root = path.resolve(path.dirname(git), up);
      for (const rel of [path.join("usr", "bin", "sh.exe"), path.join("bin", "sh.exe")]) {
        if (isFile(path.join(root, rel))) return path.join(root, rel);
      }
    }
  }
  return resolveCommand("sh", { env, platform });
}
