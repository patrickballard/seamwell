import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { threadServers } from "./fix/mcp";
import { cleanPlugins, defaultPlugins } from "./plugins";
import { installSkills, pluginServers, skillsNote } from "./plugins-server";

test("cleanPlugins keeps known ids once; defaults include docs and the core skills", () => {
  assert.deepEqual(cleanPlugins(["context7", "nope", "context7", 3]), ["context7"]);
  assert.equal(cleanPlugins("x"), undefined);
  assert.ok(defaultPlugins().includes("context7") && defaultPlugins().includes("skill-verify"));
});

test("plugin servers are pinned and join the thread's tool servers", () => {
  const s = pluginServers({ plugins: ["context7", "playwright", "skill-verify"] });
  assert.deepEqual(Object.keys(s), ["context7", "playwright"]);
  assert.ok(s.playwright.type === "stdio" && s.playwright.args.some((a) => /@playwright\/mcp@\d+\.\d+\.\d+$/.test(a)));
  const all = threadServers({ plugins: ["context7"], mcp: [] } as never, () => undefined);
  assert.deepEqual(Object.keys(all), ["context7"]);
});

test("installSkills writes SKILL.md files that git doesn't see", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-skills-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q");
  fs.writeFileSync(path.join(dir, "a.txt"), "a");
  g("add", ".");
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const names = installSkills({ plugins: ["skill-verify", "skill-incident-fix", "context7"], worktreePath: dir });
  assert.deepEqual(names, ["seamwell-verify-before-done", "seamwell-incident-fix"]);
  const file = path.join(dir, ".agents/skills/seamwell-verify-before-done/SKILL.md");
  assert.match(fs.readFileSync(file, "utf8"), /^---\nname: seamwell-verify-before-done\ndescription: /);
  assert.ok(fs.existsSync(path.join(dir, ".claude/skills/seamwell-incident-fix/SKILL.md")));
  assert.equal(g("status", "--porcelain").trim(), "", "skills are excluded from git");
  installSkills({ plugins: ["skill-verify"], worktreePath: dir });
  const exclude = fs.readFileSync(path.join(dir, ".git/info/exclude"), "utf8");
  assert.equal(exclude.split("/.agents/skills/seamwell-*/").length, 2, "exclude lines written once");
  assert.match(skillsNote(names), /\.agents\/skills\/ \(seamwell-verify-before-done, seamwell-incident-fix\)/);
  assert.equal(skillsNote([]), "");
  fs.rmSync(dir, { recursive: true, force: true });
});
