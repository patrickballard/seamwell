import assert from "node:assert/strict";
import { test } from "node:test";
import { baseten } from "./connectors/baseten";
import { huggingface } from "./connectors/huggingface";
import { runConnector } from "./service";
import type { Connector, Http, Metric, Reading } from "./types";
import { DAY, HOUR, HttpError, MINUTE } from "./util";

const NOW = Date.parse("2026-12-01T15:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

/** Runs a connector against its own demo data (or `http`), recording every request. */
async function run(c: Connector, http?: Http, cfg = c.demo!.config) {
  const urls: string[] = [];
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const s = await runConnector(
    c,
    cfg,
    async (url, init) => {
      urls.push(url);
      calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body });
      return http ? http(url, init) : c.demo!.http(url, NOW);
    },
    NOW,
  );
  return { ...s, urls, calls };
}
async function runOk(c: Connector, http?: Http, cfg = c.demo!.config) {
  const s = await run(c, http, cfg);
  assert.equal(s.ok, true, s.error);
  return s;
}
const metric = (s: { metrics: Metric[] }, id: string) => s.metrics.find((m) => m.id === id)!;
const reading = (s: { readings?: Record<string, Reading> }, signal: string) => s.readings?.[signal];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------- Hugging Face

type HfEndpoint = { name: string; status: Record<string, unknown> };
/** The demo, with some endpoints' status changed. */
function hfWith(patch: Record<string, Record<string, unknown>>, extra?: (url: string) => unknown): Http {
  return async (url) => {
    const e = extra?.(url);
    if (e !== undefined) return e;
    const r = clone(huggingface.demo!.http(url, NOW)) as { items?: HfEndpoint[] };
    if (new URL(url).pathname === "/v2/endpoint/acme") {
      r.items = r.items!.map((ep) => (patch[ep.name] ? { ...ep, status: { ...ep.status, ...patch[ep.name] } } : ep));
    }
    return r;
  };
}

test("Hugging Face: the Acme demo is healthy, with traffic, replicas and a spend rate", async () => {
  const s = await runOk(huggingface);
  assert.deepEqual(
    s.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
    [
      "GET /v2/endpoint/acme",
      "GET /v2/compute/acme",
      "POST /v2/endpoint/acme/invoice-summariser/metrics/response-status-code-grouped",
      "POST /v2/endpoint/acme/invoice-embeddings/metrics/response-status-code-grouped",
      "POST /v2/endpoint/acme/receipt-layout/metrics/response-status-code-grouped",
    ],
    "metrics for running endpoints and one used today, not the paused one",
  );
  assert.equal(new URL(s.urls[0]).searchParams.get("search"), null);
  assert.equal(s.calls[0].headers.Authorization, "Bearer demo");
  assert.deepEqual(JSON.parse(s.calls[2].body!), { start: iso(NOW - DAY), stop: iso(NOW) });

  assert.equal(metric(s, "endpoints").value, "2 running");
  assert.equal(metric(s, "endpoints").sub, "1 scaled to zero · 1 paused");
  assert.equal(metric(s, "endpoints").tone, "ok");
  assert.equal(metric(s, "replicas").value, "3");
  assert.equal(metric(s, "replicas").sub, "3 wanted · up to 7 · 1 GPU endpoint");
  const req = metric(s, "requests");
  assert.match(req.value, /^\d+(\.\d)?K$/);
  assert.equal(req.sub, "<0.1% answered 5xx");
  assert.equal(req.tone, "ok");
  assert.equal(req.series?.length, 24);
  assert.ok(req.series!.every((n) => n > 0));
  // Two L4 replicas at $0.80 and one CPU replica at $0.067.
  assert.equal(metric(s, "spend").value, "$1.67/h");
  assert.equal(metric(s, "spend").sub, "≈$40.01 a day at list price");

  assert.deepEqual(s.items, [], "a scaled-to-zero or paused endpoint is fine");
  assert.equal(s.href, "https://endpoints.huggingface.co/acme/endpoints");
  assert.deepEqual(reading(s, "huggingface:endpoint:invoice-summariser"), { type: "issue", lastSeen: NOW - 20_000, resolved: true });
  assert.equal(reading(s, "huggingface:endpoint:receipt-layout")?.type, "issue");
  assert.equal((reading(s, "huggingface:endpoint:summariser-eval-70b") as { resolved?: boolean }).resolved, true);
  const errs = reading(s, "huggingface:endpoint:invoice-summariser:errors");
  assert.ok(errs?.type === "issue" && errs.resolved === true && errs.lastSeen > NOW - DAY);
});

