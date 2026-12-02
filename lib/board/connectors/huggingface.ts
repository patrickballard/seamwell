/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import { arr, expectShape, isDrift, obj, opt } from "../shape";
import type { Connector, FetchResult, Impact, ItemKind, Reading, Tone } from "../types";
import { DAY, HOUR, HttpError, MINUTE, ago, fmtCompact, fmtInt, plural, seg } from "../util";

const API = "https://api.endpoints.huggingface.cloud/v2";
const APP = "https://endpoints.huggingface.co";
/** An endpoint starting or updating for longer than this is stuck. */
export const STUCK = 15 * MINUTE;
/** Error rate over the last hour that makes an item, and the rate that makes it an outage. */
const ERROR_WARN = 0.05;
const ERROR_BAD = 0.25;
/** Below this many requests in the last hour, an error rate is noise. */
const MIN_REQUESTS = 20;
/** Request metrics are fetched for at most this many endpoints, the busiest first. */
const MAX_METRICS = 8;

/** The fields of an endpoint Seamwell reads. */
const ENDPOINTS = obj({
  items: arr(
    obj({
      name: "string",
      model: obj({ repository: "string" }),
      compute: obj({
        accelerator: "string",
        instanceType: "string",
        instanceSize: "string",
        scaling: obj({ minReplica: "number", maxReplica: "number" }),
      }),
      provider: obj({ vendor: "string", region: "string" }),
      status: obj({
        state: "string",
        message: opt("string"),
        errorMessage: opt("string"),
        createdAt: "date",
        updatedAt: "date",
        lastUsedAt: opt("date"),
        readyReplica: "number",
        targetReplica: "number",
      }),
    }),
  ),
  totalItems: opt("number"),
});
const COMPUTE = obj({ computes: arr(obj({ instanceType: "string", instanceSize: "string", pricePerHour: "number" })) });
const STATUS_CODES = obj({
  timeWindowSeconds: opt("number"),
  series: arr(obj({ statusCode: "string", data: arr(obj({ x: "date", y: "number" })) })),
});

const STARTING = new Set(["pending", "initializing", "updating"]);
const SERVING = new Set(["running", "updating", "updateFailed"]);
const STATE_WORD: Record<string, string> = {
  pending: "pending",
  initializing: "initializing",
  updating: "updating",
  updateFailed: "update failed",
  running: "running",
  paused: "paused",
  failed: "failed",
  scaledToZero: "scaled to zero",
};

