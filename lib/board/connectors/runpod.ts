/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import { arr, expectShape, obj, opt } from "../shape";
import type { Connector, FetchResult, Impact, InboxItem, ItemKind, Reading, Tone } from "../types";
import { DAY, HOUR, HttpError, fmtInt, plural, seg } from "../util";
import { RUN_SIZE, failureImpact, failureTone, isFailureSpike, pct, secs, windowRuns } from "./replicate";

/** Management API (v2): endpoints, workers, metrics, billing. */
const API = "https://api.runpod.io/v2";
/** Serverless job API: each endpoint's queue. */
const JOBS = "https://api.runpod.ai/v2";
const CONSOLE = "https://console.runpod.io";
/** Each endpoint costs three requests, so only this many are looked at. */
const MAX_ENDPOINTS = 6;
/** A prepaid balance that runs out sooner than this stops every Pod and worker. */
export const LOW_RUNWAY_DAYS = 3;
/** Queued jobs that count as a backlog when the endpoint is already at its worker limit. */
const CAPPED_QUEUE = 5;
/** Queued jobs that count as a backlog regardless, when they're also several per running worker. */
const DEEP_QUEUE = 20;
/** Below this many earlier jobs, an endpoint has no usable baseline failure rate. */
const MIN_BASELINE = 20;

const ENDPOINTS = obj({
  endpoints: arr(obj({ id: "string", name: "string", type: opt("string"), workers: opt(obj({ min: opt("number"), max: opt("number") })) })),
});
/** The health example only documents `workers.idle` and `running`; worker states come from /workers instead. */
const HEALTH = obj({
  jobs: obj({ inQueue: "number", inProgress: "number", completed: opt("number"), failed: opt("number"), retried: opt("number") }),
  workers: opt(obj({ idle: opt("number"), running: opt("number") })),
});
const WORKERS = obj({
  summary: obj({ running: "number", idle: "number", initializing: "number", throttled: "number", unhealthy: "number" }),
});
const REQUESTS = obj({
  records: arr(
    obj({
      time: "date",
      requests: opt("number"),
      completed: opt("number"),
      failed: opt("number"),
      delayTimeMs: opt(obj({ p95: opt("number") })),
    }),
  ),
});
const RANK: Record<Tone, number> = { bad: 0, warn: 1, info: 2, ok: 3, neutral: 4 };

const BALANCE = obj({ balanceAmount: "number", billingMode: opt("string") });
const LIMITS = obj({ spendRate: obj({ current: "number", limit: opt("number") }) });

/** "$1.84", "$412", "$12,480". */
const usd = (n: number, cents = n < 100) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents ? 2 : 0, minimumFractionDigits: cents ? 2 : 0 }).format(n);
/** "9 days", "1 day", "14 hours". */
function runwayText(days: number) {
  if (days < 1) return plural(Math.max(1, Math.floor(days * 24)), "hour");
  return plural(Math.floor(days), "day");
}

/** A request that's allowed to fail: billing and limits need scopes a key may not have, and organizations can't read limits. */
async function optional<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof HttpError && [401, 403, 404].includes(e.status)) return undefined;
    throw e;
  }
}

