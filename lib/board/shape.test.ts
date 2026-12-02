import assert from "node:assert/strict";
import { test } from "node:test";
import { sentry } from "./connectors/sentry";
import { errorKind, runConnector, sanity } from "./service";
import { DriftError, arr, either, expectShape, isDrift, mismatch, obj, opt, outline, tuple } from "./shape";
import type { CallRecord, FetchResult } from "./types";
import { HttpError, makeLiveHttp, redactUrl } from "./util";

test("shapes accept what matches and allow extra fields", () => {
  const s = obj({ id: either("string", "number"), at: "date", n: "numeric", tags: opt(arr("string")) });
  assert.equal(mismatch({ id: 1, at: "2026-11-30T10:00:00Z", n: "12", extra: true }, s), null);
  assert.equal(mismatch({ id: "x", at: "2026-11-30", n: 3, tags: null }, s), null);
  assert.equal(mismatch([["2026-11-30", 1, "2", 3, "ignored"]], arr(tuple("date", "numeric", "numeric", "numeric"))), null);
});

test("shapes name the first field that's off", () => {
  const s = obj({ items: arr(obj({ lastSeen: "date" })) });
  assert.deepEqual(mismatch({ items: [{ lastSeen: "2026-11-30" }, { lastSeen: null }] }, s), ["items[1].lastSeen", "a date", "null"]);
  assert.deepEqual(mismatch({ results: [] }, s), ["items", "a list", "nothing"]);
  assert.deepEqual(mismatch({ n: "twelve" }, obj({ n: "numeric" })), ["n", "a number", '"twelve"']);
});

test("expectShape throws a drift error that names the service", () => {
  assert.throws(
    () => expectShape("Sentry", "issues list", { detail: "moved" }, arr("any")),
    (e: Error) => isDrift(e) && /Sentry's issues list has changed shape/.test(e.message) && /should be a list but is an object/.test(e.message),
  );
  const v = [{ a: 1 }];
  assert.equal(expectShape("X", "y", v, arr(obj({ a: "number" }))), v);
});

test("outline keeps structure and drops every value", () => {
  const o = outline({ email: "pat@example.com", amount: 4200, at: "2026-11-30T10:00:00Z", list: [{ token: "sk_live_x" }, { token: "y" }], none: null });
  assert.deepEqual(o, { email: "string", amount: "number", at: "date", list: ["2 ×", { token: "string" }], none: "null" });
  assert.ok(!JSON.stringify(o).includes("example.com"));
  assert.ok(!JSON.stringify(o).includes("sk_live"));
});

test("sanity rejects NaN metrics, bad times and broken readings", () => {
  const base: FetchResult = { metrics: [{ id: "a", label: "Users", value: "12" }], items: [] };
  assert.doesNotThrow(() => sanity("X", base));
  assert.throws(() => sanity("X", { ...base, metrics: [{ id: "a", label: "Users", value: "NaN" }] }), /Users came out as "NaN"/);
  assert.throws(() => sanity("X", { ...base, metrics: [{ id: "a", label: "Users", value: "1", series: [1, NaN] }] }), DriftError);
  assert.throws(() => sanity("X", { ...base, items: [{ id: "i", tone: "bad", title: "Boom", at: NaN }] }), /"Boom" has no valid time/);
  assert.throws(() => sanity("X", { ...base, readings: { "x:1": { type: "issue", lastSeen: NaN } } }), /for x:1/);
  // Text that merely mentions undefined, in a title or a sub line, is fine.
  assert.doesNotThrow(() =>
    sanity("X", { metrics: [{ id: "a", label: "L", value: "1", sub: "fix undefined is not a function" }], items: [{ id: "i", tone: "bad", title: "TypeError: undefined", at: 1 }] }),
  );
});

test("a changed response becomes a drift snapshot, not wrong numbers", async () => {
  const snap = await runConnector(sentry, { org: "a", project: "b", token: "t" }, async () => ({ issues: [] }), Date.now());
  assert.equal(snap.ok, false);
  assert.equal(snap.errorKind, "drift");
  assert.match(snap.error!, /Sentry's issues list has changed shape/);
});

test("error kinds", () => {
  assert.equal(errorKind(new DriftError("x")), "drift");
  assert.equal(errorKind(new HttpError(401, "x")), "auth");
  assert.equal(errorKind(new HttpError(429, "x")), "rate");
  assert.equal(errorKind(new HttpError(500, "x")), "other");
  assert.equal(errorKind(Object.assign(new Error("t"), { name: "TimeoutError" })), "network");
  assert.equal(errorKind(new TypeError("fetch failed")), "network");
});

test("redactUrl hides token-like query parameters", () => {
  const u = redactUrl("https://plausible.io/api/v2?site_id=a.com&api_key=SECRET&auth=x&limit=10");
  assert.ok(!u.includes("SECRET"));
  assert.match(u, /site_id=a.com/);
  assert.match(u, /limit=10/);
  assert.match(u, /api_key=REDACTED/);
  assert.ok(!redactUrl("https://user:pw@example.com/x").includes("pw"));
});

test("the live client records each call without headers", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: [{ email: "pat@example.com" }] }), {
      status: 200,
      headers: { "x-ratelimit-remaining": "4999", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "1900000000" },
    })) as typeof fetch;
  try {
    const calls: CallRecord[] = [];
    const out = await makeLiveHttp(calls)("https://api.example.com/v1/things?token=abc", { headers: { Authorization: "Bearer SECRET" } });
    assert.deepEqual(out, { data: [{ email: "pat@example.com" }] });
    assert.equal(calls.length, 1);
    const c = calls[0];
    assert.equal(c.ok, true);
    assert.equal(c.status, 200);
    assert.deepEqual(c.rate, { remaining: 4999, limit: 5000, reset: 1_900_000_000_000 });
    assert.deepEqual(c.outline, { data: ["1 ×", { email: "string" }] });
    assert.ok(!JSON.stringify(c).includes("SECRET"));
    assert.ok(!c.url.includes("abc"));
  } finally {
    globalThis.fetch = real;
  }
});

test("the live client explains a response that isn't JSON", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<html>login</html>", { status: 200 })) as typeof fetch;
  try {
    const calls: CallRecord[] = [];
    await assert.rejects(makeLiveHttp(calls)("https://api.example.com/x"), /isn't JSON/);
    assert.equal(calls[0].ok, false);
    assert.match(calls[0].error!, /isn't JSON/);
  } finally {
    globalThis.fetch = real;
  }
});
