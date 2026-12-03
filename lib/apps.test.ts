import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { appSource, cleanScopes, cleanUrl, createApp, deleteApp, framingAllowed, getApp, listApps, readStorage, updateApp, writeStorage } from "./apps";
import { DATA_DIR } from "./store";

test("createApp: pasted code is detected, named from its title, and keeps only known scopes", async () => {
  const a = await createApp({ source: "<html><head><title>Churn watch</title></head><body></body></html>", scopes: ["inbox", "secrets", "inbox"] });
  assert.equal(a.kind, "html");
  assert.equal(a.name, "Churn watch");
  assert.deepEqual(a.scopes, ["inbox"]);
  assert.match(a.id, /^[a-z0-9]{8}$/);
  assert.ok(appSource(a.id)?.includes("Churn watch"));
  // Windows has no Unix file modes (the data folder is locked with icacls instead).
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(DATA_DIR, "apps", `${a.id}.src`)).mode & 0o077, 0, "only you can read it");
  const r = await createApp({ source: "export default function Spend() { return null }", name: "  My   spend  " });
  assert.equal(r.kind, "react");
  assert.equal(r.name, "My spend");
  assert.ok(listApps().some((x) => x.id === r.id));
});

test("createApp: refuses empty, huge, and bad links", async () => {
  await assert.rejects(createApp({ source: "  " }), /Paste the app's code/);
  await assert.rejects(createApp({ source: "x".repeat(2_000_001) }), /over 2 MB/);
  assert.throws(() => cleanUrl("http://example.com"), /https/);
  assert.throws(() => cleanUrl("https://me:pw@example.com"), /passwords/);
  assert.throws(() => cleanUrl("javascript:alert(1)"), /https/);
  assert.equal(cleanUrl("http://localhost:5173/"), "http://localhost:5173/");
});

test("framingAllowed: X-Frame-Options and frame-ancestors decide whether a link can show inside Seamwell", () => {
  assert.equal(framingAllowed(null, null), true);
  assert.equal(framingAllowed("DENY", null), false);
  assert.equal(framingAllowed("SAMEORIGIN", null), false);
  assert.equal(framingAllowed(null, "default-src 'self'; frame-ancestors 'self' https://claude.ai"), false);
  assert.equal(framingAllowed(null, "frame-ancestors *"), true);
  assert.equal(framingAllowed(null, "frame-ancestors http://localhost:3100"), true);
});

test("updateApp, storage and deleteApp", async () => {
  const a = await createApp({ source: "<div>v1</div>", name: "Notes" });
  const b = await updateApp(a.id, { source: "export default function X() { return null }", scopes: ["usage"] });
  assert.equal(b.kind, "react");
  assert.deepEqual(b.scopes, ["usage"]);
  assert.ok(appSource(a.id)?.includes("function X"));
  writeStorage(a.id, "count", 3);
  writeStorage(a.id, "list", [1, 2]);
  assert.deepEqual(readStorage(a.id), { count: 3, list: [1, 2] });
  writeStorage(a.id, "count", null);
  assert.deepEqual(readStorage(a.id), { list: [1, 2] });
  assert.throws(() => writeStorage(a.id, "big", "x".repeat(300_000)), /full/);
  assert.throws(() => writeStorage("nope1234", "k", 1), /No such app/);
  assert.equal(deleteApp(a.id), true);
  assert.equal(getApp(a.id), undefined);
  assert.equal(appSource(a.id), undefined);
  assert.deepEqual(readStorage(a.id), {});
  assert.equal(deleteApp(a.id), false);
});

test("cleanScopes and appSource refuse odd input", () => {
  assert.deepEqual(cleanScopes("inbox"), []);
  assert.deepEqual(cleanScopes(["start", 3, "usage"]), ["start", "usage"]);
  assert.equal(appSource("../threads"), undefined);
});
