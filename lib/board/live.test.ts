import assert from "node:assert/strict";
import { test } from "node:test";
import { compareOutlines, endpointKey, judge, outlinesOf, summary } from "./live";
import { SEEDERS, parseDsn } from "./seed";
import type { RunRecord, ServiceSnapshot } from "./types";

const snap = (over: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({
  service: "stripe",
  label: "Stripe",
  ok: true,
  fetchedAt: 0,
  metrics: [{ id: "mrr", label: "MRR", value: "$10" }],
  items: [],
  ...over,
});
const run = (outline: unknown, over: Partial<RunRecord["calls"][0]> = {}): RunRecord => ({
  service: "stripe",
  at: 0,
  ms: 120,
  ok: true,
  demo: false,
  calls: [{ method: "GET", url: "https://api.stripe.com/v1/charges?limit=100", ms: 100, ok: true, status: 200, outline, ...over }],
});

test("compareOutlines finds removed and retyped fields, and new ones", () => {
  const before = { data: ["3 ×", { id: "string", amount: "number", created: "number", refunded: "null" }], has_more: "boolean" };
  const after = { data: ["5 ×", { id: "string", amount: "string", fee: "number", refunded: "number" }], has_more: "boolean" };
  const d = compareOutlines(before, after);
  assert.deepEqual(d.removed.sort(), ["data[].amount (was number, now string)", "data[].created"]);
  assert.deepEqual(d.added, ["data[].fee"]);
});

test("compareOutlines ignores empty lists and dates that read as strings", () => {
  assert.deepEqual(compareOutlines({ data: ["2 ×", { a: "string" }] }, { data: [] }), { removed: [], added: [] });
  assert.deepEqual(compareOutlines({ at: "date" }, { at: "string" }), { removed: [], added: [] });
});

test("endpointKey swaps ids for placeholders and drops the query", () => {
  assert.equal(endpointKey("GET", "https://sentry.io/api/0/projects/acme/web/issues/?query=x"), "GET sentry.io/api/0/projects/acme/web/issues/");
  assert.equal(endpointKey("GET", "https://api.github.com/repos/a/b/actions/runs/123456"), "GET api.github.com/repos/a/b/actions/runs/:id");
});

test("judge passes a working tool and fails a broken or changed one", () => {
  const o = { data: ["1 ×", { id: "string", amount: "number" }] };
  assert.equal(judge("Stripe", snap(), run(o), { seeded: false }).status, "pass");

  const broken = judge("Stripe", snap({ ok: false, error: "Stripe's charges list has changed shape", errorKind: "drift" }), run(o), { seeded: false });
  assert.equal(broken.status, "fail");
  assert.match(broken.problems[0], /^Response changed: /);

  const baseline = outlinesOf(run({ data: ["1 ×", { id: "string", amount: "number", created: "number" }] }));
  const changed = judge("Stripe", snap(), run(o), { seeded: false, baseline });
  assert.equal(changed.status, "fail");
  assert.match(changed.problems[0], /no longer has: data\[\]\.created/);
});

test("judge expects the planted problem only on a seeded run", () => {
  const o = { data: [] };
  assert.equal(judge("Stripe", snap(), run(o), { seeded: false }).status, "pass");
  const r = judge("Stripe", snap(), run(o), { seeded: true });
  assert.equal(r.status, "fail");
  assert.match(r.problems[0], /declined payments/);
  const found = snap({ items: [{ id: "x", service: "stripe", tone: "warn", title: "3 failed", at: 1, kind: "stripe.failed-payments" }] });
  assert.equal(judge("Stripe", found, run(o), { seeded: true }).status, "pass");
});

test("judge notes a rate limit running low", () => {
  const r = judge("Stripe", snap(), run({}, { rate: { remaining: 3, limit: 100 } }), { seeded: false });
  assert.equal(r.status, "pass");
  assert.match(r.notes[0], /3 of 100 requests left/);
});

test("summary counts what ran", () => {
  const md = summary(
    [
      { service: "stripe", name: "Stripe", status: "pass", problems: [], notes: [] },
      { service: "sentry", name: "Sentry", status: "fail", problems: ["a | b"], notes: [] },
      { service: "linear", name: "Linear", status: "skip", problems: [], notes: ["Not configured"] },
    ],
    false,
  );
  assert.match(md, /1 of 2 failing/);
  assert.match(md, /a \\\| b/);
});

const seeder = (id: string) => SEEDERS.find((s) => s.id === id)!;

test("the Stripe seeder refuses live keys", () => {
  assert.throws(() => seeder("stripe").requests("sk_live_abc", 0), /test-mode key/);
  assert.throws(() => seeder("stripe").requests("rk_live_abc", 0), /test-mode key/);
  const reqs = seeder("stripe").requests("sk_test_abc", 0);
  assert.equal(reqs.length, 3);
  assert.match(reqs[0].body!, /payment_method=pm_card_chargeDeclined/);
  assert.deepEqual(reqs[0].okStatus, [200, 402]);
});

test("the Sentry seeder builds an envelope from a DSN", () => {
  assert.deepEqual(parseDsn("https://abc123@o9.ingest.us.sentry.io/4507"), { key: "abc123", origin: "https://o9.ingest.us.sentry.io", project: "4507" });
  assert.throws(() => parseDsn("https://o9.ingest.sentry.io/4507"), /Sentry DSN/);
  const [r] = seeder("sentry").requests("https://abc123@o9.ingest.sentry.io/4507", Date.UTC(2026, 11, 2));
  assert.equal(r.url, "https://o9.ingest.sentry.io/api/4507/envelope/");
  assert.match(r.headers["X-Sentry-Auth"], /sentry_key=abc123/);
  const [header, item, event] = r.body!.split("\n").map((l) => JSON.parse(l));
  assert.equal(header.event_id, event.event_id);
  assert.equal(item.type, "event");
  assert.equal(event.level, "fatal");
});

test("the GitHub, Vercel and PostHog seeders check their settings", () => {
  const [gh] = seeder("github").requests(JSON.stringify({ repo: "me/canary", token: "t" }), 0);
  assert.equal(gh.url, "https://api.github.com/repos/me/canary/actions/workflows/fail.yml/dispatches");
  assert.deepEqual(JSON.parse(gh.body!), { ref: "main" });
  assert.throws(() => seeder("github").requests("not json", 0), /should be JSON/);
  assert.throws(() => seeder("vercel").requests("https://example.com/hook", 0), /deploy hook/);
  assert.equal(seeder("vercel").requests("https://api.vercel.com/v1/integrations/deploy/prj_1/abc", 0)[0].method, "POST");
  assert.throws(() => seeder("posthog").requests(JSON.stringify({ key: "phx_personal" }), 0), /phc_/);
  const [ph] = seeder("posthog").requests(JSON.stringify({ key: "phc_x", keyEvent: "signed_up" }), 0);
  assert.equal(JSON.parse(ph.body!).batch.length, 3);
});
