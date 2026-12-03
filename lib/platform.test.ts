import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { binPath, unwrapShell } from "./agents";
import { approvalKey, programOf } from "./approvals";
import { inRepoChecker } from "./triage/index";
import { cleanPastedPath } from "./paths";
import { cmdArg, commandPath, envValue, killTree, notInstalled, relPath, resolveCommand, shimTarget, spawnTool, stripCwd, toolCommand } from "./platform";
import { npxServer } from "./plugins-server";

const win = { platform: "win32" as const };

/** A folder of fake programs: `files` maps a name to its contents. */
function bin(files: Record<string, string>, mode = 0o755) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-plat-"));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body, { mode });
  }
  return dir;
}

// npm's cmd-shim output for `npm install -g @anthropic-ai/claude-code`, as written on Windows.
const CMD_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
].join("\r\n");

// npm.cmd as Node.js for Windows ships it.
const NPM_CMD = [
  ":: Created by npm, please don't edit manually.",
  "@ECHO OFF",
  "SETLOCAL",
  'SET "NODE_EXE=%~dp0\\node.exe"',
  'IF NOT EXIST "%NODE_EXE%" (',
  '  SET "NODE_EXE=node"',
  ")",
  'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
  'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
  'FOR /F "delims=" %%F IN (\'CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"\') DO (',
  '  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
  ")",
  'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
  '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
  ")",
  '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
].join("\r\n");

