/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Reading } from "../types";
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt, plural, startOfDayUTC } from "../util";

const API = "https://api.linear.app/graphql";
/** Caps per list. Connections have no total count, so a full page shows as "100+". */
const OPEN_MAX = 50;
const COUNT_MAX = 100;
const ITEMS_MAX = 10;

/** A bug is an issue with a bug-like label, or sitting in a workflow state named like one. */
const BUGGY = /\b(bug|bugs|defect|regression|crash|incident)\b/i;
const PRIORITY: Record<number, string> = { 1: "Urgent", 2: "High" };

// One request. Aliased `issues` connections share the fragment; filters are passed as variables.
const QUERY = `
query SeamwellBoard($open: IssueFilter, $closed: IssueFilter, $started: IssueFilter, $created: IssueFilter) {
  organization { name urlKey }
  open: issues(first: ${OPEN_MAX}, filter: $open, orderBy: createdAt) { nodes { ...Row } pageInfo { hasNextPage } }
  closed: issues(first: ${OPEN_MAX}, filter: $closed, orderBy: updatedAt) { nodes { ...Row } }
  started: issues(first: ${COUNT_MAX}, filter: $started) { nodes { id startedAt } pageInfo { hasNextPage } }
  created: issues(first: ${COUNT_MAX}, filter: $created) { nodes { id createdAt labels(first: 5) { nodes { name } } } pageInfo { hasNextPage } }
}
fragment Row on Issue {
  id identifier title priority url createdAt completedAt canceledAt
  state { name type }
  labels(first: 10) { nodes { name } }
  assignee { name }
  team { key }
}`;

export function isBug(issue: any): boolean {
  return (issue.labels?.nodes ?? []).some((l: any) => BUGGY.test(l.name)) || BUGGY.test(issue.state?.name ?? "");
}

