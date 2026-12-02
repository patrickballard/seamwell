/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { test } from "node:test";
import { judge } from "../triage/verify";
import { lemonsqueezy, monthlyAmount } from "./connectors/lemonsqueezy";
import { linear } from "./connectors/linear";
import { plausible } from "./connectors/plausible";
import { runConnector } from "./service";
import type { Connector, Http, ServiceSnapshot } from "./types";
import { DAY, HOUR, startOfDayUTC } from "./util";

// `npm test` points SEAMWELL_DATA at a fresh temp folder, so the real credential file is never touched.
assert.ok((process.env.SEAMWELL_DATA ?? "").includes("sw-test"), "run with SEAMWELL_DATA pointing at a temp folder");

const NOW = Date.parse("2026-12-01T15:00:00Z");
type Call = { url: string; init?: Parameters<Http>[1] };

/** Runs a connector against its own demo, optionally rewriting responses, and records every request. */
async function run(c: Connector, opts: { cfg?: Record<string, string>; edit?: (url: string, res: any) => any } = {}) {
  const calls: Call[] = [];
  const http: Http = async (url, init) => {
    calls.push({ url, init });
    const res = structuredClone(c.demo!.http(url, NOW));
    return opts.edit ? opts.edit(url, res) : res;
  };
  const snap = await runConnector(c, opts.cfg ?? c.demo!.config, http, NOW);
  return { snap, calls };
}
const ok = async (...a: Parameters<typeof run>) => {
  const r = await run(...a);
  assert.equal(r.snap.ok, true, r.snap.error);
  return r;
};
const metric = (s: ServiceSnapshot, id: string) => s.metrics.find((m) => m.id === id)!;

// ---------------------------------------------------------------------------------------------
// Linear

test("Linear demo: the urgent checkout bug is the only item; high bugs and an urgent chore aren't", async () => {
  const { snap, calls } = await ok(linear);
  assert.equal(calls.length, 1, "one GraphQL request");
  const { url, init } = calls[0];
  assert.equal(url, "https://api.linear.app/graphql");
  assert.equal(init?.method, "POST");
  assert.equal(init?.headers?.Authorization, "demo", "personal keys are sent without Bearer");
  const body = JSON.parse(init!.body!);
  assert.match(body.query, /^\s*query /);
  assert.doesNotMatch(body.query, /mutation/);
  assert.deepEqual(body.variables.open.team, { key: { eq: "WEB" } });
  assert.deepEqual(body.variables.open.priority, { lte: 2, neq: 0 });

  assert.equal(snap.items.length, 1);
  const item = snap.items[0];
  assert.equal(item.title, "Customers can't upgrade to Pro: checkout returns an error");
  assert.equal(item.tone, "warn");
  assert.equal(item.kind, "linear.urgent-issue");
  assert.match(item.signal!, /^linear:issue:/);
  assert.equal(item.impact?.reason, "Urgent");
  assert.match(item.detail!, /^WEB-412 · Todo · opened 1h ago/);
  assert.equal(NOW - item.at, 70 * 60_000);
  assert.match(item.href!, /^https:\/\/linear\.app\/acme\/issue\/WEB-412\//);

  assert.equal(metric(snap, "bugs").value, "3");
  assert.equal(metric(snap, "bugs").sub, "1 urgent · 2 high");
  assert.equal(metric(snap, "bugs").tone, "warn");
  assert.equal(metric(snap, "progress").value, "6");
  assert.equal(metric(snap, "created").value, "14");
  assert.equal(metric(snap, "created").series?.length, 7);
  assert.equal(metric(snap, "created").series?.reduce((a, b) => a + b), 14);
  assert.equal(snap.href, "https://linear.app/acme/team/WEB/active");

  // Readings: open issues aren't resolved; the urgent bug fixed two days ago is.
  const r = snap.readings!;
  assert.deepEqual(r[item.signal!], { type: "issue", lastSeen: item.at });
  const done = Object.entries(r).filter(([, v]) => v.type === "issue" && v.resolved);
  assert.equal(done.length, 1);
  assert.equal(NOW - (done[0][1] as any).lastSeen, 2 * DAY + 4 * HOUR);
});

test("Linear: no urgent bugs means no items, and a closed one verifies as fixed", async () => {
  const { snap } = await ok(linear, {
    edit: (_, res) => {
      res.data.open.nodes = res.data.open.nodes.filter((i: any) => i.identifier !== "WEB-412");
      return res;
    },
  });
  assert.equal(snap.items.length, 0);
  assert.equal(metric(snap, "bugs").sub, "0 urgent · 2 high");
  assert.equal(metric(snap, "bugs").tone, "ok");

  // WEB-412 later completed: its signal now reads resolved, which the verifier calls fixed.
  const { snap: before } = await ok(linear);
  const signal = before.items[0].signal!;
  const { snap: after } = await ok(linear, {
    edit: (_, res) => {
      const i = res.data.open.nodes.find((n: any) => n.identifier === "WEB-412");
      res.data.open.nodes = res.data.open.nodes.filter((n: any) => n !== i);
      res.data.closed.nodes.push({ ...i, state: { name: "Done", type: "completed" }, completedAt: new Date(NOW - 10 * 60_000).toISOString() });
      return res;
    },
  });
  assert.equal(after.items.length, 0);
  assert.equal(after.readings![signal].type, "issue");
  const v = judge({ source: { signal } as any, since: NOW - HOUR, readings: after.readings!, ok: new Set(["linear"]), now: NOW });
  assert.equal(v?.state, "fixed");
});

test("Linear: no team key queries the whole workspace; GraphQL errors are readable and keep the key out", async () => {
  const { snap, calls } = await ok(linear, { cfg: { key: "lin_api_secret" } });
  const vars = JSON.parse(calls[0].init!.body!).variables;
  assert.equal(vars.open.team, undefined);
  assert.equal(snap.href, "https://linear.app/acme");

  const bad = await runConnector(linear, { key: "lin_api_secret" }, async () => ({ errors: [{ message: "Authentication required, not authenticated" }] }), NOW);
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /^Linear: Authentication required/);
  assert.doesNotMatch(bad.error!, /lin_api_secret/);
});

