import assert from "node:assert/strict";
import { test } from "node:test";
import { replicate, windowRuns } from "./connectors/replicate";
import { runpod } from "./connectors/runpod";
import { runConnector } from "./service";
import type { Connector, Http, Metric, Reading } from "./types";
import { DAY, HOUR, HttpError } from "./util";

const NOW = Date.parse("2026-12-01T15:00:00Z");

/** Runs a connector against its own demo data, recording every URL it asks for. */
async function run(c: Connector, http?: Http, cfg = c.demo!.config) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const s = await runConnector(
    c,
    cfg,
    async (url, init) => {
      urls.push(url);
      headers.push(init?.headers ?? {});
      return http ? http(url, init) : c.demo!.http(url, NOW);
    },
    NOW,
  );
  assert.equal(s.ok, true, s.error);
  return { ...s, urls, headers };
}
const metric = (s: { metrics: Metric[] }, id: string) => s.metrics.find((m) => m.id === id)!;
const reading = (s: { readings?: Record<string, Reading> }, signal: string) => s.readings?.[signal];
const judgeOf = async (s: { service: never; readings?: Record<string, Reading> }, signal: string, since: number) => {
  const { judge } = await import("../triage/verify");
  return judge({ source: { signal } as never, since, readings: s.readings!, ok: new Set([s.service]), now: NOW });
};

// ---------------------------------------------------------------- Replicate

type Pred = { status: string; error: unknown; created_at: string; deployment?: string; model?: string };
/** The demo's predictions, changed one by one. */
const editPredictions =
  (f: (p: Pred) => Pred): Http =>
  async (url) => {
    const r = replicate.demo!.http(url, NOW) as { results?: Pred[] };
    return new URL(url).pathname === "/v1/predictions" ? { ...r, results: r.results!.map(f) } : r;
  };
const SUMMARISER = "replicate:deployment:acme/invoice-summariser";
const recent = (p: Pred) => NOW - Date.parse(p.created_at) < DAY;

test("Replicate: the summariser deployment's failure rate is slightly up, one warn item with its most common error", async () => {
  const s = await run(replicate);
  const paths = s.urls.map((u) => new URL(u).pathname);
  assert.deepEqual(paths, ["/v1/deployments", ...new Array(8).fill("/v1/predictions")], "follows the cursor through every page of the week");
  assert.equal(new URL(s.urls[1]).searchParams.get("created_after"), "2026-11-24T15:00:00.000Z");
  assert.equal(new URL(s.urls[2]).searchParams.get("cursor"), "100");
  assert.equal(s.headers[0].Authorization, "Bearer demo");
  assert.ok(s.urls.every((u) => !u.includes("demo")), "the token stays out of URLs");

  assert.equal(metric(s, "predictions").value, "110");
  assert.equal(metric(s, "predictions").sub, "3 models · 1 running now");
  assert.equal(metric(s, "predictions").series!.length, 24);
  assert.equal(metric(s, "failure-rate").value, "6.5%");
  assert.equal(metric(s, "failure-rate").sub, "7 failed · usually 1.2%");
  assert.equal(metric(s, "failure-rate").tone, "warn");
  assert.equal(metric(s, "failure-rate").series!.length, 7);
  assert.match(metric(s, "predict-time").value, /^\d\.\ds p50$/);
  assert.match(metric(s, "predict-time").sub!, /p95 · 101 predictions$/);
  assert.equal(metric(s, "deployments").value, "1");
  assert.equal(metric(s, "deployments").sub, "1 min · 4 max instances");
  assert.equal(s.href, "https://replicate.com/deployments");

  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.title, "acme/invoice-summariser: 9.4% of predictions failing");
  assert.equal(i.tone, "warn");
  assert.equal(i.kind, "replicate.failures");
  assert.equal(i.signal, SUMMARISER);
  assert.equal(i.href, "https://replicate.com/deployments/acme/invoice-summariser");
  assert.match(i.detail!, /^6 of 64 failed in 24h · usually 1\.5% · most common: ValueError: Input too long: \d+ tokens exceeds the model's context window of 8192 tokens \(5×\)$/);
  assert.deepEqual(i.impact, { score: 12, reason: "6 failed predictions" });
  assert.ok(NOW - i.at < DAY);
});

