import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

// The website and the desktop app's own pages use brand/tokens.css; the app uses app/globals.css.
// Keep them identical so every surface looks like one product.
test("brand/tokens.css has the same design tokens as the app", () => {
  const root = path.resolve(__dirname, "..");
  const vars = (css: string) => [...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => `${m[1]}: ${m[2].trim()}`);
  const app = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
  const tokens = fs.readFileSync(path.join(root, "brand/tokens.css"), "utf8");
  // globals.css declares the tokens first (light, then dark), before any component styles.
  const appTokens = vars(app.slice(0, app.indexOf("* { box-sizing")));
  assert.ok(appTokens.length > 40);
  assert.deepEqual(vars(tokens), appTokens);
});

test("the desktop app's own pages use the brand files unchanged", () => {
  const root = path.resolve(__dirname, "..");
  for (const f of ["tokens.css", "mark.svg"]) {
    assert.equal(fs.readFileSync(path.join(root, "desktop/pages", f), "utf8"), fs.readFileSync(path.join(root, "brand", f), "utf8"), `desktop/pages/${f} differs from brand/${f}`);
  }
});

test("the website uses the brand files unchanged", () => {
  const root = path.resolve(__dirname, "..");
  for (const f of ["tokens.css", "mark.svg"]) {
    assert.equal(fs.readFileSync(path.join(root, "site", f), "utf8"), fs.readFileSync(path.join(root, "brand", f), "utf8"), `site/${f} differs from brand/${f}: copy brand/${f} into site/`);
  }
});
