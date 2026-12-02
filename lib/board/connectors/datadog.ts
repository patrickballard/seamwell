/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Impact, ItemKind, Reading, Tone } from "../types";
import { DAY, MINUTE, ago, fmtInt, plural } from "../util";

/** Monitor search pages hold up to 100. Past that, a second search fetches only triggered monitors. */
const PER_PAGE = 100;
const TRIGGERED = 'status:(Alert OR Warn OR "No Data")';

/** "datadoghq.com", "us3.datadoghq.com", "datadoghq.eu", "ddog-gov.com"… Also accepts a pasted app URL. */
export function ddSite(raw: string | undefined): string {
  const site = (raw || "datadoghq.com")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^(app|api)\./, "");
  if (!/^(?:[a-z0-9-]+\.)?(?:datadoghq\.(?:com|eu)|ddog-gov\.com)$/.test(site)) {
    throw new Error(`${site} isn't a Datadog site. Use one like datadoghq.com, us5.datadoghq.com or datadoghq.eu.`);
  }
  return site;
}

/** The web UI: app.datadoghq.com for the bare sites, us3.datadoghq.com and the like for the rest. */
const appHost = (site: string) => (site.split(".").length === 2 ? `https://app.${site}` : `https://${site}`);

/** Datadog timestamps are in seconds. */
const ts = (s: unknown): number | undefined => (typeof s === "number" && s > 0 ? (s < 1e12 ? s * 1000 : s) : undefined);
const tag = (m: any, key: string): string | undefined =>
  (m.tags ?? []).find((t: string) => t.startsWith(`${key}:`))?.slice(key.length + 1);
const isProd = (env?: string) => !env || /^prod/i.test(env);

const STATE: Record<string, { word: string; tone: Tone; kind: ItemKind }> = {
  Alert: { word: "Alert", tone: "bad", kind: "datadog.monitor-alert" },
  Warn: { word: "Warn", tone: "warn", kind: "datadog.monitor-warn" },
  "No Data": { word: "No data", tone: "warn", kind: "datadog.monitor-warn" },
};

function monitorImpact(status: string, env?: string): Impact {
  if (status === "Alert") {
    return isProd(env) ? { score: WEIGHT.incident, reason: env ? "Production" : "Alerting" } : { score: WEIGHT.previewDeploy, reason: `env:${env}` };
  }
  // Warnings and missing data rank well below a broken deploy, but above a stale PR.
  return { score: status === "Warn" ? 30 : 20, reason: status === "Warn" ? "Warning" : "No data" };
}