test("Replicate: readings are windows of predictions per deployment or model, and verification follows them", async () => {
  const s = await run(replicate);
  const r = reading(s, SUMMARISER);
  assert.ok(r?.type === "runs");
  assert.equal(r.label, "30 predictions on acme/invoice-summariser");
  assert.equal(r.runs[r.runs.length - 1].ok, false, "the latest window is still at spike rate");
  assert.ok(r.runs.every((x) => x.at % HOUR === 0 && x.at <= NOW));
  const ocr = reading(s, "replicate:model:acme/receipt-ocr");
  assert.ok(ocr?.type === "runs" && ocr.runs.every((x) => x.ok));
  assert.deepEqual(reading(s, "replicate:model:meta/meta-llama-3-8b-instruct"), {
    type: "runs",
    runs: [],
    label: "30 predictions on meta/meta-llama-3-8b-instruct",
  }, "too quiet for a full window");

  const since = NOW - 20 * HOUR;
  assert.deepEqual(await judgeOf(s as never, SUMMARISER, since), { state: "still", reason: "The latest 30 predictions on acme/invoice-summariser failed again." });

  const fixed = await run(replicate, editPredictions((p) => (p.status === "failed" ? { ...p, status: "succeeded", error: null } : p)));
  assert.deepEqual(await judgeOf(fixed as never, SUMMARISER, since), { state: "fixed", reason: "The latest 30 predictions on acme/invoice-summariser passed." });

  // Windows join quiet hours until they hold 30 finished predictions; a leftover partial window isn't a run.
  const hours = [10, 25, 3, 40, 2].map((n, i) => ({ end: (i + 1) * HOUR, n, failed: i === 3 ? 4 : 0 }));
  assert.deepEqual(windowRuns(hours, 0.01), [
    { ok: true, at: 2 * HOUR },
    { ok: false, at: 4 * HOUR },
  ]);
});

test("Replicate: most predictions failing is a bad item; a healthy day has no items", async () => {
  const spike = await run(
    replicate,
    editPredictions((p) =>
      p.deployment && recent(p) && p.status === "succeeded" && Date.parse(p.created_at) % 3 !== 0 ? { ...p, status: "failed", error: "RuntimeError: CUDA error: an illegal memory access was encountered" } : p,
    ),
  );
  assert.equal(spike.items.length, 1);
  assert.equal(spike.items[0].tone, "bad");
  assert.equal(spike.items[0].kind, "replicate.failures");
  assert.match(spike.items[0].title, /^acme\/invoice-summariser: \d+% of predictions failing$/);
  assert.match(spike.items[0].detail!, /most common: RuntimeError: CUDA error/);
  assert.equal(metric(spike, "failure-rate").tone, "bad");

  const calm = await run(replicate, editPredictions((p) => (p.deployment && recent(p) && p.status === "failed" ? { ...p, status: "succeeded", error: null } : p)));
  assert.equal(calm.items.length, 0);
  assert.equal(metric(calm, "failure-rate").tone, "ok");
  assert.equal(metric(calm, "failure-rate").value, "0.9%");
});

test("Replicate: a model with no history needs a 20% failure rate; a deployment filter fetches just that deployment", async () => {
  // Only today's predictions: no baseline, so 9% failing isn't a spike.
  const today = await run(replicate, async (url) => {
    const r = replicate.demo!.http(url, NOW) as { results?: Pred[]; next?: string | null };
    return new URL(url).pathname === "/v1/predictions" ? { ...r, results: r.results!.filter(recent), next: null } : r;
  });
  assert.equal(today.items.length, 0);
  assert.equal(metric(today, "failure-rate").sub, "7 failed · no earlier data");

  // Filtered by deployment, and matched by model when predictions don't say which deployment ran them.
  const filtered = await run(
    replicate,
    editPredictions(({ deployment: _d, ...p }) => p), // eslint-disable-line @typescript-eslint/no-unused-vars
    { token: "t", deployments: "acme/invoice-summariser" },
  );
  assert.equal(new URL(filtered.urls[0]).pathname, "/v1/deployments/acme/invoice-summariser");
  assert.equal(metric(filtered, "predictions").sub, "1 deployment · 1 running now");
  assert.deepEqual(filtered.items.map((i) => i.signal), [SUMMARISER]);
  assert.deepEqual(Object.keys(filtered.readings!), [SUMMARISER]);
});