test("Hugging Face: a failed endpoint is bad, one starting for over 15 minutes is stuck, a fresh start is neither", async () => {
  const s = await runOk(
    huggingface,
    hfWith({
      "invoice-summariser": { state: "failed", errorMessage: "CUDA out of memory", readyReplica: 0, targetReplica: 1, updatedAt: iso(NOW - 40 * MINUTE), lastUsedAt: iso(NOW - 2 * HOUR) },
      "invoice-embeddings": { state: "initializing", message: "Endpoint is initializing", readyReplica: 0, updatedAt: iso(NOW - 22 * MINUTE), lastUsedAt: iso(NOW - 3 * HOUR) },
      "receipt-layout": { state: "initializing", message: "Endpoint is initializing", readyReplica: 0, targetReplica: 1, lastUsedAt: iso(NOW - 4 * MINUTE) },
    }),
  );
  assert.deepEqual(
    s.items.map((i) => [i.title, i.tone, i.kind, i.signal]),
    [
      ["Endpoint invoice-summariser failed", "bad", "huggingface.endpoint-failed", "huggingface:endpoint:invoice-summariser"],
      ["Endpoint invoice-embeddings has been initializing for 22m", "warn", "huggingface.endpoint-stuck", "huggingface:endpoint:invoice-embeddings"],
    ],
  );
  const [failed, stuck] = s.items;
  assert.equal(failed.detail, "CUDA out of memory · meta-llama/Llama-3.1-8B-Instruct · nvidia-l4 x1 · since 40m ago");
  assert.equal(failed.at, NOW - 40 * MINUTE);
  assert.equal(failed.href, "https://endpoints.huggingface.co/acme/endpoints/invoice-summariser");
  assert.deepEqual(failed.impact, { score: 300, reason: "Down 40m" });
  assert.deepEqual(stuck.impact, { score: 30, reason: "Initializing 22m" });

  assert.equal(metric(s, "endpoints").value, "1 failed");
  assert.equal(metric(s, "endpoints").tone, "bad");
  assert.match(metric(s, "endpoints").sub!, /2 starting/);
  assert.equal(metric(s, "spend").value, "$0.00/h", "nothing is serving");

  assert.deepEqual(reading(s, "huggingface:endpoint:invoice-summariser"), { type: "issue", lastSeen: NOW - 40 * MINUTE, resolved: false });
  assert.deepEqual(reading(s, "huggingface:endpoint:invoice-embeddings"), { type: "issue", lastSeen: NOW - 22 * MINUTE, resolved: false });
  assert.equal(reading(s, "huggingface:endpoint:receipt-layout"), undefined, "still starting: no verdict yet");
});