test("Linear: a busy workspace is capped and not charted", async () => {
  const { snap } = await ok(linear, {
    edit: (_, res) => {
      res.data.created.pageInfo.hasNextPage = true;
      res.data.started.pageInfo.hasNextPage = true;
      return res;
    },
  });
  assert.equal(metric(snap, "created").value, "14+");
  assert.equal(metric(snap, "created").series, undefined);
  assert.equal(metric(snap, "progress").value, "6+");
});

// ---------------------------------------------------------------------------------------------
// Lemon Squeezy

test("Lemon Squeezy demo: healthy store, one past-due subscription as an info item", async () => {
  const { snap, calls } = await ok(lemonsqueezy);
  for (const c of calls) {
    assert.equal(c.init?.method ?? "GET", "GET");
    assert.equal(c.init?.headers?.Authorization, "Bearer demo");
    assert.equal(c.init?.headers?.Accept, "application/vnd.api+json");
    assert.doesNotMatch(c.url, /demo/, "the key never goes in a URL");
  }
  const paths = calls.map((c) => decodeURIComponent(new URL(c.url).pathname + new URL(c.url).search));
  // 147 active subscriptions take two pages; orders stop after the first page reaches a week back.
  assert.equal(paths.filter((p) => p.includes("filter[status]=active")).length, 2);
  assert.equal(paths.filter((p) => p.startsWith("/v1/orders")).length, 1);
  assert.deepEqual(paths.filter((p) => p.startsWith("/v1/prices/")).sort(), ["/v1/prices/301", "/v1/prices/302", "/v1/prices/303"]);
  assert.ok(paths.every((p) => p.startsWith("/v1/prices/") || p.includes("filter[store_id]=48213")));

  assert.match(metric(snap, "mrr").value, /^\$\d,\d{3}$/);
  assert.match(metric(snap, "mrr").sub!, /^147 active subscriptions/);
  assert.equal(metric(snap, "revenue").series?.length, 7);
  assert.match(metric(snap, "revenue").value, /^\$[\d,]+$/);
  assert.equal(metric(snap, "past-due").value, "1");
  assert.equal(metric(snap, "past-due").tone, "info");
  assert.equal(snap.badge, undefined);

  assert.equal(snap.items.length, 1);
  const item = snap.items[0];
  assert.equal(item.tone, "info");
  assert.equal(item.kind, "lemonsqueezy.past-due");
  assert.equal(item.signal, "lemonsqueezy:past-due");
  assert.equal(item.title, "One Acme Templates subscription is past due");
  assert.equal(item.impact?.reason, "$19/mo at risk");
  assert.deepEqual(snap.readings!["lemonsqueezy:past-due"], { type: "issue", lastSeen: item.at, resolved: false });
  assert.deepEqual(snap.readings!["lemonsqueezy:failed-payments"], { type: "issue", lastSeen: 0, resolved: true });
});

