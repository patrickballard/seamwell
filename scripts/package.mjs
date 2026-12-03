#!/usr/bin/env node
// Builds the self-contained server that the published `seamwell` command runs.
//
//   dist/app/server.js        Next.js standalone server
//   dist/app/.next-pkg/       the compiled app (server + static assets)
//   dist/app/_modules/        its runtime dependencies (plain JavaScript only)
//
// npm never publishes folders named node_modules, so dependencies ship as _modules and
// bin/seamwell.mjs points Node at them with NODE_PATH.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = ".next-pkg";
const build = path.join(root, DIST_DIR);
const out = path.join(root, "dist", "app");

fs.rmSync(build, { recursive: true, force: true });
fs.rmSync(path.join(root, "dist"), { recursive: true, force: true });

console.log("Building the standalone server…");
execFileSync(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "build"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, SEAMWELL_PACKAGE: "1", SEAMWELL_DIST_DIR: DIST_DIR, NEXT_TELEMETRY_DISABLED: "1" },
});

const standalone = path.join(build, "standalone");
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, dereference: true });

fs.mkdirSync(out, { recursive: true });
copy(path.join(standalone, "server.js"), path.join(out, "server.js"));
copy(path.join(standalone, DIST_DIR), path.join(out, DIST_DIR));
fs.rmSync(path.join(out, DIST_DIR, "cache"), { recursive: true, force: true });
copy(path.join(build, "static"), path.join(out, DIST_DIR, "static"));
copy(path.join(standalone, "node_modules"), path.join(out, "_modules"));
// Only plain JavaScript may ship: a native binary built here would break on another OS.
for (const bad of ["sharp", "@img"]) fs.rmSync(path.join(out, "_modules", bad), { recursive: true, force: true });
fs.writeFileSync(path.join(out, "package.json"), JSON.stringify({ private: true, type: "commonjs" }, null, 2));

// Next.js writes the build folder's absolute path into the server config. It isn't used once
// packaged (the build folder doesn't exist on anyone else's machine), and it would publish the
// packager's username, so replace it. Then refuse to ship if any home path is left.
const home = os.homedir();
// A path as it can appear in the build: as is, JSON-escaped (Windows backslashes doubled), or with forward slashes.
const forms = (p) => [...new Set([p, p.replaceAll("\\", "\\\\"), p.replaceAll("\\", "/")])].sort((a, b) => b.length - a.length);
const texts = [];
const listText = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listText(p);
    else if (/\.(js|cjs|mjs|json|html|rsc|txt|map|css)$/.test(e.name)) texts.push(p);
  }
};
listText(out);
for (const p of texts) {
  let s = fs.readFileSync(p, "utf8");
  const before = s;
  for (const f of forms(root)) s = s.split(f).join("/seamwell");
  if (s !== before) fs.writeFileSync(p, s);
}
// Case-insensitively on Windows, where C:\Users\Runner and c:\users\runner are the same folder.
const has = (s, needle) => (process.platform === "win32" ? s.toLowerCase().includes(needle.toLowerCase()) : s.includes(needle));
const leaks = texts.filter((p) => forms(home).some((f) => has(fs.readFileSync(p, "utf8"), f))).map((p) => path.relative(out, p));
if (leaks.length) {
  console.error(`Refusing to package files that contain your home folder (${home}):\n  ${leaks.join("\n  ")}`);
  process.exit(1);
}

const native = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".node")) native.push(path.relative(out, p));
  }
};
walk(out);
if (native.length) {
  console.error(`Refusing to package native binaries (they only run on this OS):\n  ${native.join("\n  ")}`);
  process.exit(1);
}

const size = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
    const p = path.join(dir, e.name);
    return n + (e.isDirectory() ? size(p) : fs.statSync(p).size);
  }, 0);
console.log(`Packaged dist/app: ${(size(out) / 1048576).toFixed(1)} MB, no native binaries.`);