test("Hugging Face: a failed update with the old version serving is a warning; a high 5xx rate is its own item", async () => {
  const errors = (url: string) => {
    if (!url.includes("/invoice-embeddings/metrics/")) return undefined;
    const r = clone(huggingface.demo!.http(url, NOW)) as { series: { statusCode: string; data: { x: string; y: number }[] }[] };
    const fivexx = r.series.find((x) => x.statusCode === "5xx")!;
    // A third of the last hour's requests failed.
    fivexx.data = fivexx.data.map((d, i, all) => (i >= all.length - 2 ? { ...d, y: 400 } : d));
    return r;
  };
  const s = await runOk(huggingface, hfWith({ "invoice-summariser": { state: "updateFailed", errorMessage: "Image pull failed", readyReplica: 2, updatedAt: iso(NOW - 12 * MINUTE) } }, errors));
  assert.deepEqual(
    s.items.map((i) => [i.tone, i.kind, i.signal]),
    [
      ["warn", "huggingface.endpoint-failed", "huggingface:endpoint:invoice-summariser"],
      ["bad", "huggingface.error-rate", "huggingface:endpoint:invoice-embeddings:errors"],
    ],
  );
  assert.equal(s.items[0].title, "Update to endpoint invoice-summariser failed");
  assert.match(s.items[0].detail!, /the previous version is still serving on 2 replicas/);
  assert.match(s.items[1].title, /^\d+% of requests to invoice-embeddings are failing$/);
  assert.match(s.items[1].detail!, /^800 of [\d,]+ requests answered 5xx in the last hour/);
  assert.deepEqual(s.items[1].impact, { score: 400, reason: "800 failed requests in 1h" });
  assert.equal(metric(s, "endpoints").value, "2 running", "an update that failed but still serves counts as running");
  assert.equal(metric(s, "requests").tone, "warn");
  const r = reading(s, "huggingface:endpoint:invoice-embeddings:errors");
  assert.ok(r?.type === "issue" && r.resolved === false && r.lastSeen === Date.parse("2026-12-01T15:00:00Z"));
});

test("Hugging Face: the name filter is sent as search; metrics a token can't read don't fail the card", async () => {
  const forbidden = (url: string) => {
    if (url.includes("/metrics/")) throw new HttpError(403, "api.endpoints.huggingface.cloud rejected the token (403).");
    return undefined;
  };
  const s = await runOk(huggingface, hfWith({}, forbidden), { token: "t", namespace: "acme", filter: " invoice " });
  assert.equal(new URL(s.urls[0]).searchParams.get("search"), "invoice");
  assert.equal(metric(s, "endpoints").value, "2 running");
  assert.equal(metric(s, "endpoints").sub, "0 scaled to zero · 0 paused");
  assert.equal(metric(s, "requests").value, "Not available");
  assert.equal(metric(s, "requests").sub, "The token can't read endpoint metrics");
  assert.equal(reading(s, "huggingface:endpoint:invoice-summariser:errors"), undefined);
});