test("Replicate: a next link to another host isn't followed, so the token can't leave api.replicate.com", async () => {
  const s = await run(replicate, async (url) => {
    const r = replicate.demo!.http(url, NOW) as { next?: string | null };
    return new URL(url).pathname === "/v1/predictions" ? { ...r, next: "https://evil.example.com/v1/predictions?cursor=100" } : r;
  });
  assert.equal(s.urls.length, 2);
  assert.equal(metric(s, "predictions").value, "100");
});

test("Replicate: a changed response shape is a drift error", async () => {
  const renamed = await runConnector(
    replicate,
    replicate.demo!.config,
    async (url) => {
      const r = replicate.demo!.http(url, NOW) as { results?: Record<string, unknown>[] };
      if (new URL(url).pathname !== "/v1/predictions") return r;
      return { ...r, results: r.results!.map(({ status, ...p }) => ({ ...p, state: status })) };
    },
    NOW,
  );
  assert.equal(renamed.ok, false);
  assert.equal(renamed.errorKind, "drift");
  assert.match(renamed.error!, /Replicate's predictions list has changed shape: results\[0\]\.status should be text but is nothing/);

  const deployments = await runConnector(replicate, replicate.demo!.config, async (url) => (new URL(url).pathname === "/v1/deployments" ? { deployments: [] } : replicate.demo!.http(url, NOW)), NOW);
  assert.equal(deployments.errorKind, "drift");
  assert.match(deployments.error!, /deployments list/);
});

// ---------------------------------------------------------------- RunPod

const SUMMARISER_EP = "k3v9q2xw7mzr4a";
type Summary = { running: number; idle: number; initializing: number; throttled: number; unhealthy: number; total: number };
/** The demo, with one endpoint's queue, workers or request metrics changed. */
function editRunpod(
  edit: {
    jobs?: (j: { inQueue: number; inProgress: number }) => object;
    workers?: (w: Summary) => Summary;
    failed?: (r: { time: string; requests: number; failed: number }) => number;
    balance?: unknown;
    limits?: unknown;
  },
  id = SUMMARISER_EP,
): Http {
  return async (url) => {
    const u = new URL(url);
    const r = runpod.demo!.http(url, NOW) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (u.pathname === `/v2/${id}/health` && edit.jobs) return { ...r, jobs: { ...r.jobs, ...edit.jobs(r.jobs) } };
    if (u.pathname === `/v2/serverless/${id}/workers` && edit.workers) return { ...r, summary: edit.workers(r.summary) };
    if (u.pathname === `/v2/serverless/${id}/metrics/requests` && edit.failed) {
      return { ...r, records: r.records.map((x: { time: string; requests: number; failed: number }) => ({ ...x, failed: edit.failed!(x) })) };
    }
    if (u.pathname === "/v2/billing/balance" && "balance" in edit) {
      if (edit.balance instanceof Error) throw edit.balance;
      return edit.balance;
    }
    if (u.pathname === "/v2/account/limits" && "limits" in edit) {
      if (edit.limits instanceof Error) throw edit.limits;
      return edit.limits;
    }
    return r;
  };
}
const caughtUp = { jobs: () => ({ inQueue: 0, inProgress: 2 }) };

test("RunPod: the summariser endpoint has a small queue at its worker limit, one warn item; spend is comfortable", async () => {
  const s = await run(runpod);
  assert.equal(s.urls.length, 3 + 3 * 3);
  assert.deepEqual(s.urls.slice(0, 3), ["https://api.runpod.io/v2/serverless?limit=100", "https://api.runpod.io/v2/billing/balance", "https://api.runpod.io/v2/account/limits"]);
  assert.equal(s.urls[3], `https://api.runpod.ai/v2/${SUMMARISER_EP}/health`);
  assert.equal(s.urls[4], `https://api.runpod.io/v2/serverless/${SUMMARISER_EP}/workers`);
  const m = new URL(s.urls[5]);
  assert.equal(m.pathname, `/v2/serverless/${SUMMARISER_EP}/metrics/requests`);
  assert.equal(m.searchParams.get("startTime"), "2026-11-24T15:00:00.000Z");
  assert.equal(m.searchParams.get("interval"), "1h");
  assert.ok(s.headers.every((h) => h.Authorization === "Bearer demo"));

  assert.equal(metric(s, "queue").value, "9");
  assert.equal(metric(s, "queue").sub, "4 in progress · 3 endpoints");
  assert.equal(metric(s, "queue").tone, "warn");
  assert.equal(metric(s, "failed").value, "9");
  assert.equal(metric(s, "failed").sub, "0.3% of 3,024 · usually 0.5%");
  assert.equal(metric(s, "failed").tone, "ok");
  assert.equal(metric(s, "failed").series!.length, 24);
  assert.equal(metric(s, "workers").value, "4 running");
  assert.equal(metric(s, "workers").sub, "2 idle · 0 unhealthy · 0 throttled");
  assert.equal(metric(s, "workers").tone, "ok");
  assert.equal(metric(s, "spend").value, "$1.84/hr");
  assert.equal(metric(s, "spend").sub, "$413 balance · 9 days left");
  assert.equal(metric(s, "spend").tone, "ok");
  assert.equal(s.href, "https://console.runpod.io/serverless");

  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.title, "invoice-summariser-vllm: 9 jobs queued");
  assert.equal(i.tone, "warn");
  assert.equal(i.kind, "runpod.backlog");
  assert.equal(i.signal, `runpod:backlog:${SUMMARISER_EP}`);
  assert.equal(i.detail, "all 3 workers busy · 3 in progress · p95 wait 41s");
  assert.equal(i.href, `https://console.runpod.io/serverless/user/endpoint/${SUMMARISER_EP}`);
  assert.deepEqual(i.impact, { score: 9, reason: "9 waiting" });
});

