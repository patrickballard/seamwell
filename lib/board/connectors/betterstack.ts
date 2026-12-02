/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Reading, Tone } from "../types";

/** Who acknowledged: Better Stack sends `{ name, email }` (older responses sent a plain string). */
const who = (v: any): string | undefined =>
  typeof v === "string" ? v || undefined : v && typeof v === "object" ? (v.name || v.email || undefined) : undefined;
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt, seg } from "../util";

const API = "https://uptime.betterstack.com";
const APP = "https://uptime.betterstack.com";
/** Availability is looked up for at most this many monitors, the ones with incidents in the last 30 days. */
const MAX_SLA = 3;

const date = (t: number) => new Date(t).toISOString().slice(0, 10);
const time = (s: unknown): number | undefined => (typeof s === "string" && s ? Date.parse(s) : undefined);
/** "45m", "1h 45m", "3d". */
function span(ms: number) {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(m / (24 * 60))}d`;
}
/** "99.61%", "100%". */
const pct = (p: number) => `${Number(p.toFixed(2))}%`;
/** UI links name the team; "0" opens the token's own team. */
const team = (a: any) => seg(a?.team_id ?? "0");
const monitorOf = (inc: any): string | undefined => inc.relationships?.monitor?.data?.id;

export const betterstack: Connector = {
  id: "betterstack",
  label: "Better Stack",
  setup:
    "Create a team-based token with Incidents selected under Better Stack → API tokens → Team-based tokens. Better Stack tokens can't be limited to read-only; Seamwell only sends GET requests.",
  docsUrl: "https://betterstack.com/docs/uptime/api/getting-started-with-uptime-api/",
  fields: [{ key: "token", label: "Incidents API token", secret: true }],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.token}` };
    const [mres, ires] = await Promise.all([
      http(`${API}/api/v3/monitors?${new URLSearchParams({ per_page: "250" })}`, { headers }),
      // Newest first. Started in the last 30 days, open or resolved.
      http(`${API}/api/v6/incidents?${new URLSearchParams({ from: date(now - 30 * DAY), per_page: "50" })}`, { headers }),
    ]);
    const monitors: any[] = mres.data ?? [];
    const incidents: any[] = ires.data ?? [];
    const byId = new Map(monitors.map((m) => [String(m.id), m]));
    const status = (m: any): string => m.attributes?.status ?? "unknown";
    /** The monitor that raised an incident, when it's one of ours. */
    const raisedBy = (i: any) => byId.get(monitorOf(i) ?? "");

    const down = monitors.filter((m) => status(m) === "down");
    const paused = monitors.filter((m) => status(m) === "paused" || m.attributes?.paused);
    const up = monitors.filter((m) => status(m) === "up");
    const open = incidents.filter((i) => !i.attributes?.resolved_at);
    const week = incidents.filter((i) => now - (time(i.attributes?.started_at) ?? 0) < 7 * DAY);

    // Availability from Better Stack's own SLA figures, only for monitors that had downtime this month.
    const withIncidents = [...new Set(incidents.map(monitorOf).filter((id): id is string => !!id && byId.has(id)))].slice(0, MAX_SLA);
    const sla = await Promise.all(
      withIncidents.map(async (id) => {
        const q = new URLSearchParams({ from: date(now - 30 * DAY), to: date(now) });
        const r = await http(`${API}/api/v3/monitors/${seg(id)}/sla?${q}`, { headers });
        return { id, availability: Number(r.data?.attributes?.availability ?? 100) };
      }),
    );
    const lowest = sla.sort((a, b) => a.availability - b.availability)[0];
    const lowestPct = lowest?.availability ?? 100;

    // Readings. Each monitor's recent incidents as failed checks, recoveries as passing ones, then its latest check.
    const readings: Record<string, Reading> = {};
    for (const m of monitors) {
      const a = m.attributes ?? {};
      const runs: { ok: boolean; at: number }[] = [];
      for (const i of week.filter((i) => monitorOf(i) === String(m.id))) {
        runs.push({ ok: false, at: time(i.attributes.started_at)! });
        const resolved = time(i.attributes.resolved_at);
        if (resolved) runs.push({ ok: true, at: resolved });
      }
      const checked = time(a.last_checked_at);
      if (checked && status(m) !== "paused") runs.push({ ok: status(m) !== "down", at: checked });
      runs.sort((x, y) => x.at - y.at);
      readings[`betterstack:monitor:${m.id}`] = { type: "runs", runs, label: `check of ${a.pronounceable_name ?? a.url}` };
    }
    // Incidents, open or resolved this week. Only ones no down monitor covers become items (below).
    for (const i of incidents) {
      const started = time(i.attributes?.started_at) ?? now;
      if (i.attributes?.resolved_at && now - started >= 7 * DAY) continue;
      readings[`betterstack:incident:${i.id}`] = { type: "issue", lastSeen: started, resolved: !!i.attributes?.resolved_at };
    }

    const items: FetchResult["items"] = [];
    // A down monitor is one item, even with an open incident: the monitor is what a fix is checked against.
    for (const m of down.slice(0, 10)) {
      const a = m.attributes ?? {};
      const inc = open.find((i) => monitorOf(i) === String(m.id));
      const since = time(inc?.attributes?.started_at) ?? time(a.updated_at) ?? now;
      const ack = who(inc?.attributes?.acknowledged_by);
      items.push({
        id: `bs-${m.id}`,
        tone: "bad",
        title: `${a.pronounceable_name ?? a.url} is down`,
        detail: [inc?.attributes?.cause, a.url, `since ${ago(since, now)}`, ack && `acknowledged by ${ack}`].filter(Boolean).join(" · "),
        at: since,
        href: inc ? `${APP}/team/${team(inc.attributes)}/incidents/${seg(inc.id)}` : `${APP}/team/${team(a)}/monitors/${seg(m.id)}`,
        kind: "betterstack.monitor-down",
        signal: `betterstack:monitor:${m.id}`,
        impact: { score: WEIGHT.monitorDown, reason: `Down ${span(now - since)}` },
      });
    }
    // Open incidents that no down monitor already covers.
    for (const i of open.slice(0, 10)) {
      const m = raisedBy(i);
      // Covered by its monitor's item, or the monitor has recovered and the incident is closing on its own.
      if (m && (status(m) === "down" || i.attributes?.status === "Validating")) continue;
      const a = i.attributes ?? {};
      const started = time(a.started_at) ?? now;
      const acknowledged = !!a.acknowledged_at;
      items.push({
        id: `bs-inc-${i.id}`,
        tone: acknowledged ? "warn" : "bad",
        title: `Incident: ${a.name ?? a.cause ?? `#${i.id}`}`,
        detail: [a.cause, acknowledged ? `acknowledged by ${who(a.acknowledged_by) ?? "someone"}` : "not acknowledged", `started ${ago(started, now)}`]
          .filter(Boolean)
          .join(" · "),
        at: started,
        href: `${APP}/team/${team(a)}/incidents/${seg(i.id)}`,
        kind: "betterstack.incident",
        signal: `betterstack:incident:${i.id}`,
        impact: acknowledged ? { score: WEIGHT.incident / 4, reason: "Acknowledged" } : { score: WEIGHT.incident, reason: "Not acknowledged" },
      });
    }

    const anyTeam = monitors[0]?.attributes ?? incidents[0]?.attributes;
    const lowestName = lowest ? byId.get(lowest.id)?.attributes?.pronounceable_name : undefined;
    const availTone: Tone = lowestPct < 99 ? "bad" : lowestPct < 99.9 ? "warn" : "ok";
    return {
      readings,
      href: `${APP}/team/${team(anyTeam)}/monitors`,
      metrics: [
        {
          id: "monitors",
          label: "Monitors",
          value: !monitors.length ? "None" : down.length ? `${fmtInt(down.length)} down` : "All up",
          sub: `${fmtInt(up.length)} up · ${fmtInt(paused.length)} paused`,
          tone: down.length ? "bad" : monitors.length ? "ok" : "neutral",
        },
        {
          id: "incidents",
          label: "Incidents, 7 days",
          value: fmtInt(week.length),
          sub: open.length ? `${fmtInt(open.length)} open` : "None open",
          tone: open.length ? "bad" : "ok",
          series: dailyBuckets(
            week.map((i) => time(i.attributes.started_at)!),
            now,
            7,
          ),
        },
        {
          id: "availability",
          label: "Availability, 30 days",
          value: monitors.length ? pct(lowestPct) : "—",
          sub: lowest && lowestPct < 100 ? `Lowest: ${lowestName ?? lowest.id}` : "Every monitor",
          tone: monitors.length ? availTone : "neutral",
        },
      ],
      items,
    };
  },

  demo: {
    config: { token: "demo" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "uptime.betterstack.com") throw new Error(`No Better Stack demo data for ${u.host}`);
      const iso = (t: number) => new Date(t).toISOString();
      const monitor = (id: string, name: string, url: string, type: string, status: string, extra: Record<string, unknown> = {}) => ({
        id,
        type: "monitor",
        attributes: {
          url,
          pronounceable_name: name,
          monitor_type: type,
          monitor_group_id: null,
          paused: status === "paused",
          check_frequency: 60,
          request_timeout: 15,
          confirmation_period: 0,
          required_keyword: null,
          http_method: "get",
          regions: ["us", "eu"],
          status,
          last_checked_at: status === "paused" ? iso(now - 12 * DAY) : iso(now - 40_000),
          paused_at: status === "paused" ? iso(now - 12 * DAY) : null,
          created_at: iso(now - 210 * DAY),
          updated_at: iso(now - 105 * MINUTE),
          team_id: "t48211",
          team_name: "Acme",
          ...extra,
        },
        relationships: {},
      });
      const monitors = [
        monitor("2154301", "acme.app homepage", "https://acme.app", "status", "up"),
        monitor("2154302", "POST /api/checkout", "https://acme.app/api/checkout", "keyword", "down", {
          http_method: "post",
          required_keyword: '"sessionId"',
          request_body: '{"plan":"pro","quantity":1,"dryRun":true}',
          check_frequency: 30,
        }),
        monitor("2154303", "API health", "https://api.acme.app/health", "expected_status_code", "up"),
        monitor("2154304", "Docs", "https://docs.acme.app", "status", "up"),
        monitor("2154305", "staging.acme.app", "https://staging.acme.app", "status", "paused"),
      ];
      const incident = (id: string, mid: string, name: string, cause: string, started: number, minutes: number | null, ackBy?: string) => ({
        id,
        type: "incident",
        attributes: {
          name,
          cause,
          status: minutes === null ? (ackBy ? "Acknowledged" : "Started") : "Resolved",
          shared: false,
          url: monitors.find((m) => m.id === mid)?.attributes.url ?? null,
          http_method: mid === "2154302" ? "post" : "get",
          regions: ["us", "eu"],
          started_at: iso(started),
          acknowledged_at: ackBy ? iso(started + 6 * MINUTE) : null,
          acknowledged_by: ackBy ?? null,
          resolved_at: minutes === null ? null : iso(started + minutes * MINUTE),
          resolved_by: minutes === null ? null : "Better Stack",
          call: false,
          sms: false,
          email: true,
          push: true,
          critical_alert: false,
          team_id: "t48211",
          team_name: "Acme",
        },
        relationships: { monitor: { data: { id: mid, type: "monitor" } } },
      });
      const incidents = [
        incident("31877201", "2154302", "POST /api/checkout", "Status 500", now - 105 * MINUTE, null),
        incident("31876944", "2154302", "POST /api/checkout", "Timeout (no headers received)", now - 4 * DAY - 3 * HOUR, 38),
        incident("31876540", "2154303", "API health", "Status 502", now - 6 * DAY - 9 * HOUR, 7),
        incident("31870012", "2154302", "POST /api/checkout", "Status 503", now - 18 * DAY - 2 * HOUR, 30),
      ];
      const page = (data: unknown[], path: string) => ({
        data,
        pagination: { first: `${API}${path}?page=1`, last: `${API}${path}?page=1`, prev: null, next: null, total_count: data.length },
      });

      if (u.pathname === "/api/v3/monitors") return page(monitors, u.pathname);
      if (u.pathname === "/api/v6/incidents") {
        const from = Date.parse(u.searchParams.get("from") ?? "1970-01-01");
        return page(incidents.filter((i) => Date.parse(i.attributes.started_at) >= from), u.pathname);
      }
      const sla = u.pathname.match(/^\/api\/v3\/monitors\/(\d+)\/sla$/);
      if (sla) {
        const from = Date.parse(u.searchParams.get("from")!);
        const to = Math.min(now, Date.parse(u.searchParams.get("to")!) + DAY);
        const mine = incidents.filter((i) => i.relationships.monitor.data.id === sla[1]);
        const durations = mine.map((i) => {
          const s = Math.max(from, Date.parse(i.attributes.started_at));
          const e = Math.min(to, i.attributes.resolved_at ? Date.parse(i.attributes.resolved_at) : to);
          return Math.max(0, Math.round((e - s) / 1000));
        });
        const downtime = durations.reduce((a, b) => a + b, 0);
        return {
          data: {
            id: sla[1],
            type: "monitor_sla",
            attributes: {
              availability: Number((100 * (1 - downtime / ((to - from) / 1000))).toFixed(4)),
              total_downtime: downtime,
              number_of_incidents: mine.length,
              longest_incident: Math.max(0, ...durations),
              average_incident: durations.length ? Math.round(downtime / durations.length) : 0,
            },
          },
        };
      }
      throw new Error(`No Better Stack demo data for ${u.pathname}`);
    },
  },
};
