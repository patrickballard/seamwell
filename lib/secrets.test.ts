import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as config from "./board/config";
import { CONNECTORS } from "./board/service";
import { setSecretStoreForTests, type SecretStore } from "./secrets";

const byId = Object.fromEntries(CONNECTORS.map((c) => [c.id, c]));
const FILE = path.join(process.env.SEAMWELL_DATA ?? "", "connections.json");

function memoryStore(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { label: "test keychain", data, get: (k) => data.get(k), set: (k, v) => void data.set(k, v), delete: (k) => void data.delete(k) };
}

test("with a keychain, tokens go there and the file only holds a placeholder", () => {
  const store = memoryStore();
  setSecretStoreForTests(store);
  config.saveConfig(byId.sentry, { org: "acme", project: "web", token: "sntrys_SECRET_9876", host: "https://sentry.io" });
  const onDisk = fs.readFileSync(FILE, "utf8");
  assert.ok(!onDisk.includes("SECRET"), "token isn't in the file");
  assert.equal(JSON.parse(onDisk).sentry.token, config.IN_KEYCHAIN);
  assert.equal(store.data.get("sentry.token"), "sntrys_SECRET_9876");
  assert.equal(config.getConfig("sentry")!.token, "sntrys_SECRET_9876", "reads resolve the real token");
  assert.equal(config.view(byId.sentry).values.token, "••••9876");

  config.deleteConfig(byId.sentry);
  assert.equal(store.data.has("sentry.token"), false, "disconnecting removes it from the keychain");
  assert.equal(config.getConfig("sentry"), undefined);
});

test("tokens saved in the file before keychain support move into the keychain", () => {
  setSecretStoreForTests(null);
  config.saveConfig(byId.stripe, { key: "rk_test_OLDPLAIN1234" });
  assert.ok(fs.readFileSync(FILE, "utf8").includes("rk_test_OLDPLAIN1234"), "file mode keeps it in the file");

  const store = memoryStore();
  setSecretStoreForTests(store);
  config.view(byId.stripe); // opening Connections reads each connection
  assert.ok(!fs.readFileSync(FILE, "utf8").includes("OLDPLAIN"), "moved out of the file");
  assert.equal(store.data.get("stripe.key"), "rk_test_OLDPLAIN1234");
  assert.equal(config.getConfig("stripe")!.key, "rk_test_OLDPLAIN1234");
  config.deleteConfig(byId.stripe);
});

test("a token deleted from the keychain counts as not set, so the connection asks for it again", () => {
  const store = memoryStore();
  setSecretStoreForTests(store);
  config.saveConfig(byId.posthog, { project: "1", token: "phx_X", host: "https://us.posthog.com" });
  store.data.clear(); // e.g. the user removed it in Keychain Access
  config.clearSecretCacheForTests(); // as after a restart
  const cfg = config.getConfig("posthog")!;
  assert.equal(cfg.token, undefined);
  assert.equal(cfg.project, "1", "other settings are kept");
  assert.match(config.resolveValues(byId.posthog, { project: "1", token: "••••phX" }).error ?? "", /Personal API key is required/);
  config.deleteConfig(byId.posthog);
  setSecretStoreForTests(null);
});

if (process.platform === "win32") {
  test("Windows Credential Manager: a token round-trips through PowerShell, newlines and non-ASCII included", async () => {
    const { windowsCredentialStore: store } = await import("./secrets");
    const key = `test-${process.pid}-${Date.now()}`;
    const value = 'ghp_abc "quoted" $notavar `tick` ünïcödé\nsecond line';
    try {
      // A single read, before anything is cached.
      assert.equal(store.get(`${key}-missing`), undefined);
      store.set(key, value);
      // Loading reads every Seamwell credential back from the Credential Manager, not the cache.
      assert.equal(store.probe(), true);
      assert.equal(store.get(key), value);
      store.delete(key);
      assert.equal(store.probe(), true);
      assert.equal(store.get(key), undefined);
    } finally {
      store.delete(key);
    }
    assert.throws(() => store.set(key, "x".repeat(3000)), /too long/);
  });
}