test("RunPod: readings per endpoint, and verification of a backlog", async () => {
  const s = await run(runpod);
  assert.deepEqual(reading(s, `runpod:backlog:${SUMMARISER_EP}`), { type: "issue", lastSeen: NOW, resolved: false });
  assert.deepEqual(reading(s, `runpod:unhealthy:${SUMMARISER_EP}`), { type: "issue", lastSeen: NOW, resolved: true });
  assert.deepEqual(reading(s, "runpod:balance"), { type: "issue", lastSeen: NOW, resolved: true });
  const f = reading(s, `runpod:failures:${SUMMARISER_EP}`);
  assert.ok(f?.type === "runs");
  assert.equal(f.label, `30 jobs on invoice-summariser-vllm`);
  assert.ok(f.runs.length > 20 && f.runs.every((x) => x.ok && x.at <= NOW && NOW - x.at <= 2 * DAY + HOUR));

  const since = NOW - 30 * 60_000;
  assert.deepEqual(await judgeOf(s as never, `runpod:backlog:${SUMMARISER_EP}`, since), { state: "still", reason: "It fired again after the fix." });
  const drained = await run(runpod, editRunpod(caughtUp));
  assert.deepEqual(await judgeOf(drained as never, `runpod:backlog:${SUMMARISER_EP}`, since), { state: "fixed", reason: "It's resolved." });
});

