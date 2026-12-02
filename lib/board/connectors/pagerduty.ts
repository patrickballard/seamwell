/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Impact, Reading } from "../types";
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt } from "../util";

const API = "https://api.pagerduty.com";
const LIMIT = 100;

const time = (s: unknown): number | undefined => (typeof s === "string" && s ? Date.parse(s) : undefined);
const created = (i: any): number => time(i.created_at) ?? 0;
const STATUS: Record<string, string> = { triggered: "Triggered", acknowledged: "Acknowledged", resolved: "Resolved" };
const assignees = (i: any): string[] => (i.assignments ?? []).map((a: any) => a.assignee?.summary).filter(Boolean);
/** Service IDs from a comma- or space-separated list. */
const ids = (raw: string | undefined) => (raw ?? "").split(/[\s,]+/).filter(Boolean);

function incidentImpact(i: any): Impact {
  return i.urgency === "high" ? { score: WEIGHT.incident, reason: "High urgency" } : { score: WEIGHT.incident / 10, reason: "Low urgency" };
}

export const pagerduty: Connector = {
  id: "pagerduty",
  label: "PagerDuty",
  setup:
    "Create a general access API key under Integrations → Developer Tools → API Access Keys with Read-only API Key checked. Only admins and the account owner can create one.",
  docsUrl: "https://docs.pagerduty.com/account-admin/api-access-keys",
  fields: [
    { key: "token", label: "Read-only API key", secret: true },
    {
      key: "services",
      label: "Service IDs",
      optional: true,
      placeholder: "PABC123, PDEF456",
      help: "Only show incidents on these services. Leave empty for every service the key can see.",
    },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Token token=${cfg.token}`, Accept: "application/vnd.pagerduty+json;version=2" };
    const query = (statuses: string[], extra: Record<string, string>) => {
      const q = new URLSearchParams({ limit: String(LIMIT), ...extra });
      for (const s of statuses) q.append("statuses[]", s);
      for (const id of ids(cfg.services)) q.append("service_ids[]", id);
      return `${API}/incidents?${q}`;
    };
    const [openRes, resolvedRes, oncallRes] = await Promise.all([
      // Open incidents however old they are; resolved ones only from the last 7 days.
      http(query(["triggered", "acknowledged"], { date_range: "all" }), { headers }),
      http(query(["resolved"], { since: new Date(now - 7 * DAY).toISOString(), until: new Date(now).toISOString() }), { headers }),
      http(`${API}/oncalls?${new URLSearchParams({ earliest: "true", limit: String(LIMIT) })}`, { headers }),
    ]);
    const open: any[] = openRes.incidents ?? [];
    const resolved: any[] = resolvedRes.incidents ?? [];
    const triggered = open.filter((i) => i.status === "triggered");
    const high = open.filter((i) => i.urgency === "high");

    // Whoever is first in line on each escalation policy right now.
    const first: any[] = (oncallRes.oncalls ?? []).filter((o: any) => o.escalation_level === 1 && o.user);
    const people = [...new Map(first.map((o) => [o.user.id, o.user])).values()];
    const policies = [...new Set(first.map((o) => o.escalation_policy?.summary).filter(Boolean))];

    const readings: Record<string, Reading> = {};
    for (const i of resolved) readings[`pagerduty:incident:${i.id}`] = { type: "issue", lastSeen: created(i), resolved: true };
    for (const i of open) readings[`pagerduty:incident:${i.id}`] = { type: "issue", lastSeen: created(i) };

    const week = [...open, ...resolved].filter((i) => now - created(i) < 7 * DAY);
    const attention = [...open]
      .sort(
        (a, b) =>
          (a.urgency === "high" ? 0 : 1) - (b.urgency === "high" ? 0 : 1) ||
          (a.status === "triggered" ? 0 : 1) - (b.status === "triggered" ? 0 : 1) ||
          created(b) - created(a),
      )
      .slice(0, 15);

    return {
      readings,
      href: open[0]?.html_url?.replace(/\/incidents\/.*$/, "/incidents") ?? resolved[0]?.html_url?.replace(/\/incidents\/.*$/, "/incidents"),
      metrics: [
        {
          id: "open",
          label: "Open incidents",
          value: open.length >= LIMIT && openRes.more ? `${LIMIT}+` : fmtInt(open.length),
          sub: open.length ? `${fmtInt(triggered.length)} triggered · ${fmtInt(open.length - triggered.length)} acknowledged` : "None",
          tone: high.length ? "bad" : open.length ? "warn" : "ok",
        },
        {
          id: "oncall",
          label: "On call now",
          value: people.length ? people[0].summary + (people.length > 1 ? ` +${people.length - 1}` : "") : "Nobody",
          sub: policies.length ? policies.slice(0, 2).join(", ") + (policies.length > 2 ? ` and ${policies.length - 2} more` : "") : "No escalation policy has anyone at level 1",
          tone: people.length ? "neutral" : "warn",
          href: people[0]?.html_url,
        },
        {
          id: "week",
          label: "Incidents, 7 days",
          value: fmtInt(week.length),
          sub: `${fmtInt(resolved.length)} resolved`,
          series: dailyBuckets(week.map(created), now, 7),
        },
      ],
      items: attention.map((i) => {
        const at = created(i);
        const who = assignees(i);
        return {
          id: `pd-${i.id}`,
          tone: i.urgency === "high" ? "bad" : "warn",
          title: i.title ?? i.summary,
          detail: [
            `#${i.incident_number}`,
            `${STATUS[i.status] ?? i.status} ${ago(at, now)}`,
            i.service?.summary,
            who.length ? `assigned to ${who.join(", ")}` : "unassigned",
          ]
            .filter(Boolean)
            .join(" · "),
          at,
          href: i.html_url,
          kind: "pagerduty.incident",
          signal: `pagerduty:incident:${i.id}`,
          impact: incidentImpact(i),
        };
      }),
    };
  },

  demo: {
    config: { token: "demo" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "api.pagerduty.com") throw new Error(`No PagerDuty demo data for ${u.host}`);
      const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
      const ref = (type: string, id: string, summary: string, path: string) => ({
        id,
        type,
        summary,
        self: `${API}/${path}/${id}`,
        html_url: `https://acme.pagerduty.com/${path === "users" ? "users" : path === "services" ? "service-directory" : path}/${id}`,
      });
      const priya = ref("user_reference", "PRS4H7Q", "Priya Shah", "users");
      const marcus = ref("user_reference", "PML92KD", "Marcus Lee", "users");
      const web = ref("service_reference", "PWEB7X2", "acme-web", "services");
      const api = ref("service_reference", "PAPI3M9", "acme-api", "services");
      const policy = ref("escalation_policy_reference", "PEP5WEB", "acme-web on-call", "escalation_policies");
      const incident = (id: string, n: number, title: string, service: any, at: number, status: string, urgency: string, resolvedAfter?: number) => {
        const resolvedAt = resolvedAfter === undefined ? null : at + resolvedAfter;
        return {
          id,
          type: "incident",
          summary: `[#${n}] ${title}`,
          self: `${API}/incidents/${id}`,
          html_url: `https://acme.pagerduty.com/incidents/${id}`,
          incident_number: n,
          title,
          created_at: iso(at),
          updated_at: iso(resolvedAt ?? at),
          status,
          incident_key: `dd-${id.toLowerCase()}`,
          service,
          assignments: status === "resolved" ? [] : [{ at: iso(at), assignee: priya }],
          acknowledgements: [],
          last_status_change_at: iso(resolvedAt ?? at),
          last_status_change_by: status === "resolved" ? priya : service,
          first_trigger_log_entry: ref("trigger_log_entry_reference", `R${id.slice(1)}`, "Triggered through the API.", "log_entries"),
          escalation_policy: policy,
          teams: [],
          urgency,
          priority: urgency === "high" ? { id: "P1PRIO", type: "priority", summary: "P1" } : null,
          resolve_reason: null,
          alert_counts: { all: 1, triggered: status === "resolved" ? 0 : 1, resolved: status === "resolved" ? 1 : 0 },
          incident_type: { name: "incident_default" },
          resolved_at: resolvedAt === null ? null : iso(resolvedAt),
        };
      };
      const all = [
        incident("Q2X8K4M1ZP7R3A", 1471, "[Datadog] Checkout 5xx rate above 5% on acme-web", web, now - 108 * MINUTE, "triggered", "high"),
        incident("Q1M7D3RT0XW9BV", 1469, "[Better Stack] POST /api/checkout is down", web, now - 4 * DAY - 3 * HOUR, "resolved", "high", 38 * MINUTE),
        incident("Q0Z4HN6PK2SJ8C", 1468, "[Datadog] p95 latency on GET /api/search above 800ms on acme-web", web, now - 3 * DAY - 4 * HOUR, "resolved", "low", 22 * MINUTE),
        incident("Q3B6YF1LQ8EV5N", 1466, "[Better Stack] API health is down", api, now - 6 * DAY - 9 * HOUR, "resolved", "high", 7 * MINUTE),
      ];

      const page = (key: string, rows: unknown[]) => ({ [key]: rows, limit: Number(u.searchParams.get("limit") ?? 25), offset: 0, more: false, total: null });
      if (u.pathname === "/incidents") {
        const statuses = u.searchParams.getAll("statuses[]");
        const services = u.searchParams.getAll("service_ids[]");
        const since = Date.parse(u.searchParams.get("since") ?? "") || -Infinity;
        const until = Date.parse(u.searchParams.get("until") ?? "") || Infinity;
        const anyDate = u.searchParams.get("date_range") === "all";
        return page(
          "incidents",
          all.filter(
            (i) =>
              (!statuses.length || statuses.includes(i.status)) &&
              (!services.length || services.includes(i.service.id)) &&
              (anyDate || (Date.parse(i.created_at) >= since && Date.parse(i.created_at) <= until)),
          ),
        );
      }
      if (u.pathname === "/oncalls") {
        const shift = (user: any, level: number) => ({
          escalation_policy: policy,
          escalation_level: level,
          schedule: level === 1 ? ref("schedule_reference", "PSCH1WB", "Web primary", "schedules") : null,
          user,
          start: iso(now - 2 * DAY - 6 * HOUR),
          end: iso(now + 4 * DAY + 18 * HOUR),
        });
        return page("oncalls", [shift(priya, 1), shift(marcus, 2)]);
      }
      throw new Error(`No PagerDuty demo data for ${u.pathname}`);
    },
  },
};
