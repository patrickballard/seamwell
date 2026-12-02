/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Impact, Reading, Tone } from "../types";
import { HOUR, HttpError, dayIndex, fmtCompact, seg } from "../util";

const API = "https://api.supabase.com/v1";
const DASHBOARD = "https://supabase.com/dashboard/project";

/** The services the health endpoint checks, in the order they're shown. */
const SERVICES = ["db", "auth", "rest", "realtime", "storage"] as const;
const NAME: Record<string, string> = { db: "Database", auth: "Auth", rest: "REST API", realtime: "Realtime", storage: "Storage" };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  ACTIVE_HEALTHY: { label: "Healthy", tone: "ok" },
  ACTIVE_UNHEALTHY: { label: "Unhealthy", tone: "bad" },
  INACTIVE: { label: "Paused", tone: "bad" },
  COMING_UP: { label: "Starting", tone: "info" },
  GOING_DOWN: { label: "Shutting down", tone: "warn" },
  PAUSING: { label: "Pausing", tone: "warn" },
  INIT_FAILED: { label: "Failed to start", tone: "bad" },
  RESTORE_FAILED: { label: "Restore failed", tone: "bad" },
  PAUSE_FAILED: { label: "Pause failed", tone: "bad" },
  REMOVED: { label: "Removed", tone: "bad" },
  RESTORING: { label: "Restoring", tone: "info" },
  UPGRADING: { label: "Upgrading", tone: "info" },
  RESTARTING: { label: "Restarting", tone: "info" },
  RESIZING: { label: "Resizing", tone: "info" },
  RIGHTSIZING: { label: "Resizing", tone: "info" },
  PROMOTING: { label: "Promoting", tone: "info" },
  UNKNOWN: { label: "Unknown", tone: "neutral" },
};

export const HEALTH_SIGNAL = "supabase:health";

/** Usage timestamps are documented as date-time strings; accept epoch seconds, ms or µs too. */
function toMs(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (Number.isNaN(n)) return Date.parse(String(v));
  return n > 1e14 ? n / 1000 : n < 1e11 ? n * 1000 : n;
}