test("Hugging Face: a changed response shape is a drift error, in the list or in metrics", async () => {
  const list = await run(huggingface, async (url) => {
    const r = clone(huggingface.demo!.http(url, NOW)) as { items?: { status: Record<string, unknown> }[] };
    if (r.items) r.items[0].status = { ...r.items[0].status, state: undefined, phase: "running" };
    return r;
  });
  assert.equal(list.ok, false);
  assert.equal(list.errorKind, "drift");
  assert.match(list.error!, /Hugging Face's endpoints list has changed shape: items\[0\]\.status\.state/);

  const metrics = await run(huggingface, async (url) => (url.includes("/metrics/") ? { series: [{ status: "2xx", points: [] }] } : huggingface.demo!.http(url, NOW)));
  assert.equal(metrics.ok, false);
  assert.equal(metrics.errorKind, "drift", "a drifted metrics response isn't swallowed as 'not available'");
});

// ---------------------------------------------------------------- Baseten

type BtDeployment = Record<string, unknown> & { id: string };
/** The demo, with some deployments changed (or replaced, per model). */
function btWith(patch: Record<string, Record<string, unknown>>, extra?: (url: string) => unknown): Http {
  return async (url) => {
    const e = extra?.(url);
    if (e !== undefined) return e;
    const r = clone(baseten.demo!.http(url, NOW)) as { deployments?: BtDeployment[] };
    if (r.deployments) r.deployments = r.deployments.map((d) => (patch[d.id] ? { ...d, ...patch[d.id] } : d));
    return r;
  };
}

test("Baseten: the Acme demo has healthy production and one warning, a new deployment that failed to build", async () => {
  const s = await runOk(baseten);
  const paths = s.urls.map((u) => new URL(u).pathname);
  assert.deepEqual(paths, [
    "/v1/models",
    "/v1/instance_type_prices",
    "/v1/billing/usage_summary",
    "/v1/models/4q9mzl3/deployments",
    "/v1/models/7vr2kq1/deployments",
    "/v1/models/2mz8x6p/deployments",
    "/v1/models/4q9mzl3/deployments/w8k2p7d/metrics",
    "/v1/models/7vr2kq1/deployments/h6d9s3f/metrics",
    "/v1/models/2mz8x6p/deployments/k4b1y8q/metrics",
  ]);
  assert.equal(s.calls[0].headers.Authorization, "Bearer demo");
  assert.ok(s.calls.every((c) => c.method === "GET"));
  const usage = new URL(s.urls[2]).searchParams;
  assert.equal(usage.get("start_date"), "2026-12-01T00:00:00.000Z");
  assert.equal(usage.get("end_date"), "2026-12-02T00:00:00.000Z");
  const m = new URL(s.urls[6]).searchParams;
  assert.equal(m.get("mode"), "SERIES");
  assert.equal(m.get("metrics"), "baseten_inference_requests_total");
  assert.equal(Number(m.get("start_epoch_millis")), NOW - DAY);

  assert.equal(metric(s, "models").value, "All healthy");
  assert.equal(metric(s, "models").sub, "2 active · 1 scaled to zero");
  assert.equal(metric(s, "models").tone, "ok");
  assert.equal(metric(s, "replicas").value, "3");
  // Two L4 replicas at $0.01417/min and a T4 at $0.01052/min.
  assert.equal(metric(s, "replicas").sub, "≈$2.33/h at list price");
  const req = metric(s, "requests");
  assert.match(req.value, /^\d+(\.\d)?K$/);
  assert.match(req.sub!, /answered 5xx$/);
  assert.equal(req.tone, "ok");
  assert.equal(req.series?.length, 24);
  assert.equal(metric(s, "spend").value, "$34.98");
  assert.equal(metric(s, "spend").sub, "Dedicated serving · 2,718 minutes");

  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.title, "New deployment of invoice-summariser failed to build");
  assert.equal(i.tone, "warn");
  assert.equal(i.kind, "baseten.deployment-failed");
  assert.equal(i.signal, "baseten:model:4q9mzl3");
  assert.equal(i.at, NOW - 2 * HOUR - 10 * MINUTE);
  assert.equal(i.href, "https://app.baseten.co/models/4q9mzl3/logs/n3x5r1v");
  assert.equal(i.detail, "deployment deployment-8 · production (deployment-7) is still serving · 2h ago");
  assert.deepEqual(i.impact, { score: 25, reason: "Production unaffected" });
  assert.ok(!s.items.some((x) => x.tone === "bad"), "the demo doesn't compete with the broken checkout");
  assert.equal(s.href, "https://app.baseten.co/models");

  assert.deepEqual(reading(s, "baseten:model:4q9mzl3"), { type: "issue", lastSeen: i.at, resolved: false });
  assert.deepEqual(reading(s, "baseten:model:7vr2kq1"), { type: "issue", lastSeen: NOW - 33 * DAY, resolved: true });
  const errs = reading(s, "baseten:model:7vr2kq1:errors");
  assert.ok(errs?.type === "issue" && errs.resolved === true);
});