export const linear: Connector = {
  id: "linear",
  label: "Linear",
  setup:
    "Create a personal API key in Settings › Account › Security & access, with only the Read permission. You can also limit it to the team below.",
  docsUrl: "https://linear.app/settings/account/security",
  fields: [
    { key: "key", label: "Personal API key", secret: true, placeholder: "lin_api_…" },
    { key: "team", label: "Team key", optional: true, placeholder: "WEB", help: "Only show this team's issues. Leave empty for the whole workspace." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const teamKey = cfg.team?.trim().toUpperCase();
    const team = teamKey ? { team: { key: { eq: teamKey } } } : {};
    const weekAgo = new Date(now - 7 * DAY).toISOString();
    // Created counts start at a UTC midnight so the total matches the 7-day chart.
    const sixDaysAgo = new Date(startOfDayUTC(now) - 6 * DAY).toISOString();
    const urgentOrHigh = { priority: { lte: 2, neq: 0 } }; // 0 is "No priority", which `lte` would match.
    const res = await http(API, {
      method: "POST",
      // Personal API keys go in the header as-is; "Bearer" is only for OAuth tokens.
      headers: { Authorization: cfg.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: QUERY,
        variables: {
          open: { ...team, ...urgentOrHigh, state: { type: { nin: ["completed", "canceled", "duplicate"] } } },
          closed: { ...team, ...urgentOrHigh, or: [{ completedAt: { gt: weekAgo } }, { canceledAt: { gt: weekAgo } }] },
          started: { ...team, state: { type: { eq: "started" } } },
          created: { ...team, createdAt: { gte: sixDaysAgo } },
        },
      }),
    });
    // GraphQL reports some failures with a 200 and an `errors` list.
    if (res?.errors?.length) throw new Error(`Linear: ${res.errors[0].message}`);
    const d = res.data;
    const org = d.organization;
    const home = teamKey ? `https://linear.app/${org.urlKey}/team/${teamKey}/active` : `https://linear.app/${org.urlKey}`;

    const open: any[] = d.open.nodes;
    const bugs = open.filter(isBug);
    const urgent = bugs.filter((i) => i.priority === 1).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const high = bugs.filter((i) => i.priority === 2);
    const more = d.open.pageInfo.hasNextPage ? "+" : "";

    // Every urgent or high issue Linear returned, open or closed in the last week, so a fix can be
    // confirmed after its item is gone. An open issue "fired" when it was reported.
    const readings: Record<string, Reading> = {};
    for (const i of open) readings[`linear:issue:${i.id}`] = { type: "issue", lastSeen: Date.parse(i.createdAt) };
    for (const i of d.closed.nodes as any[]) {
      if (!i.completedAt && !i.canceledAt) continue;
      readings[`linear:issue:${i.id}`] = { type: "issue", lastSeen: Date.parse(i.completedAt ?? i.canceledAt), resolved: true };
    }

    const items: FetchResult["items"] = urgent.slice(0, ITEMS_MAX).map((i) => {
      const at = Date.parse(i.createdAt);
      return {
        id: `ln-${i.id}`,
        tone: "warn",
        title: i.title,
        detail: `${i.identifier} · ${i.state.name} · opened ${ago(at, now)} · ${i.assignee ? i.assignee.name : "unassigned"}`,
        at,
        href: i.url,
        kind: "linear.urgent-issue",
        signal: `linear:issue:${i.id}`,
        impact: { score: WEIGHT.urgentIssue, reason: PRIORITY[1] },
      };
    });

    const started: any[] = d.started.nodes;
    const startedThisWeek = started.filter((i) => i.startedAt && now - Date.parse(i.startedAt) < 7 * DAY).length;
    const created: any[] = d.created.nodes;
    const createdBugs = created.filter(isBug).length;
    const createdFull = d.created.pageInfo.hasNextPage;

    return {
      readings,
      href: home,
      metrics: [
        {
          id: "bugs",
          label: "Urgent and high bugs",
          value: `${fmtInt(bugs.length)}${more}`,
          sub: `${fmtInt(urgent.length)} urgent · ${fmtInt(high.length)} high`,
          tone: urgent.length ? "warn" : "ok",
          href: home,
        },
        {
          id: "progress",
          label: "In progress",
          value: `${fmtInt(started.length)}${d.started.pageInfo.hasNextPage ? "+" : ""}`,
          sub: `${fmtInt(startedThisWeek)} started in the last 7 days`,
        },
        {
          id: "created",
          label: "Issues created, 7 days",
          value: `${fmtInt(created.length)}${createdFull ? "+" : ""}`,
          sub: `${plural(createdBugs, "bug")}${teamKey ? ` · team ${teamKey}` : ""}`,
          // A capped page would draw a fake trend, so only chart a complete list.
          series: createdFull ? undefined : dailyBuckets(created.map((i) => Date.parse(i.createdAt)), now, 7),
        },
      ],
      items,
    };
  },

  demo: {
    config: { key: "demo", team: "WEB" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: workspace "Acme", team WEB. Support filed WEB-412 about 70 minutes ago, after the pricing
// table refactor broke upgrades. The rest is a normal week: a couple of high bugs being worked on,
// an urgent chore that isn't a bug, and an urgent bug fixed two days ago.

const iso = (t: number) => new Date(t).toISOString();
const uuid = (n: number) => `6f1c${String(n).padStart(4, "0")}-3b2e-4c8a-9d51-0a7e${String(n).padStart(8, "0")}`;
const slug = (s: string) => s.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const STATES = {
  triage: { name: "Triage", type: "triage" },
  todo: { name: "Todo", type: "unstarted" },
  progress: { name: "In Progress", type: "started" },
  review: { name: "In Review", type: "started" },
  done: { name: "Done", type: "completed" },
};

function issue(n: number, title: string, o: { priority: number; state: keyof typeof STATES; labels: string[]; created: number; assignee?: string; completed?: number }) {
  return {
    id: uuid(n),
    identifier: `WEB-${n}`,
    title,
    priority: o.priority,
    url: `https://linear.app/acme/issue/WEB-${n}/${slug(title)}`,
    createdAt: iso(o.created),
    completedAt: o.completed ? iso(o.completed) : null,
    canceledAt: null,
    state: STATES[o.state],
    labels: { nodes: o.labels.map((name) => ({ name })) },
    assignee: o.assignee ? { name: o.assignee } : null,
    team: { key: "WEB" },
  };
}

function demoHttp(url: string, now: number): unknown {
  if (!url.startsWith(API)) throw new Error(`No Linear demo data for ${url}`);
  const open = [
    issue(412, "Customers can't upgrade to Pro: checkout returns an error", { priority: 1, state: "todo", labels: ["Bug", "Billing"], created: now - 70 * MINUTE }),
    issue(410, "Renew the TLS certificate for status.acme.com", { priority: 1, state: "todo", labels: ["Chore"], created: now - 26 * HOUR, assignee: "Priya Nair" }),
    issue(405, "Search results flicker while typing", { priority: 2, state: "todo", labels: ["Bug", "Frontend"], created: now - 2 * DAY - 3 * HOUR }),
    issue(398, "Invoice PDF shows the wrong VAT number for EU customers", { priority: 2, state: "progress", labels: ["Bug", "Billing"], created: now - 3 * DAY - 5 * HOUR, assignee: "Jonas Weber" }),
    issue(377, "Add SSO login for the Team plan", { priority: 2, state: "progress", labels: ["Feature"], created: now - 9 * DAY, assignee: "Sam Rivera" }),
  ];
  const closed = [
    issue(389, "Password reset links expire as soon as they're opened", { priority: 1, state: "done", labels: ["Bug", "Auth"], created: now - 4 * DAY, assignee: "Priya Nair", completed: now - 2 * DAY - 4 * HOUR }),
  ];
  const started = [
    ["398", 2 * DAY + 6 * HOUR],
    ["377", 6 * DAY],
    ["401", 1 * DAY + 2 * HOUR],
    ["403", 20 * HOUR],
    ["366", 11 * DAY],
    ["409", 5 * HOUR],
  ].map(([n, since]) => ({ id: uuid(Number(n)), startedAt: iso(now - Number(since)) }));
  // Issues created in the last 7 days: hours ago, and whether each is a bug.
  const created = (
    [
      [70 / 60, true], [26, false], [51, true], [77, true], [30, false], [44, false], [68, false],
      [95, true], [101, false], [120, false], [124, true], [139, false], [150, false], [155, false],
    ] as [number, boolean][]
  ).map(([h, bug], i) => ({ id: uuid(500 + i), createdAt: iso(now - h * HOUR), labels: { nodes: [{ name: bug ? "Bug" : "Improvement" }] } }));

  return {
    data: {
      organization: { name: "Acme", urlKey: "acme" },
      open: { nodes: open, pageInfo: { hasNextPage: false } },
      closed: { nodes: closed },
      started: { nodes: started, pageInfo: { hasNextPage: false } },
      created: { nodes: created, pageInfo: { hasNextPage: false } },
    },
  };
}