test("on Windows, bare names are found on PATH with PATHEXT, in PATH order, never in the current folder", () => {
  const a = bin({ "claude.cmd": CMD_SHIM, "node_modules/@anthropic-ai/claude-code/cli.js": "" });
  const b = bin({ "claude.exe": "", "git.exe": "", "tool.ps1": "", "tool.js": "" });
  const env = { Path: `${a};"${b}"`, PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS" };
  assert.equal(resolveCommand("claude", { env, ...win }), path.join(a, "claude.cmd"), "first folder on PATH wins");
  assert.equal(resolveCommand("git", { env: { ...env, PATHEXT: ".EXE" }, ...win }), path.join(b, "git.exe"), "quoted PATH entries and upper-case PATHEXT work");
  assert.equal(resolveCommand("tool", { env, ...win }), undefined, ".ps1 isn't runnable, and .js isn't run with Windows Script Host");
  assert.equal(resolveCommand("missing", { env, ...win }), undefined);
  // The PATH variable's name ignores case on Windows; an exact PATH (a test's override) wins.
  assert.equal(envValue({ Path: "x" }, "PATH", "win32"), "x");
  assert.equal(envValue({ Path: "x", PATH: "y" }, "PATH", "win32"), "y");
  assert.equal(resolveCommand("claude", { env: { Path: a, PATH: "C:\\nowhere" }, ...win }), undefined);
  // The current folder is never searched (it's usually a worktree the agent writes).
  const cwd = process.cwd();
  process.chdir(b);
  try {
    assert.equal(resolveCommand("claude", { env: { PATH: "" }, ...win }), undefined);
  } finally {
    process.chdir(cwd);
  }
});

test("on Windows, a git.exe or gh.exe planted in the current folder (a worktree) is never what runs", () => {
  const worktree = bin({ "git.exe": "", "git.com": "", "gh.exe": "", "gh.cmd": "@echo planted" });
  const real = bin({ "git.exe": "", "gh.exe": "" });
  const inside = (p: string) => p.toLowerCase().startsWith(worktree.toLowerCase() + path.sep);
  const cwd = process.cwd();
  process.chdir(worktree);
  try {
    for (const name of ["git", "gh"]) {
      // Installed: the PATH copy, as an absolute path.
      const env = { PATH: real };
      assert.equal(resolveCommand(name, { env, ...win }), path.join(real, `${name}.exe`));
      assert.equal(commandPath(name, { env, ...win }), path.join(real, `${name}.exe`));
      assert.equal(toolCommand(name, ["status"], { env, ...win }).command, path.join(real, `${name}.exe`));
      // Not installed: nothing from the current folder, even with "." or an empty entry on PATH.
      for (const p of ["", ".", `.;${os.tmpdir()}`, ";;"]) {
        const none = { PATH: p };
        const found = resolveCommand(name, { env: none, ...win });
        assert.ok(!found || !inside(path.resolve(found)), `${name} with PATH=${p}: ${found}`);
        const c = toolCommand(name, ["status"], { env: none, ...win });
        assert.ok(path.isAbsolute(c.command) && !inside(c.command), `${name} with PATH=${p}: ${c.command}`);
        assert.throws(() => commandPath(name, { env: { PATH: p, Z: p }, ...win }), /isn't installed/);
      }
    }
    assert.equal(toolCommand("git", [], { env: { PATH: "" }, ...win }).command, notInstalled("git"));
    assert.equal(fs.existsSync(notInstalled("git")), false, "starting it fails with ENOENT");
  } finally {
    process.chdir(cwd);
  }
  // Elsewhere nothing changes: the name goes to spawn as before.
  assert.equal(commandPath("git", { platform: "linux" }), "git");
});

test("npm's .cmd shims run as `node <script>`, so no shell is involved", () => {
  const dir = bin({
    "claude.cmd": CMD_SHIM,
    "node_modules/@anthropic-ai/claude-code/cli.js": "",
    "npm.cmd": NPM_CMD,
    "node_modules/npm/bin/npm-cli.js": "",
    "node_modules/npm/bin/npm-prefix.js": "",
  });
  assert.equal(shimTarget(path.join(dir, "claude.cmd")), path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js"));
  assert.equal(shimTarget(path.join(dir, "npm.cmd")), path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"), "the script on the %* line, not npm-prefix.js");
  const c = toolCommand("claude", ["-p", "--model", "a b"], { env: { PATH: dir }, ...win });
  assert.deepEqual(c, { command: process.execPath, args: [path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js"), "-p", "--model", "a b"], verbatim: false });
});

test("other batch files go through cmd.exe with every argument escaped", () => {
  const dir = bin({ "tool.bat": "@echo off\r\necho %*\r\n" });
  const c = toolCommand("tool", ["a b", 'say "hi" & del x', "100%"], { env: { PATH: dir, ComSpec: "C:\\Windows\\system32\\cmd.exe" }, ...win });
  assert.equal(c.command, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(c.verbatim, true);
  assert.deepEqual(c.args.slice(0, 3), ["/d", "/s", "/c"]);
  // Nothing in the arguments is left for cmd.exe to act on: every metacharacter is ^-escaped.
  assert.equal(cmdArg("a&b"), '^^^"a^^^&b^^^"');
  assert.equal(cmdArg("100%"), '^^^"100^^^%^^^"');
  assert.doesNotMatch(c.args[3].replace(/\^./g, ""), /[&%|<>]/);
});

test("Node scripts run with this Node on every OS; elsewhere other programs start as named", () => {
  assert.deepEqual(toolCommand("/x/fake-claude.js", ["--version"]), { command: process.execPath, args: ["/x/fake-claude.js", "--version"], verbatim: false });
  assert.deepEqual(toolCommand("claude", ["-p"], { platform: "darwin" }), { command: "claude", args: ["-p"], verbatim: false });
  assert.deepEqual(toolCommand("missing-tool", ["x"], { env: { PATH: "" }, ...win }), { command: notInstalled("missing-tool"), args: ["x"], verbatim: false }, "unknown: fails with ENOENT");
});

test("on macOS and Linux, commands are found on PATH only when executable", { skip: process.platform === "win32" && "POSIX paths" }, () => {
  const dir = bin({ runme: "#!/bin/sh\n" });
  fs.writeFileSync(path.join(dir, "notexec"), "", { mode: 0o644 });
  assert.equal(resolveCommand("runme", { env: { PATH: `/nonexistent:${dir}` }, platform: "linux" }), path.join(dir, "runme"));
  if (process.platform !== "win32") assert.equal(resolveCommand("notexec", { env: { PATH: dir }, platform: "linux" }), undefined);
  assert.equal(resolveCommand(path.join(dir, "runme"), { platform: "linux" }), path.join(dir, "runme"));
});

test("spawnTool runs a Node script and reports a missing program as ENOENT", async () => {
  const dir = bin({ "echo.js": "process.stdout.write(process.argv.slice(2).join('|'))" });
  const child = spawnTool(path.join(dir, "echo.js"), ["a b", "c"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d));
  await new Promise((r) => child.on("close", r));
  assert.equal(out, "a b|c");
  const missing = spawnTool("seamwell-no-such-tool", [], { stdio: "ignore" });
  const err = await new Promise<NodeJS.ErrnoException>((r) => missing.on("error", r));
  assert.equal(err.code, "ENOENT");
});

test("killTree stops a process and the processes it started", async () => {
  const dir = bin({
    "parent.js": `const { spawn } = require("child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);`,
  });
  const child = spawnTool(path.join(dir, "parent.js"), [], { stdio: ["ignore", "pipe", "ignore"], detached: process.platform !== "win32" });
  const grandchild = await new Promise<number>((r) => child.stdout!.once("data", (d: Buffer) => r(Number(String(d).trim()))));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(alive(grandchild));
  killTree(child, "SIGTERM", { group: true });
  await new Promise((r) => child.on("exit", r));
  for (let i = 0; i < 40 && alive(grandchild); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(grandchild), false, "the grandchild was stopped too");
});

test("relPath and stripCwd handle Windows folders with either slash and any case", () => {
  assert.equal(relPath("/w/t", "/w/t/src/a.ts", "linux"), "src/a.ts");
  assert.equal(relPath("/w/t", "/w/tx/a.ts", "linux"), "/w/tx/a.ts", "a sibling folder isn't inside");
  assert.equal(relPath("/w/t", "/W/T/a.ts", "linux"), "/W/T/a.ts", "case matters elsewhere");
  assert.equal(relPath("C:\\Users\\me\\wt", "c:\\users\\ME\\wt\\src\\a.ts", "win32"), "src/a.ts");
  assert.equal(relPath("C:\\Users\\me\\wt", "C:/Users/me/wt/src/a.ts", "win32"), "src/a.ts");
  assert.equal(relPath("C:\\Users\\me\\wt\\", "C:\\Users\\me\\wt2\\a.ts", "win32"), "C:\\Users\\me\\wt2\\a.ts");
  assert.equal(stripCwd("edited C:\\wt\\a.ts and c:/WT/b.ts", "C:\\wt", "win32"), "edited a.ts and b.ts");
  assert.equal(stripCwd("edited /wt/a.ts and /wt/b.ts", "/wt", "linux"), "edited a.ts and b.ts");
});

test("binPath resolves Windows paths given with backslashes", () => {
  assert.equal(binPath("claude", "x", "win32"), "claude");
  assert.equal(binPath(".\\scripts\\fake.js", "x", "win32"), path.resolve(".\\scripts\\fake.js"));
  assert.equal(binPath("./scripts/fake.js", "x", "linux"), path.resolve("./scripts/fake.js"));
});

test("Codex's PowerShell wrapper is unwrapped like its login shell", () => {
  assert.equal(unwrapShell(`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "npm test"`), "npm test");
  assert.equal(unwrapShell(`pwsh.exe -NoProfile -Command 'Get-Content ''a b'''`), "Get-Content 'a b'");
  assert.equal(unwrapShell(["powershell.exe", "-NoProfile", "-Command", "npm test"]), "npm test");
  assert.equal(unwrapShell(["bash", "-lc", "ls -la"]), "ls -la");
  assert.equal(unwrapShell(["git", "status"]), "git status");
});

test("Windows shells, script hosts and batch files count as running repo code", () => {
  const key = (command: string) => approvalKey("Bash", { command });
  for (const c of ["cmd /c build.bat", "powershell -File x.ps1", "pwsh -c ls", "node.exe x.js", "NPM.CMD test", "npx.cmd vitest", "build.bat", "run.cmd", "x.ps1", '"C:\\Program Files\\nodejs\\node.exe" x', "echo %PATH%", "echo a ^& calc"]) {
    assert.match(key(c), /^Bash\(exact\):/, c);
  }
  assert.equal(key("ls src"), "Bash:ls");
  assert.equal(key("dir src"), "Bash:dir");
  assert.equal(programOf("NODE.EXE x"), "node");
});

test("a pasted, quoted path is cleaned up", () => {
  assert.equal(cleanPastedPath(' "C:\\Users\\me\\code\\app" '), "C:\\Users\\me\\code\\app");
  assert.equal(cleanPastedPath("'/Users/me/app'"), "/Users/me/app");
  assert.equal(cleanPastedPath("/Users/me/app"), "/Users/me/app");
});

test("npx MCP servers run through cmd on Windows", () => {
  assert.deepEqual(npxServer(["-y", "x@1"], { A: "1" }, "darwin"), { type: "stdio", command: "npx", args: ["-y", "x@1"], env: { A: "1" } });
  const w = npxServer(["-y", "x@1"], { A: "1" }, "win32");
  assert.equal(w.type === "stdio" && w.command, "cmd");
  assert.deepEqual(w.type === "stdio" && w.args, ["/d", "/c", "npx", "-y", "x@1"]);
  assert.equal(w.type === "stdio" && w.env?.A, "1");
});

test("stack-trace paths from Windows servers are matched against the repo", () => {
  const repo = bin({ "src/app/page.ts": "" });
  const inRepo = inRepoChecker(repo)!;
  assert.equal(inRepo("C:\\build\\src\\app\\page.ts"), true);
  assert.equal(inRepo("webpack:///src/app/page.ts"), true);
  assert.equal(inRepo("/srv/app/src/app/page.ts"), true);
  assert.equal(inRepo("C:\\build\\src\\other.ts"), false);
});

if (process.platform === "win32") {
  test("on this Windows machine, npm and git are found and npm runs without a shell", () => {
    assert.ok(resolveCommand("git"), "git");
    const npm = toolCommand("npm", ["--version"]);
    const shim = resolveCommand("npm");
    assert.equal(npm.command, process.execPath, `${JSON.stringify(npm)}\n${shim ? fs.readFileSync(shim, "utf8") : "npm not found"}`);
    const r = spawnSync(npm.command, npm.args, { encoding: "utf8" });
    assert.match(r.stdout, /^\d+\.\d+\.\d+/);
  });
}
