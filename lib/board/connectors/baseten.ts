/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import { arr, expectShape, isDrift, obj, opt } from "../shape";
import type { Connector, FetchResult, Impact, ItemKind, Reading, Tone } from "../types";
import { DAY, HOUR, HttpError, MINUTE, ago, fmtCompact, fmtInt, plural, seg, startOfDayUTC } from "../util";

const API = "https://api.baseten.co/v1";
const APP = "https://app.baseten.co";
/** A new deployment building or loading for longer than this is stuck. Large models take a while to load. */
export const STUCK = 30 * MINUTE;
/** Error rate over the last hour that makes an item, and the rate that makes it an outage. */
const ERROR_WARN = 0.05;
const ERROR_BAD = 0.25;
/** Below this many requests in the last hour, an error rate is noise. */
const MIN_REQUESTS = 20;
const MAX_MODELS = 25;
const MAX_METRICS = 10;
const REQUESTS = "baseten_inference_requests_total";

/** The fields Seamwell reads, per response. */
const MODELS = obj({ models: arr(obj({ id: "string", name: "string", production_deployment_id: opt("string") })) });
const DEPLOYMENTS = obj({
  deployments: arr(
    obj({
      id: "string",
      name: "string",
      created_at: "date",
      status: "string",
      is_production: "boolean",
      active_replica_count: "number",
      instance_type_name: opt("string"),
      failure_reason: opt("string"),
    }),
  ),
});
const PRICES = obj({ instance_types: arr(obj({ instance_type: obj({ id: "string", name: "string" }), price: "number" })) });
const METRICS = obj({
  end_epoch_millis: "number",
  metric_descriptors: arr(obj({ name: "string", label_sets: arr("any") })),
  metric_values: arr(obj({ start_epoch_millis: "number", values: arr(arr(opt("number"))) })),
});
const USAGE = obj({ dedicated_usage: opt(obj({ total: "numeric", subtotal: "numeric", minutes: "number" })) });