test("RunPod: a healthy account has no items", async () => {
  const s = await run(runpod, editRunpod(caughtUp));
  assert.equal(s.items.length, 0);
  assert.equal(metric(s, "queue").value, "0");
  assert.equal(metric(s, "queue").tone, "ok");
  assert.ok(Object.values(s.readings!).every((r) => r.type === "runs" || (r.type === "issue" && r.resolved === true)));
});

test("RunPod: jobs queued with no workers is a bad backlog; throttled workers are named", async () => {
  const s = await run(
    runpod,
    editRunpod({
      jobs: () => ({ inQueue: 37, inProgress: 0 }),
      workers: (w) => ({ ...w, running: 0, idle: 0, throttled: 2, total: 2 }),
    }),
  );
  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.kind, "runpod.backlog");
  assert.equal(i.tone, "bad");
  assert.equal(i.title, "invoice-summariser-vllm: 37 jobs queued");
  assert.match(i.detail!, /^2 workers throttled waiting for GPUs · 0 in progress/);
  assert.deepEqual(i.impact, { score: 300, reason: "Jobs aren't running" });
  assert.equal(metric(s, "queue").tone, "bad");
  assert.equal(metric(s, "workers").tone, "warn");

  // Scaling up from zero isn't a backlog yet.
  const cold = await run(runpod, editRunpod({ jobs: () => ({ inQueue: 3, inProgress: 0 }), workers: (w) => ({ ...w, running: 0, idle: 0, initializing: 1, total: 1 }) }));
  assert.equal(cold.items.length, 0);
});

test("RunPod: unhealthy workers outrank a backlog on the same endpoint: one item per endpoint", async () => {
  const s = await run(runpod, editRunpod({ workers: (w) => ({ ...w, running: 0, idle: 0, unhealthy: 3, total: 3 }), jobs: () => ({ inQueue: 12, inProgress: 0 }) }));
  assert.deepEqual(
    s.items.map((i) => [i.kind, i.tone, i.signal]),
    [["runpod.unhealthy", "bad", `runpod:unhealthy:${SUMMARISER_EP}`]],
  );
  assert.equal(s.items[0].title, "invoice-summariser-vllm: 3 unhealthy workers");
  assert.equal(s.items[0].detail, "No healthy workers · 12 jobs queued · check the worker logs");
  assert.deepEqual(reading(s, `runpod:unhealthy:${SUMMARISER_EP}`), { type: "issue", lastSeen: NOW, resolved: false });
  assert.deepEqual(reading(s, `runpod:backlog:${SUMMARISER_EP}`), { type: "issue", lastSeen: NOW, resolved: false }, "both problems keep their readings");

  const some = await run(runpod, editRunpod({ ...caughtUp, workers: (w) => ({ ...w, unhealthy: 1, total: w.total + 1 }) }));
  assert.equal(some.items[0].tone, "warn");
  assert.deepEqual(some.items[0].impact, { score: 30, reason: "1 of 4 workers" });
});

test("RunPod: a failure spike in the last day is a runpod.failures item", async () => {
  const s = await run(runpod, editRunpod({ ...caughtUp, failed: (r) => (NOW - Date.parse(r.time) < 6 * HOUR ? Math.round(r.requests * 0.3) : r.failed) }));
  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.kind, "runpod.failures");
  assert.equal(i.signal, `runpod:failures:${SUMMARISER_EP}`);
  assert.match(i.title, /^invoice-summariser-vllm: \d+(\.\d)?% of jobs failing$/);
  assert.match(i.detail!, /failed in 24h · usually 0\.\d%$/);
  assert.equal(metric(s, "failed").tone, i.tone);
  const r = reading(s, `runpod:failures:${SUMMARISER_EP}`);
  assert.ok(r?.type === "runs" && !r.runs[r.runs.length - 1].ok);
});