const and = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export const supabase: Connector = {
  id: "supabase",
  label: "Supabase",
  setup:
    "Create an access token under Account → Access Tokens, limited to this project, with Project settings and Usage analytics set to Read only. Avoid a legacy token: it has full access to your account.",
  docsUrl: "https://supabase.com/dashboard/account/tokens",
  fields: [
    { key: "project", label: "Project ref", placeholder: "abcdefghijklmnopqrst", help: "The 20-letter ID in your project's dashboard URL." },
    { key: "token", label: "Access token", secret: true, placeholder: "sbp_…" },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.token}` };
    const base = `${API}/projects/${seg(cfg.project)}`;
    const href = `${DASHBOARD}/${seg(cfg.project)}`;
    const project = await http(base, { headers });
    const status = STATUS[project.status] ?? { label: String(project.status ?? "Unknown"), tone: "neutral" as Tone };
    const active = String(project.status).startsWith("ACTIVE_");

    // Health only answers for a running project. Usage needs its own permission, so it's optional.
    const [health, usage] = await Promise.all([
      active ? (http(`${base}/health?services=${SERVICES.join(",")}`, { headers }) as Promise<any[]>) : Promise.resolve(null),
      http(`${base}/analytics/endpoints/usage.api-counts?interval=7day`, { headers }).catch((e: unknown) => ({ failed: e })),
    ]);

    const checks = (health ?? []).filter((h: any) => (SERVICES as readonly string[]).includes(h.name));
    const down = checks.filter((h: any) => h.status === "UNHEALTHY");
    const starting = checks.filter((h: any) => h.status === "COMING_UP");
    const projectBad = status.tone === "bad";
    const unhealthy = projectBad || down.length > 0;

    // One health check per refresh, so a fix is confirmed by the first healthy reading after it.
    const readings: Record<string, Reading> = {
      [HEALTH_SIGNAL]: { type: "runs", runs: [{ ok: !unhealthy, at: now }], label: `health check of ${project.name}` },
    };

    const items: FetchResult["items"] = [];
    if (unhealthy) {
      const names = down.map((h: any) => NAME[h.name]);
      const dbDown = projectBad || down.some((h: any) => h.name === "db");
      const impact: Impact = { score: WEIGHT.backendDown, reason: dbDown ? "Database down" : names.length === 1 ? `${names[0]} down` : `${names.length} services down` };
      items.push({
        id: `sb-health-${project.ref ?? cfg.project}`,
        tone: "bad",
        title: projectBad
          ? project.status === "INACTIVE"
            ? `${project.name} is paused`
            : `${project.name}: ${status.label.toLowerCase()}`
          : `${and(names)} unhealthy on ${project.name}`,
        detail: projectBad
          ? project.status === "INACTIVE"
            ? "The database and APIs aren't answering. Restore the project from the dashboard."
            : `Supabase reports the project as ${project.status}.`
          : down.map((h: any) => `${NAME[h.name]}: ${h.error || "unhealthy"}`).join(" · "),
        at: now,
        href,
        kind: "supabase.unhealthy",
        signal: HEALTH_SIGNAL,
        impact,
      });
    }

    // API requests per day across REST, Auth, Storage and Realtime.
    const usageRows: any[] = Array.isArray((usage as any)?.result) ? (usage as any).result : [];
    const usageFailed = (usage as any)?.failed ?? ((usage as any)?.error ? new Error(String((usage as any).error)) : null);
    const perDay = new Array(7).fill(0);
    const byKind = { rest: 0, auth: 0, storage: 0, realtime: 0 };
    for (const r of usageRows) {
      const i = dayIndex(toMs(r.timestamp), now, 7);
      if (i < 0) continue;
      const rest = Number(r.total_rest_requests) || 0;
      const auth = Number(r.total_auth_requests) || 0;
      const storage = Number(r.total_storage_requests) || 0;
      const realtime = Number(r.total_realtime_requests) || 0;
      perDay[i] += rest + auth + storage + realtime;
      byKind.rest += rest;
      byKind.auth += auth;
      byKind.storage += storage;
      byKind.realtime += realtime;
    }
    const total = perDay.reduce((a, b) => a + b, 0);
    const forbidden = usageFailed instanceof HttpError && (usageFailed.status === 401 || usageFailed.status === 403);

    const region = project.region ? ` · ${project.region}` : "";
    const pg = project.database?.version ? ` · Postgres ${project.database.version}` : "";

    return {
      readings,
      href,
      metrics: [
        {
          id: "status",
          label: "Project",
          value: status.label,
          sub: `${project.name}${region}${pg}`,
          tone: status.tone,
          href,
        },
        {
          id: "services",
          label: "Services",
          value: health ? `${checks.length - down.length} of ${checks.length} healthy` : "Not checked",
          sub: !health
            ? "Only a running project reports service health"
            : down.length
              ? `${and(down.map((h: any) => NAME[h.name]))} unhealthy`
              : starting.length
                ? `${and(starting.map((h: any) => NAME[h.name]))} starting`
                : checks.map((h: any) => NAME[h.name]).join(", "),
          tone: !health ? "neutral" : down.length ? "bad" : starting.length ? "info" : "ok",
        },
        usageFailed
          ? {
              id: "requests",
              label: "API requests, 7 days",
              value: "Not available",
              sub: forbidden ? "The token needs Usage analytics: Read only" : "Supabase didn't return usage",
              tone: "neutral",
            }
          : {
              id: "requests",
              label: "API requests, 7 days",
              value: fmtCompact(total),
              sub: `${fmtCompact(byKind.rest)} REST · ${fmtCompact(byKind.auth)} Auth · ${fmtCompact(byKind.storage)} Storage`,
              series: perDay,
            },
      ],
      items,
    };
  },

  demo: {
    config: { project: "qzvkhmtrbwxanpdlcfoe", token: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: the app's database and auth backend, healthy throughout.

const REF = "qzvkhmtrbwxanpdlcfoe";

// Deterministic pseudo-random so the demo looks the same on every load.
function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

function demoHttp(url: string, now: number): unknown {
  const base = `${API}/projects/${REF}`;
  const path = url.split("?")[0];
  if (path === base) {
    return {
      id: REF,
      ref: REF,
      organization_id: "vkmhqtzrbwnxpelsdcfa",
      organization_slug: "acme",
      name: "acme-prod",
      region: "us-east-1",
      created_at: new Date(now - 240 * 24 * HOUR).toISOString(),
      status: "ACTIVE_HEALTHY",
      database: { host: `db.${REF}.supabase.co`, version: "15.8.1.054", postgres_engine: "15", release_channel: "ga" },
    };
  }
  if (path === `${base}/health`) {
    const asked = (new URL(url).searchParams.get("services") ?? "").split(",").filter(Boolean);
    const info: Record<string, unknown> = {
      auth: { name: "GoTrue", version: "v2.170.0", description: "GoTrue is a user registration and authentication API" },
      db: { healthy: true, db_connected: true, replication_connected: true, connected_cluster: 1 },
      rest: { db_schema: "public,graphql_public" },
      realtime: { healthy: true, db_connected: true, replication_connected: true, connected_cluster: 1 },
    };
    return asked.map((name) => ({ name, healthy: true, status: "ACTIVE_HEALTHY", ...(info[name] ? { info: info[name] } : {}) }));
  }
  if (path === `${base}/analytics/endpoints/usage.api-counts`) {
    // Hourly buckets for the last 7 days, busier in US daytime.
    const r = rng(7);
    const end = Math.floor(now / HOUR) * HOUR;
    const result = [];
    for (let t = end - 7 * 24 * HOUR + HOUR; t <= end; t += HOUR) {
      const hour = new Date(t).getUTCHours();
      const busy = hour >= 13 || hour < 3 ? 1 : 0.35;
      const rest = Math.round((2600 + r() * 900) * busy);
      result.push({
        timestamp: new Date(t).toISOString(),
        total_rest_requests: rest,
        total_auth_requests: Math.round(rest * (0.11 + r() * 0.03)),
        total_storage_requests: Math.round(rest * (0.05 + r() * 0.02)),
        total_realtime_requests: Math.round(rest * (0.02 + r() * 0.01)),
      });
    }
    return { result };
  }
  throw new Error(`No Supabase demo data for ${url}`);
}