test("Baseten: unhealthy production is a bad item; a deployment building for over 30 minutes is stuck; a fresh one is neither", async () => {
  const extraDeps = (url: string) => {
    const p = new URL(url).pathname;
    if (p === "/v1/models/7vr2kq1/deployments" || p === "/v1/models/2mz8x6p/deployments") {
      const r = clone(baseten.demo!.http(url, NOW)) as { deployments: BtDeployment[] };
      const building = p.includes("7vr2kq1") ? NOW - 45 * MINUTE : NOW - 10 * MINUTE;
      r.deployments.unshift({ ...r.deployments[0], id: `new-${p.split("/")[3]}`, name: "deployment-9", is_production: false, is_development: true, status: "LOADING_MODEL", active_replica_count: 0, created_at: iso(building) });
      return r;
    }
    return undefined;
  };
  const s = await runOk(baseten, btWith({ w8k2p7d: { status: "UNHEALTHY", active_replica_count: 0 } }, extraDeps));
  assert.deepEqual(
    s.items.map((i) => [i.title, i.tone, i.kind, i.signal]),
    [
      ["invoice-summariser is unhealthy in production", "bad", "baseten.deployment-failed", "baseten:model:4q9mzl3"],
      ["New deployment of invoice-embeddings has been loading the model for 45m", "warn", "baseten.deployment-stuck", "baseten:model:7vr2kq1"],
    ],
    "one item per model: production down outranks the failed development build",
  );
  const [down, stuck] = s.items;
  assert.equal(down.at, NOW, "a current state, like a failing health check");
  assert.equal(down.href, "https://app.baseten.co/models/4q9mzl3/logs/w8k2p7d");
  assert.deepEqual(down.impact, { score: 300, reason: "Production" });
  assert.equal(stuck.href, "https://app.baseten.co/models/7vr2kq1/logs/new-7vr2kq1");
  assert.equal(metric(s, "models").value, "1 down");
  assert.equal(metric(s, "models").tone, "bad");

  // Keyed to the failing deployment's creation, so a new deployment that fails again reads as "still".
  assert.deepEqual(reading(s, "baseten:model:4q9mzl3"), { type: "issue", lastSeen: NOW - 6 * DAY, resolved: false });
  assert.deepEqual(reading(s, "baseten:model:7vr2kq1"), { type: "issue", lastSeen: NOW - 45 * MINUTE, resolved: false });
  assert.equal(reading(s, "baseten:model:2mz8x6p"), undefined, "a deployment 10 minutes in has no verdict yet");
});

test("Baseten: a high 5xx rate on production is an item; with nothing wrong there are none", async () => {
  const errors = (url: string) => {
    if (!url.includes("/deployments/h6d9s3f/metrics")) return undefined;
    const r = clone(baseten.demo!.http(url, NOW)) as { metric_values: { start_epoch_millis: number; values: number[][] }[] };
    for (const v of r.metric_values) if (v.start_epoch_millis >= NOW - HOUR) v.values[0][2] = 400;
    return r;
  };
  const s = await runOk(baseten, btWith({ n3x5r1v: { status: "ACTIVE", active_replica_count: 1 } }, errors));
  assert.deepEqual(
    s.items.map((i) => [i.tone, i.kind, i.signal]),
    [["bad", "baseten.error-rate", "baseten:model:7vr2kq1:errors"]],
  );
  assert.match(s.items[0].title, /^\d+% of requests to invoice-embeddings are failing$/);
  assert.match(s.items[0].detail!, /^1,600 of [\d,]+ requests answered 5xx in the last hour · deployment deployment-2$/);
  assert.equal(s.items[0].href, "https://app.baseten.co/models/7vr2kq1/logs/h6d9s3f");
  assert.deepEqual(s.items[0].impact, { score: 400, reason: "1,600 failed requests in 1h" });
  assert.equal(metric(s, "requests").tone, "warn");
  const r = reading(s, "baseten:model:7vr2kq1:errors");
  assert.ok(r?.type === "issue" && r.resolved === false && r.lastSeen === NOW - 15 * MINUTE);
  assert.equal(metric(s, "replicas").value, "4", "the development deployment's replica counts too");

  const calm = await runOk(baseten, btWith({ n3x5r1v: { status: "ACTIVE" } }));
  assert.deepEqual(calm.items, []);
  assert.deepEqual(reading(calm, "baseten:model:4q9mzl3"), { type: "issue", lastSeen: NOW - 2 * HOUR - 10 * MINUTE, resolved: true }, "the failed build is fixed");
});