test("Lemon Squeezy: MRR matches the demo's prices; unpaid subscriptions warn", async () => {
  const { snap } = await ok(lemonsqueezy, {
    edit: (url, res) => {
      if (url.includes("filter%5Bstatus%5D=unpaid") || url.includes("filter[status]=unpaid")) {
        const pd: any = lemonsqueezy.demo!.http(url.replace(/unpaid/, "past_due"), NOW);
        res.data = pd.data.map((s: any) => ({ ...s, id: "777", attributes: { ...s.attributes, status: "unpaid", status_formatted: "Unpaid" } }));
      }
      return res;
    },
  });
  assert.equal(metric(snap, "past-due").value, "2");
  assert.equal(metric(snap, "past-due").tone, "warn");
  assert.equal(snap.items[0].tone, "warn");
  assert.equal(snap.items[0].title, "2 subscriptions are past due or unpaid");

  // Recompute MRR by hand from the active pages.
  let cents = 0;
  for (const page of [1, 2]) {
    const res: any = lemonsqueezy.demo!.http(`https://api.lemonsqueezy.com/v1/subscriptions?filter[store_id]=48213&filter[status]=active&page[size]=100&page[number]=${page}`, NOW);
    for (const s of res.data) {
      const item = s.attributes.first_subscription_item;
      const p: any = lemonsqueezy.demo!.http(`https://api.lemonsqueezy.com/v1/prices/${item.price_id}`, NOW);
      cents += monthlyAmount(p.data.attributes, item.quantity);
    }
  }
  assert.equal(metric(snap, "mrr").value, `$${Math.round(cents / 100).toLocaleString("en-US")}`);
});

test("Lemon Squeezy: a burst of failed orders in 24 hours is a bad item; test-mode data shows a badge", async () => {
  const { snap } = await ok(lemonsqueezy, {
    edit: (url, res) => {
      if (new URL(url).pathname === "/v1/orders") {
        for (const o of res.data.slice(0, 4)) {
          o.attributes.status = "failed";
          o.attributes.status_formatted = "Failed";
          o.attributes.test_mode = true;
        }
      }
      return res;
    },
  });
  const failed = snap.items.find((i) => i.kind === "lemonsqueezy.failed-payments")!;
  assert.equal(failed.tone, "bad");
  assert.equal(failed.title, "4 failed payments in the last 24 hours");
  assert.equal(failed.signal, "lemonsqueezy:failed-payments");
  assert.match(failed.impact!.reason, /at risk$/);
  const r = snap.readings!["lemonsqueezy:failed-payments"];
  assert.equal(r.type === "issue" && r.resolved, false);
  assert.equal(snap.badge, "test mode");
});

test("Lemon Squeezy: monthly amounts for yearly, package, tiered and usage-based prices", () => {
  assert.equal(monthlyAmount({ renewal_interval_unit: "year", renewal_interval_quantity: 1, unit_price: 12000, scheme: "standard" }), 1000);
  assert.equal(monthlyAmount({ renewal_interval_unit: "month", renewal_interval_quantity: 3, unit_price: 3000, scheme: "standard" }, 2), 2000);
  assert.equal(monthlyAmount({ renewal_interval_unit: "month", unit_price: 500, scheme: "package", package_size: 10 }, 25), 1500);
  const tiers = [
    { last_unit: 5, unit_price: 1000 },
    { last_unit: "inf", unit_price: 800 },
  ];
  assert.equal(monthlyAmount({ renewal_interval_unit: "month", scheme: "graduated", tiers }, 7), 5 * 1000 + 2 * 800);
  assert.equal(monthlyAmount({ renewal_interval_unit: "month", scheme: "volume", tiers }, 7), 7 * 800);
  assert.equal(monthlyAmount({ renewal_interval_unit: "month", unit_price: 10, usage_aggregation: "sum" }, 1), 0);
  assert.equal(monthlyAmount(undefined), 0);
});

test("Lemon Squeezy: a store id that isn't a number is a readable error", async () => {
  const { snap } = await run(lemonsqueezy, { cfg: { key: "k", store: "acme-templates" } });
  assert.equal(snap.ok, false);
  assert.match(snap.error!, /Store ID should be a number/);
});

// ---------------------------------------------------------------------------------------------
// Plausible

/** A Plausible v2 response: full days of `daily` visitors ending yesterday, then `today` so far. */
function plausibleHttp(daily: (i: number) => number, today: number, offset = "+00:00", calls: Call[] = []): Http {
  return async (url, init) => {
    calls.push({ url, init });
    const body = JSON.parse(init!.body!);
    const results = [];
    for (let i = 14; i >= 0; i--) {
      const v = i === 0 ? today : daily(i);
      results.push({ dimensions: [new Date(startOfDayUTC(NOW) - i * DAY).toISOString().slice(0, 10)], metrics: [v, Math.round(v * 1.2), v * 3, 50] });
    }
    return { results, meta: {}, query: { ...body, date_range: [`${body.date_range[0]}T00:00:00${offset}`, `${body.date_range[1]}T23:59:59${offset}`] } };
  };
}