export const datadog: Connector = {
  id: "datadog",
  label: "Datadog",
  setup:
    "Copy an API key from Organization Settings → API Keys, and create an application key under Organization Settings → Application Keys scoped to monitors_read only.",
  docsUrl: "https://docs.datadoghq.com/account_management/api-app-keys/",
  fields: [
    {
      key: "site",
      label: "Datadog site",
      default: "datadoghq.com",
      placeholder: "datadoghq.com",
      help: "The domain you sign in to, e.g. us5.datadoghq.com or datadoghq.eu.",
    },
    { key: "apiKey", label: "API key", secret: true },
    { key: "appKey", label: "Application key", secret: true },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const site = ddSite(cfg.site);
    const api = `https://api.${site}`;
    const app = appHost(site);
    const headers = { "DD-API-KEY": cfg.apiKey, "DD-APPLICATION-KEY": cfg.appKey, Accept: "application/json" };
    const search = (query?: string) => {
      const q = new URLSearchParams({ per_page: String(PER_PAGE), page: "0" });
      if (query) q.set("query", query);
      return http(`${api}/api/v1/monitor/search?${q}`, { headers });
    };

    // One search returns every monitor's status count, plus the first page of monitors.
    const all = await search();
    const count = (name: string): number => (all.counts?.status ?? []).find((c: any) => c.name === name)?.count ?? 0;
    const total: number = all.metadata?.total_count ?? (all.monitors ?? []).length;
    let monitors: any[] = all.monitors ?? [];
    if ((all.metadata?.page_count ?? 1) > 1) {
      // Too many to see in one page: fetch the triggered ones on their own so none are missed.
      const triggered = await search(TRIGGERED);
      const seen = new Set(monitors.map((m) => m.id));
      monitors = monitors.concat((triggered.monitors ?? []).filter((m: any) => !seen.has(m.id)));
    }

    const alerting = count("Alert");
    const warn = count("Warn");
    const noData = count("No Data");
    const ok = count("OK");

    // Triggered monitors, plus ones that fired in the last 7 days and are OK again, so a fix can be confirmed.
    const readings: Record<string, Reading> = {};
    for (const m of monitors) {
      const last = ts(m.last_triggered_ts);
      if (STATE[m.status]) readings[`datadog:monitor:${m.id}`] = { type: "issue", lastSeen: last ?? now };
      else if (m.status === "OK" && last && now - last < 7 * DAY) {
        readings[`datadog:monitor:${m.id}`] = { type: "issue", lastSeen: last, resolved: true };
      }
    }
    const firedThisWeek = monitors.filter((m) => {
      const last = ts(m.last_triggered_ts);
      return last && now - last < 7 * DAY;
    }).length;

    const order = ["Alert", "Warn", "No Data"];
    const attention = monitors
      .filter((m) => STATE[m.status])
      .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || (ts(b.last_triggered_ts) ?? 0) - (ts(a.last_triggered_ts) ?? 0))
      .slice(0, 15);
    const firstAlert = attention.find((m) => m.status === "Alert");

    return {
      readings,
      href: `${app}/monitors/manage`,
      metrics: [
        {
          id: "alert",
          label: "Monitors alerting",
          value: fmtInt(alerting),
          sub: firstAlert ? (alerting > 1 ? `${firstAlert.name} and ${alerting - 1} more` : firstAlert.name) : "None",
          tone: alerting ? "bad" : "ok",
          href: `${app}/monitors/manage?q=${encodeURIComponent("status:Alert")}`,
        },
        {
          id: "warn",
          label: "Warn or no data",
          value: fmtInt(warn + noData),
          sub: `${fmtInt(warn)} warn · ${fmtInt(noData)} no data`,
          tone: warn + noData ? "warn" : "ok",
        },
        {
          id: "ok",
          label: "OK",
          value: fmtInt(ok),
          sub: `Of ${plural(total, "monitor")} · ${fmtInt(firedThisWeek)} fired in 7 days`,
          tone: alerting ? "neutral" : "ok",
        },
      ],
      items: attention.map((m) => {
        const s = STATE[m.status];
        const last = ts(m.last_triggered_ts);
        const env = tag(m, "env");
        const service = tag(m, "service");
        return {
          id: `dd-${m.id}`,
          tone: s.tone,
          title: `${s.word}: ${m.name}`,
          detail: [service && `service:${service}`, env && `env:${env}`, last ? `triggered ${ago(last, now)}` : m.type].filter(Boolean).join(" · "),
          at: last ?? now,
          href: `${app}/monitors/${m.id}`,
          kind: s.kind,
          signal: `datadog:monitor:${m.id}`,
          impact: monitorImpact(m.status, env),
        };
      }),
    };
  },

  demo: {
    config: { site: "datadoghq.com", apiKey: "demo", appKey: "demo" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "api.datadoghq.com" || u.pathname !== "/api/v1/monitor/search") throw new Error(`No Datadog demo data for ${u.pathname}`);
      const sec = (t: number) => Math.floor(t / 1000);
      const mon = (id: number, name: string, status: string, service: string, last: number | null, type = "query alert", metric = "trace.http.request.errors") => ({
        id,
        name,
        status,
        type,
        classification: type === "query alert" ? "metric" : type.split(" ")[0],
        query: `avg(last_5m):sum:${metric}{service:${service},env:production} > 0`,
        metrics: [metric],
        tags: [`service:${service}`, "env:production", "team:web"],
        last_triggered_ts: last === null ? null : sec(last),
        org_id: 482113,
        creator: { name: "Priya Shah", handle: "priya@acme.app", email: "priya@acme.app" },
        notifications: [{ handle: "@pagerduty-acme-web", name: "acme-web" }],
        scopes: [`service:${service}`, "env:production"],
        quality_issues: [],
      });
      const all = [
        mon(81524017, "Checkout 5xx rate above 5%", "Alert", "acme-web", now - 110 * MINUTE, "query alert", "trace.http.request.errors"),
        mon(81524033, "Postgres connections above 80%", "Warn", "acme-db", now - 26 * MINUTE, "query alert", "postgresql.percent_usage_connections"),
        mon(81523990, "p95 latency on GET /api/search above 800ms", "OK", "acme-web", now - 3 * DAY - 4 * 3_600_000, "query alert", "trace.http.request.duration"),
        mon(81523871, "Homepage error rate above 2%", "OK", "acme-web", now - 19 * DAY),
        mon(81523872, "API p99 latency above 2s", "OK", "acme-api", now - 12 * DAY, "query alert", "trace.http.request.duration"),
        mon(81523874, "Background job queue depth above 500", "OK", "acme-worker", null, "query alert", "sidekiq.queue.size"),
        mon(81523880, "Host disk usage above 90%", "OK", "acme-web", now - 41 * DAY, "metric alert", "system.disk.in_use"),
        mon(81523881, "Redis memory above 85%", "OK", "acme-cache", null, "metric alert", "redis.mem.used"),
        mon(81523885, "Webhook delivery failures", "OK", "acme-api", now - 9 * DAY, "log alert", "logs"),
        mon(81523886, "Email send errors above 1%", "OK", "acme-worker", null, "log alert", "logs"),
        mon(81523890, "Stripe webhook latency above 10s", "OK", "acme-api", null, "query alert", "trace.http.request.duration"),
        mon(81523891, "Login failure rate above 10%", "OK", "acme-web", now - 27 * DAY),
      ];
      const query = u.searchParams.get("query") ?? "";
      const monitors = query === TRIGGERED ? all.filter((m) => m.status !== "OK") : query ? [] : all;
      const perPage = Number(u.searchParams.get("per_page") ?? 30);
      const byStatus = new Map<string, number>();
      for (const m of monitors) byStatus.set(m.status, (byStatus.get(m.status) ?? 0) + 1);
      return {
        counts: {
          status: [...byStatus].map(([name, count]) => ({ name, count })),
          muted: [{ name: false, count: monitors.length }],
          type: [{ name: "metric", count: monitors.length }],
          tag: [],
        },
        metadata: { page: 0, page_count: Math.max(1, Math.ceil(monitors.length / perPage)), per_page: perPage, total_count: monitors.length },
        monitors: monitors.slice(0, perPage),
      };
    },
  },
};