test("RunPod: under three days of credit is a bad low-balance item; billing the key can't read is skipped", async () => {
  const low = await run(runpod, editRunpod({ ...caughtUp, balance: { balanceAmount: 30, billingMode: "PREPAID" } }));
  assert.equal(low.items.length, 1);
  const i = low.items[0];
  assert.equal(i.kind, "runpod.low-balance");
  assert.equal(i.tone, "bad");
  assert.equal(i.title, "RunPod credit runs out in 16 hours");
  assert.equal(i.detail, "$30.00 left · spending $1.84/hr · Pods and workers stop when it reaches zero");
  assert.equal(i.href, "https://console.runpod.io/user/billing");
  assert.equal(i.signal, "runpod:balance");
  assert.deepEqual(reading(low, "runpod:balance"), { type: "issue", lastSeen: NOW, resolved: false });
  assert.equal(metric(low, "spend").tone, "bad");

  const week = await run(runpod, editRunpod({ ...caughtUp, balance: { balanceAmount: 200, billingMode: "PREPAID" } }));
  assert.equal(week.items.length, 0);
  assert.equal(metric(week, "spend").sub, "$200 balance · 4 days left");
  assert.equal(metric(week, "spend").tone, "warn");

  const postpaid = await run(runpod, editRunpod({ ...caughtUp, balance: { balanceAmount: 0, billingMode: "POSTPAID" } }));
  assert.equal(postpaid.items.length, 0);
  assert.equal(metric(postpaid, "spend").sub, "Postpaid, invoiced monthly");

  const forbidden = new HttpError(403, "api.runpod.io rejected the token (403).");
  const noBilling = await run(runpod, editRunpod({ ...caughtUp, balance: forbidden, limits: forbidden }));
  assert.equal(noBilling.items.length, 0);
  assert.equal(metric(noBilling, "spend").value, "—");
  assert.equal(metric(noBilling, "spend").sub, "Balance not readable with this key");
  assert.equal(reading(noBilling, "runpod:balance"), undefined);
});

test("RunPod: endpoint IDs limit which endpoints are checked", async () => {
  const s = await run(runpod, undefined, { apiKey: "k", endpoints: ` ${SUMMARISER_EP} ` });
  assert.equal(s.urls.length, 3 + 3);
  assert.ok(s.urls.slice(3).every((u) => u.includes(SUMMARISER_EP)));
  assert.equal(metric(s, "queue").sub, "3 in progress · 1 endpoint");

  // A key restricted to some endpoints may not be allowed to list them.
  const restricted = await run(
    runpod,
    async (url) => {
      if (new URL(url).pathname === "/v2/serverless") throw new HttpError(403, "forbidden");
      return runpod.demo!.http(url, NOW);
    },
    { apiKey: "k", endpoints: SUMMARISER_EP },
  );
  assert.equal(metric(restricted, "queue").value, "9", "still checked by ID when the list isn't readable");
  assert.equal(restricted.items.length, 0, "without the list, the worker limit is unknown, so a small queue isn't flagged");
});

test("RunPod: a changed response shape is a drift error", async () => {
  const health = await runConnector(
    runpod,
    runpod.demo!.config,
    async (url) => {
      const r = runpod.demo!.http(url, NOW) as Record<string, unknown>;
      return new URL(url).host === "api.runpod.ai" ? { ...r, jobs: { queued: 3, running: 1 } } : r;
    },
    NOW,
  );
  assert.equal(health.ok, false);
  assert.equal(health.errorKind, "drift");
  assert.match(health.error!, /RunPod's endpoint health has changed shape: jobs\.inQueue should be a number but is nothing/);

  const balance = await runConnector(runpod, runpod.demo!.config, editRunpod({ balance: { balance: "412.60" } }), NOW);
  assert.equal(balance.errorKind, "drift", "a readable but changed balance isn't silently skipped");
});

test("GPU demos: same output for the same moment, and unknown URLs throw", async () => {
  for (const c of [replicate, runpod]) {
    const a = await run(c);
    const b = await run(c);
    assert.deepEqual(a.metrics, b.metrics);
    assert.deepEqual(a.items, b.items);
    assert.ok(a.items.every((i) => i.tone !== "bad"), "demo items never outrank the board's main incident");
    assert.ok(a.items.length <= 1);
    assert.throws(() => c.demo!.http("https://example.com/nope", NOW));
  }
});