test("Plausible demo: normal traffic on acme.com, no items, and a daily reading", async () => {
  const { snap, calls } = await ok(plausible);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "https://plausible.io/api/v2/query");
  assert.equal(init?.method, "POST");
  assert.equal(init?.headers?.Authorization, "Bearer demo");
  const body = JSON.parse(init!.body!);
  assert.equal(body.site_id, "acme.com");
  assert.deepEqual(body.metrics, ["visitors", "visits", "pageviews", "bounce_rate"]);
  assert.deepEqual(body.dimensions, ["time:day"]);
  assert.deepEqual(body.date_range, ["2026-11-16", "2026-12-02"]);

  assert.equal(snap.items.length, 0);
  assert.equal(metric(snap, "visitors").series?.length, 7);
  assert.match(metric(snap, "visitors").sub!, /^Usually about [\d,]+ by this time$/);
  assert.equal(metric(snap, "visitors").tone, undefined);
  assert.equal(metric(snap, "pageviews").series?.length, 7);
  assert.match(metric(snap, "bounce").value, /^\d\d%$/);
  assert.equal(snap.href, "https://plausible.io/acme.com");

  const r = snap.readings!["plausible:visitors"];
  assert.equal(r.type, "daily");
  if (r.type !== "daily") return;
  assert.equal(r.days.length, 14);
  assert.equal(r.days[13].start, startOfDayUTC(NOW) - DAY);
  assert.equal(r.dayFraction, 15 / 24);
  assert.ok(r.baseline > 1000);
});

test("Plausible: traffic collapsing today is a bad item; a quiet small site is not", async () => {
  const s = await runConnector(plausible, { site: "https://acme.com/", key: "k" }, plausibleHttp(() => 2000, 150), NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(s.items.length, 1);
  const item = s.items[0];
  assert.equal(item.tone, "bad");
  assert.equal(item.kind, "plausible.visitors-drop");
  assert.equal(item.signal, "plausible:visitors");
  assert.equal(item.title, "Visitors down 88% today");
  assert.equal(item.impact?.reason, "1,100 fewer visitors");
  assert.equal(metric(s, "visitors").tone, "bad");

  // The same shape on a site with a handful of visitors a day isn't worth an item.
  const small = await runConnector(plausible, { site: "acme.com", key: "k" }, plausibleHttp(() => 20, 1), NOW);
  assert.equal(small.items.length, 0);
});

test("Plausible: a drop yesterday warns, but not when it's just the usual weekday dip", async () => {
  // Yesterday (i = 1) at half the usual; every other day steady.
  const half = await runConnector(plausible, { site: "acme.com", key: "k" }, plausibleHttp((i) => (i === 1 ? 1000 : 2000), 1300), NOW);
  assert.equal(half.items.length, 1);
  assert.equal(half.items[0].tone, "warn");
  assert.equal(half.items[0].title, "Visitors down 50% yesterday");

  // Below the threshold: down 30%.
  const mild = await runConnector(plausible, { site: "acme.com", key: "k" }, plausibleHttp((i) => (i === 1 ? 1400 : 2000), 1300), NOW);
  assert.equal(mild.items.length, 0);

  // The same weekday a week earlier (i = 8) was just as quiet, so it's a weekly pattern.
  const weekly = await runConnector(plausible, { site: "acme.com", key: "k" }, plausibleHttp((i) => (i === 1 || i === 8 ? 1000 : 2000), 1300), NOW);
  assert.equal(weekly.items.length, 0);
});

test("Plausible: days follow the site's timezone and the self-hosted URL", async () => {
  const calls: Call[] = [];
  // At 15:00 UTC it's 10:00 in UTC-5, so today is 10/24 done.
  const s = await runConnector(plausible, { site: "acme.com", key: "k", host: "https://stats.acme.com/" }, plausibleHttp(() => 2000, 800, "-05:00", calls), NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(calls[0].url, "https://stats.acme.com/api/v2/query");
  const r = s.readings!["plausible:visitors"];
  assert.ok(r.type === "daily");
  if (r.type !== "daily") return;
  assert.equal(Math.round(r.dayFraction * 24), 10);
  assert.equal(r.days[13].start, startOfDayUTC(NOW) - DAY + 5 * HOUR);
  assert.equal(metric(s, "visitors").sub, `Usually about ${Math.round((2000 * 10) / 24).toLocaleString("en-US")} by this time`);

  const bad = await runConnector(plausible, { site: "acme.com", key: "k", host: "http://stats.acme.com" }, plausibleHttp(() => 1, 1), NOW);
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /https/);
});