export const runpod: Connector = {
  id: "runpod",
  label: "RunPod",
  setup:
    "Create an API key under Settings → API Keys with the Read Only permission. It needs read access to Serverless (serverless:read); Billing (billing:read) and Account (account:read) add balance and spend, and are skipped if the key can't read them.",
  docsUrl: "https://docs.runpod.io/get-started/api-keys",
  fields: [
    { key: "apiKey", label: "API key", secret: true, placeholder: "rpa_…" },
    {
      key: "endpoints",
      label: "Endpoint IDs",
      optional: true,
      placeholder: "isapbl1e254mbj, 4m7x2k9q",
      help: `Only watch these Serverless endpoints, comma-separated. Leave empty for the first ${MAX_ENDPOINTS}.`,
    },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.apiKey}` };
    const only = (cfg.endpoints ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // A key restricted to some endpoints may not be able to list them all, so with IDs given the list is optional.
    const list = http(`${API}/serverless?limit=100`, { headers }).then((r: unknown) => expectShape<any>("RunPod", "endpoints list", r, ENDPOINTS).endpoints);
    const [listed, balance, limits] = await Promise.all([
      only.length ? optional<any[]>(list) : (list as Promise<any[]>),
      optional(http(`${API}/billing/balance`, { headers }).then((r: unknown) => expectShape<any>("RunPod", "account balance", r, BALANCE))),
      optional(http(`${API}/account/limits`, { headers }).then((r: unknown) => expectShape<any>("RunPod", "account limits", r, LIMITS))),
    ]);
    const all: any[] = only.length ? only.map((id) => (listed ?? []).find((e) => e.id === id) ?? { id, name: id }) : (listed ?? []);
    const endpoints = all.slice(0, MAX_ENDPOINTS);

    // Hourly request metrics for a week, aligned to the hour so buckets match RunPod's.
    const hourStart = Math.floor(now / HOUR) * HOUR;
    const from = new Date(hourStart - 7 * DAY).toISOString();
    const stats = await Promise.all(
      endpoints.map(async (e) => {
        const id = seg(e.id);
        const queue = e.type === undefined || e.type === "QUEUE";
        const [health, workers, requests] = await Promise.all([
          queue ? http(`${JOBS}/${id}/health`, { headers }).then((r: unknown) => expectShape<any>("RunPod", "endpoint health", r, HEALTH)) : undefined,
          http(`${API}/serverless/${id}/workers`, { headers }).then((r: unknown) => expectShape<any>("RunPod", "endpoint workers", r, WORKERS)),
          http(`${API}/serverless/${id}/metrics/requests?${new URLSearchParams({ startTime: from, interval: "1h" })}`, { headers }).then((r: unknown) =>
            expectShape<any>("RunPod", "request metrics", r, REQUESTS),
          ),
        ]);
        return { e, health, w: workers.summary, records: requests.records as any[] };
      }),
    );

    const items: FetchResult["items"] = [];
    const readings: Record<string, Reading> = {};
    const hourly = new Array(24).fill(0);
    let failed24 = 0;
    let done24 = 0;
    let failedBefore = 0;
    let doneBefore = 0;

    for (const { e, health, w, records } of stats) {
      const name: string = e.name ?? e.id;
      const href = `${CONSOLE}/serverless/user/endpoint/${seg(e.id)}`;
      const candidates: (Omit<InboxItem, "service"> & { rank: number })[] = [];

      // Failures in the last 24 hours against the six days before.
      let f = 0;
      let n = 0;
      let fPrev = 0;
      let nPrev = 0;
      let lastFailAt = 0;
      for (const r of records) {
        const t = Date.parse(r.time);
        const total = r.requests ?? (r.completed ?? 0) + (r.failed ?? 0);
        const bad = r.failed ?? 0;
        if (hourStart - t < DAY) {
          f += bad;
          n += total;
          const i = 23 - Math.round((hourStart - t) / HOUR);
          if (i >= 0 && i < 24) hourly[i] += bad;
        } else {
          fPrev += bad;
          nPrev += total;
        }
        if (bad) lastFailAt = Math.max(lastFailAt, Math.min(now, t + HOUR));
      }
      failed24 += f;
      done24 += n;
      failedBefore += fPrev;
      doneBefore += nPrev;
      const usual = nPrev >= MIN_BASELINE ? fPrev / nPrev : null;

      // Fix verification for failures: complete hours of the last two days, joined into windows of RUN_SIZE jobs.
      readings[`runpod:failures:${e.id}`] = {
        type: "runs",
        label: `${RUN_SIZE} jobs on ${name}`,
        runs: windowRuns(
          records
            .map((r) => ({ t: Date.parse(r.time), n: r.requests ?? (r.completed ?? 0) + (r.failed ?? 0), failed: r.failed ?? 0 }))
            .filter((r) => r.t + HOUR <= now && now - r.t <= 2 * DAY)
            .map((r) => ({ end: r.t + HOUR, n: r.n, failed: r.failed })),
          usual,
        ),
      };
      if (isFailureSpike(f, n, usual)) {
        const rate = f / n;
        candidates.push({
          rank: 2,
          id: `rp-failures-${e.id}`,
          tone: failureTone(rate),
          title: `${name}: ${pct(rate)} of jobs failing`,
          detail: `${fmtInt(f)} of ${fmtInt(n)} failed in 24h · ${usual === null ? "no earlier baseline" : `usually ${pct(usual)}`}`,
          at: lastFailAt || now,
          href,
          kind: "runpod.failures",
          signal: `runpod:failures:${e.id}`,
          impact: failureImpact(f, "failed job"),
        });
      }

      // Unhealthy workers: crashing on start or failing health checks. With no healthy worker left it's an outage.
      const healthy = w.running + w.idle;
      readings[`runpod:unhealthy:${e.id}`] = { type: "issue", lastSeen: now, resolved: w.unhealthy === 0 };
      if (w.unhealthy > 0) {
        const down = healthy === 0;
        candidates.push({
          rank: 0,
          id: `rp-unhealthy-${e.id}`,
          tone: down ? "bad" : "warn",
          title: `${name}: ${plural(w.unhealthy, "unhealthy worker")}`,
          detail: [down ? "No healthy workers" : `${fmtInt(healthy)} healthy`, health?.jobs.inQueue ? `${fmtInt(health.jobs.inQueue)} jobs queued` : "", "check the worker logs"]
            .filter(Boolean)
            .join(" · "),
          at: now,
          href,
          kind: "runpod.unhealthy",
          signal: `runpod:unhealthy:${e.id}`,
          impact: down ? { score: WEIGHT.backendDown, reason: "No healthy workers" } : { score: 30, reason: `${w.unhealthy} of ${w.unhealthy + healthy} workers` },
        });
      }

      // Backlog: jobs waiting with nothing to run them, or more than the endpoint's workers can take.
      if (health) {
        const q = health.jobs.inQueue;
        const max: number | undefined = e.workers?.max;
        const stalled = q > 0 && healthy === 0 && w.initializing === 0;
        const capped = q >= CAPPED_QUEUE && max !== undefined && max > 0 && w.running >= max;
        const deep = q >= DEEP_QUEUE && q >= 5 * Math.max(1, w.running);
        readings[`runpod:backlog:${e.id}`] = { type: "issue", lastSeen: now, resolved: !(stalled || capped || deep) };
        if (stalled || capped || deep) {
          const wait = [...records].reverse().find((r) => r.delayTimeMs?.p95 !== undefined && r.delayTimeMs?.p95 !== null)?.delayTimeMs?.p95;
          const why = stalled
            ? w.throttled
              ? `${plural(w.throttled, "worker")} throttled waiting for GPUs`
              : max === 0
                ? "max workers is 0"
                : "no workers running"
            : capped
              ? `all ${fmtInt(max!)} workers busy`
              : `${fmtInt(w.running)} running`;
          candidates.push({
            rank: 1,
            id: `rp-backlog-${e.id}`,
            tone: stalled ? "bad" : "warn",
            title: `${name}: ${plural(q, "job")} queued`,
            detail: [why, `${fmtInt(health.jobs.inProgress)} in progress`, wait !== undefined && `p95 wait ${secs(wait / 1000)}`].filter(Boolean).join(" · "),
            at: now,
            href,
            kind: "runpod.backlog",
            signal: `runpod:backlog:${e.id}`,
            impact: stalled ? { score: WEIGHT.backendDown, reason: "Jobs aren't running" } : { score: Math.min(q, 100), reason: `${fmtInt(q)} waiting` },
          });
        }
      }

      // One item per endpoint: the worst problem, unhealthy before backlog before failures at the same tone.
      const pick = candidates.sort((a, b) => RANK[a.tone] - RANK[b.tone] || a.rank - b.rank)[0];
      if (pick) {
        const { rank: _rank, ...item } = pick; // eslint-disable-line @typescript-eslint/no-unused-vars
        items.push(item);
      }
    }

    // Spend and runway. A prepaid account stops every Pod and worker when its balance runs out.
    const spend: number | undefined = limits?.spendRate.current;
    const prepaid = balance && balance.billingMode !== "POSTPAID";
    const runway = prepaid && spend && spend > 0 ? balance.balanceAmount / (spend * 24) : undefined;
    if (prepaid) {
      const low = balance.balanceAmount <= 0 || (runway !== undefined && runway < LOW_RUNWAY_DAYS);
      readings["runpod:balance"] = { type: "issue", lastSeen: now, resolved: !low };
      if (low) {
        items.push({
          id: "rp-low-balance",
          tone: "bad",
          title: balance.balanceAmount <= 0 ? "RunPod balance is used up" : `RunPod credit runs out in ${runwayText(runway!)}`,
          detail: [`${usd(balance.balanceAmount)} left`, spend !== undefined && `spending ${usd(spend, true)}/hr`, "Pods and workers stop when it reaches zero"].filter(Boolean).join(" · "),
          at: now,
          href: `${CONSOLE}/user/billing`,
          kind: "runpod.low-balance",
          signal: "runpod:balance",
          impact: { score: WEIGHT.incident, reason: balance.balanceAmount <= 0 ? "Out of credit" : `${runwayText(runway!)} left` },
        });
      }
    }

    const order: Record<string, number> = { "runpod.low-balance": 0 };
    items.sort((a, b) => RANK[a.tone] - RANK[b.tone] || (order[a.kind as ItemKind] ?? 1) - (order[b.kind as ItemKind] ?? 1));

    const queued = stats.reduce((a, s) => a + (s.health?.jobs.inQueue ?? 0), 0);
    const inProgress = stats.reduce((a, s) => a + (s.health?.jobs.inProgress ?? 0), 0);
    const sum = (k: string) => stats.reduce((a, s) => a + (s.w[k] ?? 0), 0);
    const unhealthy = sum("unhealthy");
    const throttled = sum("throttled");
    const kindTone = (k: ItemKind): Tone => (items.some((i) => i.kind === k && i.tone === "bad") ? "bad" : items.some((i) => i.kind === k) ? "warn" : "ok");
    const usualAll = doneBefore >= MIN_BASELINE ? failedBefore / doneBefore : null;
    const runwayTone: Tone = runway === undefined ? (prepaid && balance.balanceAmount <= 0 ? "bad" : "neutral") : runway < LOW_RUNWAY_DAYS ? "bad" : runway < 7 ? "warn" : "ok";
    const skipped = all.length - endpoints.length;

    return {
      readings,
      href: `${CONSOLE}/serverless`,
      metrics: [
        {
          id: "queue",
          label: "Jobs queued",
          value: endpoints.length ? fmtInt(queued) : "—",
          sub: endpoints.length
            ? `${fmtInt(inProgress)} in progress · ${plural(endpoints.length, "endpoint")}${skipped > 0 ? ` of ${fmtInt(all.length)}` : ""}`
            : "No Serverless endpoints",
          tone: endpoints.length ? kindTone("runpod.backlog") : "neutral",
        },
        {
          id: "failed",
          label: "Failed jobs, 24 hours",
          value: fmtInt(failed24),
          sub: done24 ? `${pct(failed24 / done24)} of ${fmtInt(done24)}${usualAll === null ? "" : ` · usually ${pct(usualAll)}`}` : "No finished jobs",
          tone: done24 ? kindTone("runpod.failures") : "neutral",
          series: hourly,
        },
        {
          id: "workers",
          label: "Workers",
          value: `${fmtInt(sum("running"))} running`,
          sub: `${fmtInt(sum("idle"))} idle · ${fmtInt(unhealthy)} unhealthy · ${fmtInt(throttled)} throttled`,
          tone: unhealthy ? kindTone("runpod.unhealthy") : throttled ? "warn" : "ok",
        },
        {
          id: "spend",
          label: "Spend",
          value: spend === undefined ? "—" : `${usd(spend, true)}/hr`,
          sub: !balance
            ? limits?.spendRate.limit
              ? `Limit ${usd(limits.spendRate.limit, true)}/hr`
              : "Balance not readable with this key"
            : prepaid
              ? `${usd(balance.balanceAmount)} balance${runway !== undefined ? ` · ${runwayText(runway)} left` : ""}`
              : "Postpaid, invoiced monthly",
          tone: runwayTone,
          href: `${CONSOLE}/user/billing`,
        },
      ],
      items,
    };
  },

  demo: {
    config: { apiKey: "demo" },
    http(url, now) {
      const u = new URL(url);
      const iso = (t: number) => new Date(t).toISOString();
      const endpoint = (id: string, name: string, image: string, min: number, max: number, pool: string, created: number) => ({
        id,
        name,
        type: "QUEUE",
        requestUrls: Object.fromEntries(
          ["run", "runsync", "status/{job_id}", "stream/{job_id}", "cancel/{job_id}", "retry/{job_id}", "purge-queue", "health"].map((p) => [
            p.split("/")[0].replace("runsync", "runSync").replace("purge-queue", "purgeQueue"),
            `${JOBS}/${id}/${p}`,
          ]),
        ),
        image,
        args: "",
        disk: 40,
        ports: [],
        env: {},
        registry: null,
        gpu: { pools: [pool], count: 1, allowedCudaVersions: [], minCudaVersion: null },
        workers: { min, max, idleTimeout: 5, initTimeout: null },
        scaling: { type: "QUEUE_DELAY", queueDelay: 4 },
        dataCenterIds: ["US-KS-2", "EU-RO-1"],
        networkVolumes: [],
        mounts: { network: [], global: [] },
        timeout: 600000,
        flashboot: "FLASHBOOT",
        createdAt: iso(created),
        tags: [{ id: "t1", key: "env", value: "prod" }],
      });
      const endpoints = [
        endpoint("k3v9q2xw7mzr4a", "invoice-summariser-vllm", "runpod/worker-v1-vllm:v2.7.0stable-cuda12.1.0", 1, 3, "ADA_48_PRO", now - 61 * DAY),
        endpoint("p8n1d6tc0yhs5e", "invoice-ocr", "acme/invoice-ocr:2026.11.27", 0, 2, "ADA_24", now - 34 * DAY),
        endpoint("w2f7b4lq9xj3uk", "embeddings-bge", "runpod/worker-infinity-embedding:1.1.4", 0, 2, "AMPERE_16", now - 88 * DAY),
      ];
      // Per endpoint: queue, workers and a steady hourly volume. The summariser is at its worker limit with a small queue.
      const live: Record<string, { inQueue: number; inProgress: number; running: number; idle: number; perHour: number; exec: number }> = {
        k3v9q2xw7mzr4a: { inQueue: 9, inProgress: 3, running: 3, idle: 0, perHour: 46, exec: 5200 },
        p8n1d6tc0yhs5e: { inQueue: 0, inProgress: 1, running: 1, idle: 1, perHour: 31, exec: 2400 },
        w2f7b4lq9xj3uk: { inQueue: 0, inProgress: 0, running: 0, idle: 1, perHour: 120, exec: 90 },
      };

      if (u.host === "api.runpod.ai") {
        const m = u.pathname.match(/^\/v2\/([^/]+)\/health$/);
        const s = m && live[m[1]];
        if (!s) throw new Error(`No RunPod demo data for ${u.pathname}`);
        return {
          jobs: { completed: s.perHour * 2, failed: 0, inProgress: s.inProgress, inQueue: s.inQueue, retried: 0 },
          workers: { idle: s.idle, running: s.running },
        };
      }
      if (u.host !== "api.runpod.io") throw new Error(`No RunPod demo data for ${u.host}`);
      if (u.pathname === "/v2/serverless") return { endpoints, pagination: { nextCursor: null, hasNextPage: false } };
      if (u.pathname === "/v2/billing/balance") return { balanceAmount: 412.6, billingMode: "PREPAID" };
      if (u.pathname === "/v2/account/limits") return { spendRate: { limit: 40, current: 1.84 }, serverlessWorkers: { limit: 7 } };

      const workers = u.pathname.match(/^\/v2\/serverless\/([^/]+)\/workers$/);
      if (workers && live[workers[1]]) {
        const s = live[workers[1]];
        const e = endpoints.find((x) => x.id === workers[1])!;
        const list = [
          ...Array.from({ length: s.running }, (_, i) => ["RUNNING", i] as const),
          ...Array.from({ length: s.idle }, (_, i) => ["IDLE", s.running + i] as const),
        ].map(([status, i]) => ({
          id: `${e.id.slice(0, 6)}${"abcdefgh"[i]}${i}`,
          status,
          isStale: false,
          version: 6,
          gpuCount: 1,
          image: e.image,
          uptimeSeconds: 3600 * (i + 2),
          gpuTypeId: e.gpu.pools[0] === "ADA_48_PRO" ? "NVIDIA L40S" : e.gpu.pools[0] === "ADA_24" ? "NVIDIA GeForce RTX 4090" : "NVIDIA RTX A4000",
          dataCenterId: "US-KS-2",
          startedAt: iso(now - 3600_000 * (i + 2)),
        }));
        return {
          endpointVersion: 6,
          summary: { running: s.running, idle: s.idle, initializing: 0, throttled: 0, unhealthy: 0, total: list.length },
          workers: list,
        };
      }

      const metrics = u.pathname.match(/^\/v2\/serverless\/([^/]+)\/metrics\/requests$/);
      if (metrics && live[metrics[1]]) {
        const s = live[metrics[1]];
        const salt = metrics[1].charCodeAt(0);
        const start = Date.parse(u.searchParams.get("startTime") ?? iso(now - DAY));
        const records = [];
        for (let t = Math.floor(start / HOUR) * HOUR; t <= now; t += HOUR) {
          const hour = new Date(t).getUTCHours();
          // Busier in European and US working hours, quiet overnight. Quiet hours with no jobs are left out, as RunPod does.
          const load = hour >= 7 && hour <= 21 ? 1 : 0.15;
          const partial = t + HOUR > now ? (now - t) / HOUR : 1;
          const requests = Math.round(s.perHour * load * partial * (0.8 + (((t / HOUR) * 7 + salt) % 9) / 20));
          if (!requests) continue;
          // About one job in 250 fails.
          const failed = ((t / HOUR) * 13 + salt) % 250 < requests ? 1 : 0;
          const exec = s.exec * (0.9 + ((t / HOUR + salt) % 5) / 20);
          const delay = metrics[1] === "k3v9q2xw7mzr4a" && now - t < 3 * HOUR ? 41_000 : 300 + ((t / HOUR) % 7) * 120;
          const pcts = (base: number) => ({
            min: Math.round(base * 0.2),
            max: Math.round(base * 3.1),
            total: Math.round(base * requests),
            p70: Math.round(base * 1.1),
            p90: Math.round(base * 1.6),
            p95: Math.round(base * 2),
            p98: Math.round(base * 2.6),
          });
          records.push({ time: iso(t), requests, completed: requests - failed, failed, retries: failed, executionTimeMs: pcts(exec), delayTimeMs: pcts(delay / 2) });
        }
        return { startTime: iso(start), endTime: iso(now), interval: u.searchParams.get("interval") ?? "1h", records, pagination: { nextCursor: null, hasNextPage: false } };
      }
      throw new Error(`No RunPod demo data for ${u.pathname}`);
    },
  },
};