test("Baseten: billing and prices a key can't read only blank their figures", async () => {
  const forbidden = (url: string) => {
    if (url.includes("/billing/") || url.includes("/instance_type_prices")) throw new HttpError(403, "api.baseten.co rejected the token (403).");
    return undefined;
  };
  const s = await runOk(baseten, btWith({}, forbidden));
  assert.equal(metric(s, "spend").value, "Not available");
  assert.equal(metric(s, "spend").sub, "The key can't read billing");
  assert.equal(metric(s, "replicas").sub, "L4:4x16, T4:4x16");
  assert.equal(s.items.length, 1);
});

test("Baseten: a changed response shape is a drift error, including from an optional call", async () => {
  const deps = await run(baseten, btWith({ w8k2p7d: { status: undefined, state: "ACTIVE" } }));
  assert.equal(deps.ok, false);
  assert.equal(deps.errorKind, "drift");
  assert.match(deps.error!, /Baseten's deployments list has changed shape: deployments\[0\]\.status/);

  const billing = await run(baseten, btWith({}, (url) => (url.includes("/billing/") ? { dedicated_usage: { total_usd: 1 } } : undefined)));
  assert.equal(billing.ok, false);
  assert.equal(billing.errorKind, "drift");
  assert.match(billing.error!, /billing usage summary/);
});

// ---------------------------------------------------------------- Both

test("GPU demos: same output for the same moment, and unknown URLs throw", async () => {
  for (const c of [huggingface, baseten]) {
    const a = await runOk(c);
    const b = await runOk(c);
    assert.deepEqual(a.metrics, b.metrics);
    assert.deepEqual(a.items, b.items);
    assert.ok(a.items.every((i) => i.tone !== "bad") && a.items.filter((i) => i.tone === "warn").length <= 1);
    assert.throws(() => c.demo!.http("https://example.com/nope", NOW));
  }
});

test("Fix verification reads these signals: failed until healthy again, and a new failure after the fix is 'still'", async () => {
  const { judge } = await import("../triage/verify");
  const since = NOW - 30 * MINUTE;
  const verdict = (s: { service: string; readings?: Record<string, Reading> }, signal: string) =>
    judge({ source: { signal } as never, since, readings: s.readings!, ok: new Set([s.service as never]), now: NOW });

  // Hugging Face: failed before the fix and not touched since, failed again after an update, then running.
  const before = await runOk(huggingface, hfWith({ "invoice-summariser": { state: "failed", readyReplica: 0, updatedAt: iso(NOW - 2 * HOUR), lastUsedAt: iso(NOW - 3 * HOUR) } }));
  assert.equal(verdict(before, "huggingface:endpoint:invoice-summariser")?.state, "watching");
  const again = await runOk(huggingface, hfWith({ "invoice-summariser": { state: "failed", readyReplica: 0, updatedAt: iso(NOW - 5 * MINUTE), lastUsedAt: iso(NOW - 3 * HOUR) } }));
  assert.equal(verdict(again, "huggingface:endpoint:invoice-summariser")?.state, "still");
  const fixed = await runOk(huggingface);
  assert.equal(verdict(fixed, "huggingface:endpoint:invoice-summariser")?.state, "fixed");

  // Baseten: the failed build, then a new deployment that works.
  const b = await runOk(baseten);
  assert.equal(verdict(b, "baseten:model:4q9mzl3")?.state, "watching");
  const redeployed = await runOk(baseten, btWith({ n3x5r1v: { status: "ACTIVE", created_at: iso(NOW - 5 * MINUTE) } }));
  assert.equal(verdict(redeployed, "baseten:model:4q9mzl3")?.state, "fixed");
  const failedAgain = await runOk(baseten, btWith({ n3x5r1v: { created_at: iso(NOW - 5 * MINUTE) } }));
  assert.equal(verdict(failedAgain, "baseten:model:4q9mzl3")?.state, "still");
});