/** The production deployment is down. */
const DOWN = new Set(["UNHEALTHY", "FAILED", "DEPLOY_FAILED", "BUILD_FAILED"]);
/** A new deployment that didn't come up. */
const BROKE = new Set(["BUILD_FAILED", "DEPLOY_FAILED", "FAILED"]);
const IN_PROGRESS = new Set(["BUILDING", "DEPLOYING", "LOADING_MODEL"]);
const WORD: Record<string, string> = {
  BUILDING: "building",
  DEPLOYING: "deploying",
  LOADING_MODEL: "loading the model",
  BUILD_FAILED: "failed to build",
  DEPLOY_FAILED: "failed to deploy",
  FAILED: "failed",
  UNHEALTHY: "unhealthy",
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
const time = (s: string) => Date.parse(s);
/** A call whose failure (other than a changed response) only blanks one metric. */
const optional = <T>(p: Promise<T>): Promise<T | { failed: unknown }> =>
  p.catch((e: unknown) => {
    if (isDrift(e)) throw e;
    return { failed: e };
  });
const failed = (r: unknown): r is { failed: unknown } => typeof r === "object" && r !== null && "failed" in r;
const forbidden = (r: unknown) => failed(r) && r.failed instanceof HttpError && (r.failed.status === 401 || r.failed.status === 403);

/** Requests in the last 24 hours, bucketed by hour, and the error rate over the last hour. */
interface Traffic {
  hourly: number[];
  total: number;
  errors: number;
  recent: number;
  recentErrors: number;
  /** Whether the series are split by status code, so errors can be told apart. */
  byStatus: boolean;
  lastError?: number;
}

function traffic(res: any, now: number): Traffic | undefined {
  const idx = (res.metric_descriptors as any[]).findIndex((d) => d.name === REQUESTS);
  if (idx < 0) return undefined;
  const labels: Record<string, string>[] = res.metric_descriptors[idx].label_sets;
  const isError = labels.map((l) => String(l?.status_code ?? "").startsWith("5"));
  const t: Traffic = { hourly: new Array(24).fill(0), total: 0, errors: 0, recent: 0, recentErrors: 0, byStatus: labels.some((l) => l?.status_code !== undefined) };
  const steps: any[] = res.metric_values;
  steps.forEach((s, k) => {
    const at = s.start_epoch_millis;
    const end = steps[k + 1]?.start_epoch_millis ?? res.end_epoch_millis;
    const i = 23 - Math.floor((now - at) / HOUR);
    if (i < 0 || i > 23) return;
    const recent = end > now - HOUR;
    (s.values[idx] ?? []).forEach((v: number | null, j: number) => {
      const n = Math.max(0, v ?? 0);
      t.hourly[i] += n;
      t.total += n;
      if (recent) t.recent += n;
      if (isError[j] && n > 0) {
        t.errors += n;
        if (recent) t.recentErrors += n;
        t.lastError = Math.max(t.lastError ?? 0, at);
      }
    });
  });
  return t;
}

interface Problem {
  tone: Tone;
  kind: ItemKind;
  title: string;
  detail: string;
  at: number;
  impact: Impact;
  deployment: string;
  signal: string;
}

export const baseten: Connector = {
  id: "baseten",
  label: "Baseten",
  setup:
    "Baseten has no read-only key for its management API. Ask a Team Admin to give you, or a machine user, the Viewer role on the team that owns the models, then create a personal API key under Settings → API keys: it inherits Viewer's read-only access to models, deployments and metrics. Spend this month also needs billing access; without it the rest still works.",
  docsUrl: "https://docs.baseten.co/organization/api-keys",
  fields: [{ key: "apiKey", label: "API key", secret: true }],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.apiKey}` };
    const get = (path: string, what: string, shape: Parameters<typeof expectShape>[3]) =>
      http(`${API}${path}`, { headers }).then((r) => expectShape("Baseten", what, r, shape));

    const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
    const usageQ = new URLSearchParams({ start_date: new Date(monthStart).toISOString(), end_date: new Date(startOfDayUTC(now) + DAY).toISOString() });
    const [list, prices, usage] = await Promise.all([
      get("/models", "models list", MODELS),
      optional(get("/instance_type_prices", "instance type prices", PRICES)),
      optional(get(`/billing/usage_summary?${usageQ}`, "billing usage summary", USAGE)),
    ]);
    const models: any[] = list.models.slice(0, MAX_MODELS);
    const withDeps = await Promise.all(
      models.map(async (m) => {
        const deps: any[] = (await get(`/models/${seg(m.id)}/deployments`, "deployments list", DEPLOYMENTS)).deployments;
        deps.sort((a, b) => time(b.created_at) - time(a.created_at));
        const prod = deps.find((d) => d.id === m.production_deployment_id) ?? deps.find((d) => d.is_production);
        return { model: m, deps, prod, newest: deps[0] };
      }),
    );

    // Requests and errors for the production deployments that can take traffic.
    const q = new URLSearchParams({ mode: "SERIES", start_epoch_millis: String(now - DAY), end_epoch_millis: String(now), metrics: REQUESTS });
    const live = withDeps.filter((x) => x.prod && x.prod.status !== "INACTIVE").slice(0, MAX_METRICS);
    const traffics = new Map<string, Traffic>();
    let metricsFailed: unknown = null;
    await Promise.all(
      live.map(async (x) => {
        const r = await optional(get(`/models/${seg(x.model.id)}/deployments/${seg(x.prod.id)}/metrics?${q}`, "deployment metrics", METRICS));
        if (failed(r)) metricsFailed = r;
        else {
          const t = traffic(r, now);
          if (t) traffics.set(x.model.id, t);
        }
      }),
    );

    const readings: Record<string, Reading> = {};
    const items: FetchResult["items"] = [];
    for (const { model, deps, prod, newest } of withDeps) {
      const signal = `baseten:model:${model.id}`;
      const logs = (d: any) => `${APP}/models/${seg(model.id)}/logs/${seg(d.id)}`;
      const t = traffics.get(model.id);
      const rate = t?.byStatus && t.recent >= MIN_REQUESTS ? t.recentErrors / t.recent : 0;
      const prodDown = prod && DOWN.has(prod.status);
      // A deployment newer than production that didn't come up, or is taking too long.
      const fresh = newest && newest !== prod ? newest : undefined;
      const freshBroke = fresh && BROKE.has(fresh.status);
      const freshStuck = fresh && IN_PROGRESS.has(fresh.status) && now - time(fresh.created_at) > STUCK;

      // Health, keyed by model so a fix (a new deployment) is checked against the same signal.
      // The time is the failing deployment's, so a new deployment that fails again reads as "still".
      const broken = prodDown ? prod : freshBroke || freshStuck ? fresh : undefined;
      if (broken) readings[signal] = { type: "issue", lastSeen: time(broken.created_at), resolved: false };
      else if (!(fresh && IN_PROGRESS.has(fresh.status)) && newest) {
        const lastFailure = deps.find((d) => BROKE.has(d.status));
        readings[signal] = { type: "issue", lastSeen: time((lastFailure ?? newest).created_at), resolved: true };
      }
      if (t?.byStatus) readings[`${signal}:errors`] = { type: "issue", lastSeen: t.lastError ?? now - DAY, resolved: rate < ERROR_WARN };

      // One item per model, worst first: production down, then failing requests, then a new deployment.
      let p: Problem | undefined;
      if (prodDown) {
        p = {
          tone: "bad",
          kind: "baseten.deployment-failed",
          title: prod.status === "UNHEALTHY" ? `${model.name} is unhealthy in production` : `${model.name}'s production deployment ${WORD[prod.status]}`,
          detail: [prod.failure_reason, `deployment ${prod.name}`, prod.instance_type_name, `${plural(prod.active_replica_count, "replica")} active`].filter(Boolean).join(" · "),
          // Baseten doesn't say when a deployment turned unhealthy: it's a current state, like a failing health check.
          at: now,
          impact: { score: WEIGHT.monitorDown, reason: "Production" },
          deployment: prod.id,
          signal,
        };
      } else if (rate >= ERROR_WARN) {
        p = {
          tone: rate >= ERROR_BAD ? "bad" : "warn",
          kind: "baseten.error-rate",
          title: `${pct(rate)} of requests to ${model.name} are failing`,
          detail: `${fmtInt(t!.recentErrors)} of ${fmtInt(t!.recent)} requests answered 5xx in the last hour · deployment ${prod.name}`,
          at: t!.lastError ?? now,
          impact: { score: Math.min(WEIGHT.incident, t!.recentErrors * WEIGHT.dollar), reason: `${plural(t!.recentErrors, "failed request")} in 1h` },
          deployment: prod.id,
          signal: `${signal}:errors`,
        };
      } else if (freshBroke) {
        const serving = prod && !DOWN.has(prod.status) && prod.status !== "INACTIVE";
        p = {
          tone: "warn",
          kind: "baseten.deployment-failed",
          title: `New deployment of ${model.name} ${WORD[fresh.status]}`,
          detail: [fresh.failure_reason, `deployment ${fresh.name}`, serving ? `production (${prod.name}) is still serving` : undefined, ago(time(fresh.created_at), now)]
            .filter(Boolean)
            .join(" · "),
          at: time(fresh.created_at),
          impact: serving ? { score: 25, reason: "Production unaffected" } : { score: 60, reason: "Not live yet" },
          deployment: fresh.id,
          signal,
        };
      } else if (freshStuck) {
        p = {
          tone: "warn",
          kind: "baseten.deployment-stuck",
          title: `New deployment of ${model.name} has been ${WORD[fresh.status]} for ${span(now - time(fresh.created_at))}`,
          detail: [`deployment ${fresh.name}`, fresh.instance_type_name].filter(Boolean).join(" · "),
          at: time(fresh.created_at),
          impact: { score: 30, reason: `Started ${span(now - time(fresh.created_at))} ago` },
          deployment: fresh.id,
          signal,
        };
      }
      if (p) {
        const { deployment, ...rest } = p;
        items.push({ id: `bt-${model.id}`, ...rest, href: logs(deps.find((d) => d.id === deployment)) });
      }
    }

    // Production health across models.
    const prods = withDeps.map((x) => x.prod).filter(Boolean);
    const status = (s: string) => prods.filter((d) => d.status === s).length;
    const down = prods.filter((d) => DOWN.has(d.status)).length;
    const scaledToZero = status("SCALED_TO_ZERO");
    const inactive = status("INACTIVE");
    const upCount = prods.length - down - scaledToZero - inactive;

    // Replicas across every deployment (development ones cost money too), and their list price.
    const perMinute = new Map<string, number>();
    if (!failed(prices)) {
      for (const p of prices.instance_types) {
        perMinute.set(p.instance_type.id, p.price);
        perMinute.set(p.instance_type.name, p.price);
      }
    }
    const running = withDeps.flatMap((x) => x.deps).filter((d) => d.active_replica_count > 0);
    const replicas = running.reduce((n, d) => n + d.active_replica_count, 0);
    const unpriced = running.filter((d) => !perMinute.has(d.instance_type_name ?? ""));
    const perHour = running.reduce((n, d) => n + d.active_replica_count * (perMinute.get(d.instance_type_name ?? "") ?? 0) * 60, 0);
    const types = [...new Set(running.map((d) => d.instance_type_name).filter(Boolean))];

    const all = [...traffics.values()];
    const hourly = new Array(24).fill(0);
    for (const t of all) t.hourly.forEach((n, i) => (hourly[i] += n));
    const total = all.reduce((n, t) => n + t.total, 0);
    const errors = all.reduce((n, t) => n + t.errors, 0);
    const errRate = total ? errors / total : 0;
    const split = all.some((t) => t.byStatus);

    const dedicated = failed(usage) ? undefined : usage.dedicated_usage;
    const spent = dedicated ? Number(dedicated.total) : 0;
    const beforeCredits = dedicated ? Number(dedicated.subtotal) : 0;

    return {
      readings,
      href: `${APP}/models`,
      metrics: [
        {
          id: "models",
          label: "Models in production",
          value: !prods.length ? "None" : down ? `${fmtInt(down)} down` : "All healthy",
          sub: [`${fmtInt(upCount)} active`, `${fmtInt(scaledToZero)} scaled to zero`, inactive && `${fmtInt(inactive)} inactive`].filter(Boolean).join(" · "),
          tone: down ? "bad" : prods.length ? "ok" : "neutral",
        },
        {
          id: "replicas",
          label: "Replicas",
          value: fmtInt(replicas),
          sub: !replicas
            ? "Nothing running"
            : failed(prices)
              ? types.join(", ")
              : `≈${money(perHour)}/h at list price${unpriced.length ? ` · ${plural(unpriced.length, "deployment")} not priced` : ""}`,
          tone: "neutral",
        },
        metricsFailed && !all.length
          ? {
              id: "requests",
              label: "Requests, 24 hours",
              value: "Not available",
              sub: forbidden(metricsFailed) ? "The key can't read metrics" : "Baseten didn't return metrics",
              tone: "neutral",
            }
          : {
              id: "requests",
              label: "Requests, 24 hours",
              value: all.length ? fmtCompact(total) : "—",
              sub: !all.length ? "No production deployment is live" : !total ? "No requests" : split ? `${pct(errRate)} answered 5xx` : "Across production deployments",
              tone: !total ? "neutral" : errRate >= ERROR_WARN || items.some((i) => i.kind === "baseten.error-rate") ? "warn" : "ok",
              series: all.length ? hourly : undefined,
            },
        failed(usage)
          ? {
              id: "spend",
              label: "Spend, this month",
              value: "Not available",
              sub: forbidden(usage) ? "The key can't read billing" : "Baseten didn't return usage",
              tone: "neutral",
            }
          : {
              id: "spend",
              label: "Spend, this month",
              value: money(spent),
              sub: dedicated
                ? `Dedicated serving · ${fmtInt(dedicated.minutes)} minutes${beforeCredits > spent ? ` · ${money(beforeCredits - spent)} in credits` : ""}`
                : "No dedicated serving",
              tone: "neutral",
            },
      ],
      items,
    };
  },

  demo: {
    config: { apiKey: "demo" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "api.baseten.co") throw new Error(`No Baseten demo data for ${u.host}`);
      const iso = (t: number) => new Date(t).toISOString();
      const types = [
        { id: "L4:4x16", name: "L4:4x16", memory_limit_mib: 16384, millicpu_limit: 4000, gpu_count: 1, gpu_type: "L4", gpu_memory_limit_mib: 24576, price: 0.01417 },
        { id: "T4:4x16", name: "T4:4x16", memory_limit_mib: 16384, millicpu_limit: 4000, gpu_count: 1, gpu_type: "T4", gpu_memory_limit_mib: 16384, price: 0.01052 },
        { id: "1x4", name: "1x4", memory_limit_mib: 4096, millicpu_limit: 1000, gpu_count: 0, gpu_type: null, gpu_memory_limit_mib: null, price: 0.00058 },
      ];
      const dep = (
        id: string,
        modelId: string,
        name: string,
        status: string,
        created: number,
        opts: { prod?: boolean; dev?: boolean; replicas?: number; type?: string; reason?: string } = {},
      ) => ({
        id,
        created_at: iso(created),
        name,
        model_id: modelId,
        is_production: !!opts.prod,
        is_development: !!opts.dev,
        status,
        active_replica_count: opts.replicas ?? 0,
        autoscaling_settings: BROKE.has(status)
          ? null
          : { min_replica: opts.prod && status !== "SCALED_TO_ZERO" ? 1 : 0, max_replica: 4, autoscaling_window: 60, scale_down_delay: 900, concurrency_target: 8, target_utilization_percentage: 70 },
        instance_type_name: opts.type ?? "L4:4x16",
        environment: opts.prod ? "production" : null,
        labels: null,
        region: null,
        request_backpressure_settings: { enabled: false },
        failure_reason: status === "DEPLOY_FAILED" ? opts.reason ?? null : null,
      });
      const models = [
        {
          id: "4q9mzl3",
          created_at: iso(now - 70 * DAY),
          name: "invoice-summariser",
          deployments_count: 3,
          production_deployment_id: "w8k2p7d",
          development_deployment_id: "n3x5r1v",
          instance_type_name: "L4:4x16",
          team_name: "Default Team",
          deployments: [
            dep("w8k2p7d", "4q9mzl3", "deployment-7", "ACTIVE", now - 6 * DAY, { prod: true, replicas: 2 }),
            dep("n3x5r1v", "4q9mzl3", "deployment-8", "BUILD_FAILED", now - 2 * HOUR - 10 * MINUTE, { dev: true }),
            dep("c1t7h4m", "4q9mzl3", "deployment-6", "INACTIVE", now - 21 * DAY),
          ],
        },
        {
          id: "7vr2kq1",
          created_at: iso(now - 64 * DAY),
          name: "invoice-embeddings",
          deployments_count: 1,
          production_deployment_id: "h6d9s3f",
          development_deployment_id: null,
          instance_type_name: "T4:4x16",
          team_name: "Default Team",
          deployments: [dep("h6d9s3f", "7vr2kq1", "deployment-2", "ACTIVE", now - 33 * DAY, { prod: true, replicas: 1, type: "T4:4x16" })],
        },
        {
          id: "2mz8x6p",
          created_at: iso(now - 45 * DAY),
          name: "receipt-classifier",
          deployments_count: 1,
          production_deployment_id: "k4b1y8q",
          development_deployment_id: null,
          instance_type_name: "1x4",
          team_name: "Default Team",
          deployments: [dep("k4b1y8q", "2mz8x6p", "deployment-1", "SCALED_TO_ZERO", now - 45 * DAY, { prod: true, type: "1x4" })],
        },
      ];

      if (u.pathname === "/v1/models") return { models: models.map(({ deployments, ...m }) => m) }; // eslint-disable-line @typescript-eslint/no-unused-vars
      if (u.pathname === "/v1/instance_type_prices") {
        return { instance_types: types.map(({ price, ...t }) => ({ instance_type: t, price })) };
      }
      if (u.pathname === "/v1/billing/usage_summary") {
        // Two L4 replicas, a T4 and the odd CPU minute, since the start of the month.
        const from = Date.parse(u.searchParams.get("start_date")!);
        const minutes = Math.round((Math.min(now, Date.parse(u.searchParams.get("end_date")!)) - from) / MINUTE);
        const daily = (perMinute: number, replicas: number) => ({ minutes: minutes * replicas, cost: perMinute * minutes * replicas });
        const rows = [daily(0.01417, 2), daily(0.01052, 1), daily(0.00058, 0.02)];
        const subtotal = rows.reduce((n, r) => n + r.cost, 0);
        const resource = (id: string, name: string, modelId: string, modelName: string, type: string) => ({
          id,
          kind: "MODEL_DEPLOYMENT",
          name,
          model_id: modelId,
          model_name: modelName,
          is_deleted: false,
          instance_type: type,
          environment_name: "production",
        });
        return {
          dedicated_usage: {
            subtotal: subtotal.toFixed(2),
            credits_used: "0.00",
            total: subtotal.toFixed(2),
            minutes: Math.round(rows.reduce((n, r) => n + r.minutes, 0)),
            breakdown: [
              { billable_resource: resource("w8k2p7d", "deployment-7", "4q9mzl3", "invoice-summariser", "L4:4x16"), subtotal: rows[0].cost.toFixed(2), compute_cost: rows[0].cost.toFixed(2), surcharge_cost: "0.00", minutes: rows[0].minutes, inference_requests: 61_250 },
              { billable_resource: resource("h6d9s3f", "deployment-2", "7vr2kq1", "invoice-embeddings", "T4:4x16"), subtotal: rows[1].cost.toFixed(2), compute_cost: rows[1].cost.toFixed(2), surcharge_cost: "0.00", minutes: rows[1].minutes, inference_requests: 184_400 },
              { billable_resource: resource("k4b1y8q", "deployment-1", "2mz8x6p", "receipt-classifier", "1x4"), subtotal: rows[2].cost.toFixed(2), compute_cost: rows[2].cost.toFixed(2), surcharge_cost: "0.00", minutes: Math.round(rows[2].minutes), inference_requests: 212 },
            ],
          },
          training_usage: null,
          model_apis_usage: null,
          loops_usage: null,
        };
      }
      const deps = u.pathname.match(/^\/v1\/models\/([^/]+)\/deployments$/);
      if (deps) {
        const m = models.find((x) => x.id === deps[1]);
        if (!m) throw new Error(`No Baseten demo model ${deps[1]}`);
        return { deployments: m.deployments };
      }
      const met = u.pathname.match(/^\/v1\/models\/([^/]+)\/deployments\/([^/]+)\/metrics$/);
      if (met) {
        const start = Number(u.searchParams.get("start_epoch_millis"));
        const end = Number(u.searchParams.get("end_epoch_millis"));
        const step = 15 * MINUTE;
        // Requests per 15 minutes: a weekday curve, a 400 now and then, and a rare 500.
        const base = met[1] === "4q9mzl3" ? 70 : met[1] === "7vr2kq1" ? 320 : 0.6;
        const values = [];
        for (let at = start, k = 0; at < end; at += step, k++) {
          const h = new Date(at).getUTCHours();
          const ok = Math.round(base * (0.35 + 0.65 * Math.max(0, Math.sin(((h - 6) / 24) * 2 * Math.PI))));
          values.push({ start_epoch_millis: at, values: [[ok, k % 7 === 3 ? Math.ceil(ok * 0.01) : 0, base > 1 && k % 31 === 17 ? 1 : 0]] });
        }
        return {
          start_epoch_millis: start,
          end_epoch_millis: end,
          mode: "SERIES",
          step_seconds: step / 1000,
          metric_descriptors: [{ name: REQUESTS, unit_hint: "COUNT", kind: "COUNTER", label_sets: [{ status_code: "200" }, { status_code: "400" }, { status_code: "500" }] }],
          metric_values: values,
        };
      }
      throw new Error(`No Baseten demo data for ${u.pathname}`);
    },
  },
};