/** "45m", "1h 45m", "3d". */
function span(ms: number) {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(m / (24 * 60))}d`;
}
const pct = (r: number) => (r > 0 && r < 0.001 ? "<0.1%" : `${r < 0.1 ? Number((r * 100).toFixed(1)) : Math.round(r * 100)}%`);
const money = (usd: number) => `$${usd >= 100 ? fmtInt(usd) : usd.toFixed(2)}`;
const iso = (t: number) => new Date(t).toISOString();

/** When the endpoint last changed: created, updated, or woken by a request (scale-to-zero). */
function since(e: any): number {
  const s = e.status;
  return Math.max(Date.parse(s.createdAt), Date.parse(s.updatedAt), s.lastUsedAt ? Date.parse(s.lastUsedAt) : 0);
}

/** Requests in the last 24 hours, bucketed by hour, and the error rate over the last hour. */
interface Traffic {
  hourly: number[];
  total: number;
  errors: number;
  recent: number;
  recentErrors: number;
  /** The latest bucket with a 5xx in it. */
  lastError?: number;
}

function traffic(res: any, now: number): Traffic {
  const step = (res.timeWindowSeconds ?? 3600) * 1000;
  const t: Traffic = { hourly: new Array(24).fill(0), total: 0, errors: 0, recent: 0, recentErrors: 0 };
  for (const s of res.series as any[]) {
    // Grouped series are named "2xx", "5xx"…; ungrouped ones "200", "503"….
    const isError = String(s.statusCode).startsWith("5");
    for (const p of s.data as any[]) {
      const at = Date.parse(p.x);
      const n = Math.max(0, p.y);
      const i = 23 - Math.floor((now - at) / HOUR);
      if (i < 0 || i > 23) continue;
      t.hourly[i] += n;
      t.total += n;
      // A bucket that overlaps the last hour counts as recent.
      const recent = at + step > now - HOUR;
      if (recent) t.recent += n;
      if (isError && n > 0) {
        t.errors += n;
        if (recent) t.recentErrors += n;
        t.lastError = Math.max(t.lastError ?? 0, at);
      }
    }
  }
  return t;
}

interface Problem {
  tone: Tone;
  kind: ItemKind;
  title: string;
  detail: string;
  at: number;
  impact: Impact;
}

export const huggingface: Connector = {
  id: "huggingface",
  label: "Hugging Face",
  setup:
    "Create a fine-grained token at huggingface.co/settings/tokens. Under the user or organization that owns the endpoints, give it only the Inference Endpoints read permission (inference.endpoints.read). Seamwell sends GET requests, and POST requests that only read metrics.",
  docsUrl: "https://huggingface.co/docs/inference-endpoints/api_reference",
  fields: [
    { key: "token", label: "Access token", secret: true, placeholder: "hf_…" },
    { key: "namespace", label: "User or organization", placeholder: "acme", help: "Whoever owns the endpoints, as in endpoints.huggingface.co/acme." },
    { key: "filter", label: "Endpoint name contains", optional: true, placeholder: "invoice", help: "Only show endpoints whose name contains this." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const ns = seg(cfg.namespace);
    const headers = { Authorization: `Bearer ${cfg.token}` };
    const q = new URLSearchParams({ limit: "100", sortBy: "updatedAt" });
    if (cfg.filter?.trim()) q.set("search", cfg.filter.trim());

    const [list, compute] = await Promise.all([
      http(`${API}/endpoint/${ns}?${q}`, { headers }).then((r) => expectShape("Hugging Face", "endpoints list", r, ENDPOINTS)),
      // Prices are a nice-to-have: without them the spend rate is left out, not the whole card.
      http(`${API}/compute/${ns}`, { headers }).then(
        (r) => expectShape("Hugging Face", "compute catalog", r, COMPUTE),
        (e: unknown) => {
          if (isDrift(e)) throw e;
          return null;
        },
      ),
    ]);
    const endpoints: any[] = list.items;
    const state = (e: any): string => e.status.state;

    // Request metrics for endpoints that are up or were used today, busiest (most recently used) first.
    const watched = endpoints
      .filter((e) => SERVING.has(state(e)) || (e.status.lastUsedAt && now - Date.parse(e.status.lastUsedAt) < DAY))
      .sort((a, b) => Date.parse(b.status.lastUsedAt ?? b.status.updatedAt) - Date.parse(a.status.lastUsedAt ?? a.status.updatedAt))
      .slice(0, MAX_METRICS);
    const body = JSON.stringify({ start: iso(now - DAY), stop: iso(now) });
    const metrics = new Map<string, Traffic>();
    let metricsFailed: unknown = null;
    await Promise.all(
      watched.map(async (e) => {
        const url = `${API}/endpoint/${ns}/${seg(e.name)}/metrics/response-status-code-grouped`;
        let raw: unknown;
        try {
          raw = await http(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body });
        } catch (err) {
          metricsFailed = err;
          return;
        }
        metrics.set(e.name, traffic(expectShape("Hugging Face", "endpoint metrics", raw, STATUS_CODES), now));
      }),
    );

    // Price per replica-hour, by instance type and size.
    const price = new Map<string, number>();
    for (const c of compute?.computes ?? []) price.set(`${c.instanceType}/${c.instanceSize}`, c.pricePerHour);

    const readings: Record<string, Reading> = {};
    const items: FetchResult["items"] = [];
    const href = (e: any) => `${APP}/${ns}/endpoints/${seg(e.name)}`;

    for (const e of endpoints) {
      const s = e.status;
      const st = state(e);
      const changed = since(e);
      const signal = `huggingface:endpoint:${e.name}`;
      const hardware = `${e.compute.instanceType} ${e.compute.instanceSize}`;
      const message = s.errorMessage || s.message;
      const stuck = STARTING.has(st) && now - changed > STUCK;
      const failed = st === "failed" || (st === "updateFailed" && s.readyReplica === 0);
      const oldServing = st === "updateFailed" && s.readyReplica > 0;

      // Health. The time is when the endpoint last changed, so a fix (an update) that fails again reads as "still".
      if (failed || oldServing || stuck) readings[signal] = { type: "issue", lastSeen: changed, resolved: false };
      else if (!STARTING.has(st)) readings[signal] = { type: "issue", lastSeen: changed, resolved: true };

      // Errors over the last hour, when there's traffic to judge them by.
      const t = metrics.get(e.name);
      const rate = t && t.recent >= MIN_REQUESTS ? t.recentErrors / t.recent : 0;
      if (t) readings[`${signal}:errors`] = { type: "issue", lastSeen: t.lastError ?? now - DAY, resolved: rate < ERROR_WARN };

      // One item per endpoint, worst first.
      let p: Problem | undefined;
      if (failed) {
        p = {
          tone: "bad",
          kind: "huggingface.endpoint-failed",
          title: st === "failed" ? `Endpoint ${e.name} failed` : `Endpoint ${e.name}: update failed, nothing serving`,
          detail: [message, e.model.repository, hardware, `since ${ago(changed, now)}`].filter(Boolean).join(" · "),
          at: changed,
          impact: { score: WEIGHT.monitorDown, reason: `Down ${span(now - changed)}` },
        };
      } else if (rate >= ERROR_WARN) {
        p = {
          tone: rate >= ERROR_BAD ? "bad" : "warn",
          kind: "huggingface.error-rate",
          title: `${pct(rate)} of requests to ${e.name} are failing`,
          detail: `${fmtInt(t!.recentErrors)} of ${fmtInt(t!.recent)} requests answered 5xx in the last hour · ${e.model.repository}`,
          at: t!.lastError ?? now,
          impact: { score: Math.min(WEIGHT.incident, t!.recentErrors * WEIGHT.dollar), reason: `${plural(t!.recentErrors, "failed request")} in 1h` },
        };
      } else if (oldServing) {
        p = {
          tone: "warn",
          kind: "huggingface.endpoint-failed",
          title: `Update to endpoint ${e.name} failed`,
          detail: [message, `the previous version is still serving on ${plural(s.readyReplica, "replica")}`, ago(changed, now)].filter(Boolean).join(" · "),
          at: changed,
          impact: { score: 40, reason: "Old version serving" },
        };
      } else if (stuck) {
        p = {
          tone: "warn",
          kind: "huggingface.endpoint-stuck",
          title: `Endpoint ${e.name} has been ${STATE_WORD[st]} for ${span(now - changed)}`,
          detail: [message, e.model.repository, hardware].filter(Boolean).join(" · "),
          at: changed,
          impact: { score: 30, reason: `${STATE_WORD[st][0].toUpperCase()}${STATE_WORD[st].slice(1)} ${span(now - changed)}` },
        };
      }
      if (p) items.push({ id: `hf-${e.name}`, ...p, href: href(e), signal: p.kind === "huggingface.error-rate" ? `${signal}:errors` : signal });
    }

    const count = (st: string) => endpoints.filter((e) => state(e) === st).length;
    const failedN = endpoints.filter((e) => state(e) === "failed" || (state(e) === "updateFailed" && e.status.readyReplica === 0)).length;
    const running = endpoints.filter((e) => SERVING.has(state(e)) && (state(e) !== "updateFailed" || e.status.readyReplica > 0)).length;
    const starting = endpoints.filter((e) => STARTING.has(state(e)) && state(e) !== "updating").length;
    const stuckN = items.filter((i) => i.kind === "huggingface.endpoint-stuck").length;

    const ready = endpoints.reduce((n, e) => n + e.status.readyReplica, 0);
    const target = endpoints.reduce((n, e) => n + e.status.targetReplica, 0);
    const max = endpoints.reduce((n, e) => n + (state(e) === "paused" ? 0 : e.compute.scaling.maxReplica), 0);
    const gpus = endpoints.filter((e) => e.status.readyReplica > 0 && e.compute.accelerator === "gpu");

    // List price of what's running now. Hugging Face's catalog gives the highest price across regions.
    const priced = endpoints.filter((e) => e.status.readyReplica > 0);
    const unpriced = priced.filter((e) => !price.has(`${e.compute.instanceType}/${e.compute.instanceSize}`));
    const perHour = priced.reduce((n, e) => n + e.status.readyReplica * (price.get(`${e.compute.instanceType}/${e.compute.instanceSize}`) ?? 0), 0);

    const all = [...metrics.values()];
    const hourly = new Array(24).fill(0);
    for (const t of all) t.hourly.forEach((n, i) => (hourly[i] += n));
    const total = all.reduce((n, t) => n + t.total, 0);
    const errors = all.reduce((n, t) => n + t.errors, 0);
    const errRate = total ? errors / total : 0;
    const forbidden = metricsFailed instanceof HttpError && (metricsFailed.status === 401 || metricsFailed.status === 403);

    const more = (list.totalItems ?? endpoints.length) > endpoints.length ? ` · first ${endpoints.length} of ${fmtInt(list.totalItems)}` : "";
    return {
      readings,
      href: `${APP}/${ns}/endpoints`,
      metrics: [
        {
          id: "endpoints",
          label: "Endpoints",
          value: !endpoints.length ? "None" : failedN ? `${fmtInt(failedN)} failed` : `${fmtInt(running)} running`,
          sub: [`${fmtInt(count("scaledToZero"))} scaled to zero`, `${fmtInt(count("paused"))} paused`, starting && `${fmtInt(starting)} starting`].filter(Boolean).join(" · ") + more,
          tone: failedN ? "bad" : stuckN ? "warn" : endpoints.length ? "ok" : "neutral",
        },
        {
          id: "replicas",
          label: "Replicas",
          value: fmtInt(ready),
          sub: `${fmtInt(target)} wanted · up to ${fmtInt(max)}${gpus.length ? ` · ${plural(gpus.length, "GPU endpoint")}` : ""}`,
          tone: target > ready ? "info" : "neutral",
        },
        metricsFailed && !all.length
          ? {
              id: "requests",
              label: "Requests, 24 hours",
              value: "Not available",
              sub: forbidden ? "The token can't read endpoint metrics" : "Hugging Face didn't return metrics",
              tone: "neutral",
            }
          : {
              id: "requests",
              label: "Requests, 24 hours",
              value: all.length ? fmtCompact(total) : "—",
              sub: !all.length ? "No endpoint is running" : total ? `${pct(errRate)} answered 5xx` : "No requests",
              tone: !total ? "neutral" : errRate >= ERROR_WARN || items.some((i) => i.kind === "huggingface.error-rate") ? "warn" : "ok",
              series: all.length ? hourly : undefined,
            },
        {
          id: "spend",
          label: "Spend rate",
          value: !compute ? "—" : `${money(perHour)}/h`,
          sub: !compute
            ? "Hugging Face didn't return prices"
            : unpriced.length
              ? `List price · ${plural(unpriced.length, "endpoint")} not priced`
              : `≈${money(perHour * 24)} a day at list price`,
          tone: "neutral",
        },
      ],
      items,
    };
  },

  demo: {
    config: { token: "demo", namespace: "acme" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "api.endpoints.huggingface.cloud") throw new Error(`No Hugging Face demo data for ${u.host}`);
      const user = { id: "6512f0c3a1b2c4d5e6f70812", name: "priya-acme" };
      const endpoint = (
        name: string,
        repository: string,
        task: string,
        framework: string,
        compute: { accelerator: string; instanceType: string; instanceSize: string; vendor: string; region: string; min: number; max: number },
        status: { state: string; message: string; created: number; updated: number; lastUsed: number | null; ready: number; target: number },
      ) => ({
        name,
        type: "protected",
        tags: ["invoices"],
        healthRoute: "/health",
        experimentalFeatures: {},
        notifications: {},
        provider: { vendor: compute.vendor, region: compute.region },
        compute: {
          id: `${compute.vendor}-${compute.region}-${compute.instanceType}-${compute.instanceSize}`,
          accelerator: compute.accelerator,
          instanceType: compute.instanceType,
          instanceSize: compute.instanceSize,
          scaling: { minReplica: compute.min, maxReplica: compute.max, scaleToZeroTimeout: compute.min === 0 ? 15 : null, measure: null, schedule: null },
        },
        model: {
          repository,
          revision: null,
          task,
          framework: "pytorch",
          image: { [framework]: { url: `ghcr.io/huggingface/${framework}:latest`, healthRoute: "/health", port: 80 } },
          env: {},
          secrets: {},
          args: null,
          command: null,
          fromCatalog: true,
        },
        status: {
          state: status.state,
          message: status.message,
          errorMessage: null,
          createdAt: new Date(status.created).toISOString(),
          createdBy: user,
          updatedAt: new Date(status.updated).toISOString(),
          updatedBy: user,
          lastUsedAt: status.lastUsed === null ? null : new Date(status.lastUsed).toISOString(),
          readyReplica: status.ready,
          targetReplica: status.target,
          url: status.state === "running" ? `https://${name.replace(/[^a-z0-9]/g, "")}.us-east-1.aws.endpoints.huggingface.cloud` : "",
          inferenceMetricsEnabled: framework === "vllm",
          agentMessage: null,
          private: null,
        },
      });
      const endpoints = [
        endpoint(
          "invoice-summariser",
          "meta-llama/Llama-3.1-8B-Instruct",
          "text-generation",
          "vllm",
          { accelerator: "gpu", instanceType: "nvidia-l4", instanceSize: "x1", vendor: "aws", region: "us-east-1", min: 1, max: 4 },
          { state: "running", message: "Endpoint is ready", created: now - 41 * DAY, updated: now - 6 * DAY, lastUsed: now - 20_000, ready: 2, target: 2 },
        ),
        endpoint(
          "invoice-embeddings",
          "BAAI/bge-small-en-v1.5",
          "sentence-embeddings",
          "tei",
          { accelerator: "cpu", instanceType: "intel-spr", instanceSize: "x2", vendor: "aws", region: "us-east-1", min: 1, max: 2 },
          { state: "running", message: "Endpoint is ready", created: now - 63 * DAY, updated: now - 63 * DAY, lastUsed: now - 95_000, ready: 1, target: 1 },
        ),
        endpoint(
          "receipt-layout",
          "microsoft/layoutlmv3-base",
          "token-classification",
          "huggingface",
          { accelerator: "gpu", instanceType: "nvidia-t4", instanceSize: "x1", vendor: "aws", region: "us-east-1", min: 0, max: 1 },
          { state: "scaledToZero", message: "Endpoint scaled to zero after 15 minutes of inactivity", created: now - 30 * DAY, updated: now - 30 * DAY, lastUsed: now - 9 * HOUR, ready: 0, target: 0 },
        ),
        endpoint(
          "summariser-eval-70b",
          "meta-llama/Llama-3.3-70B-Instruct",
          "text-generation",
          "vllm",
          { accelerator: "gpu", instanceType: "nvidia-a100", instanceSize: "x2", vendor: "aws", region: "us-east-1", min: 1, max: 1 },
          { state: "paused", message: "Endpoint is paused", created: now - 20 * DAY, updated: now - 18 * DAY, lastUsed: now - 18 * DAY, ready: 0, target: 0 },
        ),
      ];

      if (u.pathname === "/v2/endpoint/acme") {
        const search = u.searchParams.get("search") ?? "";
        const items = endpoints.filter((e) => e.name.includes(search));
        return { items, totalItems: items.length, nextCursor: null, prevCursor: null };
      }
      if (u.pathname === "/v2/compute/acme") {
        const c = (accelerator: string, instanceType: string, instanceSize: string, numAccelerators: number, pricePerHour: number, gpuMemoryGb: number | null) => ({
          accelerator,
          architecture: instanceType,
          deprecated: false,
          geoRegions: [{ geoRegionName: "us", computeStatus: "available" }],
          gpuMemoryGb,
          instanceSize,
          instanceType,
          memoryGb: 16 * numAccelerators,
          numAccelerators,
          numCpus: 4 * numAccelerators,
          pricePerHour,
          quota: null,
          reserved: false,
        });
        return {
          computes: [
            c("cpu", "intel-spr", "x2", 2, 0.067, null),
            c("gpu", "nvidia-t4", "x1", 1, 0.5, 16),
            c("gpu", "nvidia-l4", "x1", 1, 0.8, 24),
            c("gpu", "nvidia-a100", "x2", 2, 5.0, 80),
          ],
          geoRegions: [{ name: "us", label: "North America" }],
        };
      }
      const m = u.pathname.match(/^\/v2\/endpoint\/acme\/([^/]+)\/metrics\/response-status-code-grouped$/);
      if (m) {
        // Hourly buckets for the last day: a weekday curve, with the odd 5xx.
        const start = Math.floor((now - DAY) / HOUR) * HOUR + HOUR;
        const base = m[1] === "invoice-summariser" ? 260 : m[1] === "invoice-embeddings" ? 1100 : m[1] === "receipt-layout" ? 3 : 0;
        const hours = Array.from({ length: 24 }, (_, i) => start + i * HOUR).filter((x) => x <= now);
        const curve = (x: number) => {
          const h = new Date(x).getUTCHours();
          return Math.round(base * (0.35 + 0.65 * Math.max(0, Math.sin(((h - 6) / 24) * 2 * Math.PI))));
        };
        const series = (statusCode: string, f: (x: number, i: number) => number) => {
          const data = hours.map((x, i) => ({ x: new Date(x).toISOString(), y: f(x, i) }));
          return { statusCode, sum: data.reduce((n, d) => n + d.y, 0), data };
        };
        return {
          start: new Date(now - DAY).toISOString(),
          stop: new Date(now).toISOString(),
          timeWindowSeconds: 3600,
          series: [
            // receipt-layout scaled to zero 9 hours ago, after its last request.
            series("2xx", (x) => (m[1] === "receipt-layout" && x > now - 9 * HOUR ? 0 : curve(x))),
            series("4xx", (x, i) => (i % 5 === 0 ? Math.round(curve(x) * 0.01) : 0)),
            series("5xx", (_, i) => (m[1] === "invoice-summariser" && i % 9 === 4 ? 1 : 0)),
          ],
        };
      }
      throw new Error(`No Hugging Face demo data for ${u.pathname}`);
    },
  },
};
