/* eslint-disable @typescript-eslint/no-explicit-any */
import { SENTRY_BURST, sentryImpact } from "../impact";
import { arr, either, expectShape, obj, opt } from "../shape";
import type { CodeRef, Connector, FetchResult, ItemKind, Reading } from "../types";
import { DAY, HOUR, baseUrl, fmtCompact, fmtInt, plural, seg } from "../util";

/** The fields of an issue Seamwell reads. */
const ISSUES = arr(
  obj({
    id: either("string", "number"),
    // The organization issues endpoint may leave these out or null (Sentry's API description).
    title: opt("string"),
    firstSeen: opt("date"),
    lastSeen: opt("date"),
    count: opt("numeric"),
    userCount: opt("numeric"),
    substatus: opt("string"),
    level: opt("string"),
  }),
);

/**
 * When the current run of events started: the first hour of the latest unbroken stretch with events
 * in the 24-hour stats, or the first event if that's more recent. Undefined without stats.
 */
function burstStart(i: any, now: number): number | undefined {
  const first = Date.parse(i.firstSeen);
  const pts: [number, number][] | undefined = i.stats?.["24h"];
  if (!pts?.length) return now - first < DAY ? first : undefined;
  const sorted = [...pts].sort((a, b) => a[0] - b[0]);
  let start: number | undefined;
  for (let k = sorted.length - 1; k >= 0; k--) {
    if (!(sorted[k][1] > 0)) break;
    start = sorted[k][0] * 1000;
  }
  if (start === undefined) return undefined;
  return Number.isFinite(first) && first > start ? first : start;
}

/** The culprit and, for errors, the top in-app frame (Sentry puts it in the issue's metadata). */
function codeRef(i: any): CodeRef | undefined {
  const ref: CodeRef = {};
  if (typeof i.culprit === "string" && i.culprit.trim()) ref.culprit = i.culprit.trim();
  if (typeof i.metadata?.filename === "string" && i.metadata.filename) ref.file = i.metadata.filename;
  if (typeof i.metadata?.function === "string" && i.metadata.function) ref.fn = i.metadata.function;
  return Object.keys(ref).length ? ref : undefined;
}

export const sentry: Connector = {
  id: "sentry",
  label: "Sentry",
  setup:
    "Create a personal or organization auth token with the read scopes org:read, project:read and event:read.",
  docsUrl: "https://sentry.io/settings/account/api/auth-tokens/",
  fields: [
    { key: "org", label: "Organization slug", placeholder: "acme" },
    { key: "project", label: "Project slug", placeholder: "web" },
    { key: "token", label: "Auth token", secret: true, placeholder: "sntrys_…" },
    {
      key: "host",
      label: "Sentry URL",
      optional: true,
      default: "https://sentry.io",
      help: "Change for EU (https://de.sentry.io) or self-hosted.",
    },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const host = baseUrl(cfg.host, "https://sentry.io");
    // The organization issues endpoint, filtered to the project: the per-project one is deprecated.
    // There, statsPeriod is the time window (issues seen in the last 14 days) and groupStatsPeriod
    // asks for the hourly counts of the last day.
    const q = new URLSearchParams({ project: cfg.project, query: "is:unresolved", statsPeriod: "14d", groupStatsPeriod: "24h", sort: "date", limit: "100" });
    const listed: any[] = expectShape(
      "Sentry",
      "issues list",
      await http(`${host}/api/0/organizations/${seg(cfg.org)}/issues/?${q}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
      }),
      ISSUES,
    );
    // An issue with no event times can't be placed on the board; a missing title gets a stand-in.
    const issues = listed
      .filter((i) => i.lastSeen || i.firstSeen)
      .map((i) => ({ ...i, title: i.title || "Untitled issue", lastSeen: i.lastSeen ?? i.firstSeen, firstSeen: i.firstSeen ?? i.lastSeen }));

    // Hourly event counts for the last 24h, summed across issues, when Sentry includes stats.
    const hourly = new Array(24).fill(0);
    let haveStats = false;
    for (const i of issues) {
      const pts: [number, number][] | undefined = i.stats?.["24h"];
      if (!pts) continue;
      haveStats = true;
      for (const [ts, n] of pts) {
        const idx = 23 - Math.floor((now - ts * 1000) / HOUR);
        if (idx >= 0 && idx < 24) hourly[idx] += n;
      }
    }
    const events24h = hourly.reduce((a, b) => a + b, 0);

    const isNew = (i: any) => i.substatus === "new" || now - Date.parse(i.firstSeen) < DAY;
    /** Events in the hourly buckets that started in the last two hours. */
    const recent = (i: any) =>
      ((i.stats?.["24h"] ?? []) as [number, number][]).reduce((n, [ts, c]) => (now - ts * 1000 < 2 * HOUR ? n + (Number(c) || 0) : n), 0);
    const firing = (i: any) => recent(i) >= SENTRY_BURST;
    const isRegressed = (i: any) => i.substatus === "regressed";
    const isEscalating = (i: any) => i.substatus === "escalating";
    const newCount = issues.filter(isNew).length;
    const regressed = issues.filter(isRegressed).length;

    const attention = issues
      .filter((i) => isNew(i) || isRegressed(i) || isEscalating(i) || i.level === "fatal")
      .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
      .slice(0, 15);

    // When each unresolved issue last had an event. An issue that drops out of this list was resolved.
    const readings: Record<string, Reading> = {};
    for (const i of issues) readings[`sentry:${i.id}`] = { type: "issue", lastSeen: Date.parse(i.lastSeen) };

    return {
      readings,
      href: `${host}/organizations/${seg(cfg.org)}/issues/`,
      metrics: [
        {
          id: "unresolved",
          label: "Unresolved issues",
          value: issues.length >= 100 ? "100+" : fmtInt(issues.length),
          sub: `${newCount} new in 24h`,
          tone: regressed ? "bad" : newCount ? "warn" : "ok",
        },
        {
          id: "regressed",
          label: "Regressions",
          value: fmtInt(regressed),
          sub: regressed ? "Came back after being resolved" : "None",
          tone: regressed ? "bad" : "ok",
        },
        {
          id: "events",
          label: "Events, 24 hours",
          value: haveStats ? fmtCompact(events24h) : "—",
          sub: haveStats ? "Across unresolved issues" : "Sentry didn't return stats",
          series: haveStats ? hourly : undefined,
        },
      ],
      items: attention.map((i) => {
        const kind = isRegressed(i) ? "Regressed" : isEscalating(i) ? "Escalating" : isNew(i) ? "New" : "Fatal";
        // A new fatal is its own kind: it's drafted like a regression.
        const itemKind: ItemKind = isRegressed(i)
          ? "sentry.regressed"
          : i.level === "fatal"
            ? "sentry.fatal"
            : isEscalating(i)
              ? "sentry.escalating"
              : "sentry.new";
        return {
          id: `se-${i.id}`,
          tone: isRegressed(i) || isEscalating(i) || i.level === "fatal" || firing(i) ? "bad" : "warn",
          title: `${kind}: ${i.title}`,
          detail: `${i.shortId}${i.culprit ? ` · ${i.culprit}` : ""} · ${plural(Number(i.count) || 0, "event")} · ${plural(Number(i.userCount) || 0, "user")}`,
          at: Date.parse(i.lastSeen),
          since: burstStart(i, now),
          where: codeRef(i),
          href: i.permalink,
          kind: itemKind,
          signal: `sentry:${i.id}`,
          impact: sentryImpact(Number(i.userCount) || 0, Number(i.count) || 0, recent(i)),
        };
      }),
    };
  },
};
