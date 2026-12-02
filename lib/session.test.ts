import assert from "node:assert/strict";
import { test } from "node:test";

test("launch token: taken from the environment once, then removed so child processes never see it", async () => {
  process.env.SEAMWELL_LAUNCH_TOKEN = "a".repeat(48);
  const { cookieName, hasSession, launch, tokenMatches } = await import("./session");
  assert.deepEqual(launch(), { token: "a".repeat(48), generated: false });
  assert.equal(process.env.SEAMWELL_LAUNCH_TOKEN, undefined, "gone from the environment");
  process.env.SEAMWELL_LAUNCH_TOKEN = "b".repeat(48);
  assert.equal(launch().token, "a".repeat(48), "a later value doesn't replace it");
  assert.equal(process.env.SEAMWELL_LAUNCH_TOKEN, undefined);

  assert.equal(tokenMatches("a".repeat(48)), true);
  for (const bad of ["", "a", "a".repeat(47), "a".repeat(49), "b".repeat(48), null, undefined]) assert.equal(tokenMatches(bad), false, String(bad));

  assert.equal(cookieName("127.0.0.1:3100"), "seamwell_3100");
  assert.equal(cookieName("localhost:3102"), "seamwell_3102", "one cookie per port: two Seamwells don't overwrite each other");

  const req = (headers: Record<string, string>) => new Request("http://127.0.0.1:3100/api/board", { headers: { host: "127.0.0.1:3100", ...headers } });
  assert.equal(hasSession(req({})), false);
  assert.equal(hasSession(req({ cookie: `theme=dark; seamwell_3100=${"a".repeat(48)}` })), true);
  assert.equal(hasSession(req({ cookie: `seamwell_3102=${"a".repeat(48)}` })), false, "another port's cookie doesn't count");
  assert.equal(hasSession(req({ "x-seamwell-token": "a".repeat(48) })), true);
  assert.equal(hasSession(req({ "x-seamwell-token": "nope" })), false);
});
