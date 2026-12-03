import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pluginSkillFiles } from "./plugin-package";

const root = path.resolve(__dirname, "..");

test("the Claude Code plugin ships the same skills Seamwell gives its agents", () => {
  const files = pluginSkillFiles();
  assert.equal(Object.keys(files).length, 4);
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, "plugins/seamwell", rel);
    assert.equal(fs.readFileSync(p, "utf8"), text, `${rel} is out of date: regenerate it from lib/plugins-server.ts SKILLS`);
  }
});

test("the plugin's version follows Seamwell's, and the marketplace points at it", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const plugin = JSON.parse(fs.readFileSync(path.join(root, "plugins/seamwell/.claude-plugin/plugin.json"), "utf8"));
  const market = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/marketplace.json"), "utf8"));
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.name, "seamwell");
  assert.deepEqual(market.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [["seamwell", "./plugins/seamwell"]]);
});
