/* eslint-disable @typescript-eslint/no-explicit-any */
import { dropImpact } from "../impact";
import { arr, expectShape, obj, tuple } from "../shape";
import type { Connector, FetchResult, Reading } from "../types";
import { DAY, baseUrl, fmtCompact, fmtInt, fmtPct, pctChange, seg, startOfDayUTC } from "../util";

const DAYS = 14;

/** One row per day: [day, users, pageviews, key events]. */
const RESULT = obj({ results: arr(tuple("date", "numeric", "numeric", "numeric")) });

// HogQL placeholders ({key_event}) keep the user's event name out of the query string.
const QUERY = `
SELECT toDate(timestamp) AS day,
       count(DISTINCT person_id) AS users,
       countIf(event = '$pageview') AS pageviews,
       countIf(event = {key_event}) AS key_events
FROM events
WHERE timestamp >= now() - INTERVAL ${DAYS} DAY
GROUP BY day
ORDER BY day`;

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

export const posthog: Connector = {
  id: "posthog",
  label: "PostHog",
  setup: "Create a personal API key with the Query: Read scope, limited to this project.",
  docsUrl: "https://us.posthog.com/settings/user-api-keys",
  fields: [
    { key: "project", label: "Project ID", placeholder: "12345" },
    { key: "token", label: "Personal API key", secret: true, placeholder: "phx_…" },
    {
      key: "keyEvent",
      label: "Key event",
      optional: true,
      placeholder: "signed_up",
      help: "An event to watch week over week, such as a signup or purchase.",
    },
    { key: "host", label: "PostHog URL", optional: true, default: "https://us.posthog.com", help: "Use https://eu.posthog.com for EU Cloud." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const host = baseUrl(cfg.host, "https://us.posthog.com");
    const raw = await http(`${host}/api/projects/${seg(cfg.project)}/query/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: { kind: "HogQLQuery", query: QUERY, values: { key_event: cfg.keyEvent ?? "" } },
      }),
    });
    const res = expectShape("PostHog", "query result", raw, RESULT);

    // Fill the 14-day window so missing days count as zero. Index DAYS-1 is today (partial).
    const today = startOfDayUTC(now);
    const users = new Array(DAYS).fill(0);
    const views = new Array(DAYS).fill(0);
    const keys = new Array(DAYS).fill(0);
    for (const [day, u, pv, k] of (res.results ?? []) as [string, number, number, number][]) {
      const i = DAYS - 1 - Math.round((today - Date.parse(`${day}T00:00:00Z`)) / DAY);
      if (i < 0 || i >= DAYS) continue;
      users[i] = Number(u);
      views[i] = Number(pv);
      keys[i] = Number(k);
    }

    // Compare the last 7 complete days with the 6 days before them (scaled to 7), so a half-finished
    // today never looks like a drop. The 14-day window only holds 6 earlier complete days.
    const lastWeek = (a: number[]) => sum(a.slice(DAYS - 8, DAYS - 1));
    const priorWeek = (a: number[]) => sum(a.slice(0, DAYS - 8));
    const yesterdayUsers = users[DAYS - 2];
    const avgUsers = sum(users.slice(DAYS - 8, DAYS - 1)) / 7;
    const viewsChange = pctChange(lastWeek(views), priorWeek(views) * (7 / 6));
    const keyChange = pctChange(lastWeek(keys), priorWeek(keys) * (7 / 6));

    // A sudden break (yesterday against the 7 days before it) shows up long before a weekly total moves.
    const keyYesterday = keys[DAYS - 2];
    const keyBaseline = sum(keys.slice(DAYS - 9, DAYS - 2)) / 7;
    const keyDayChange = pctChange(keyYesterday, keyBaseline);

    const daily = (a: number[], baseline: number): Reading => ({
      type: "daily",
      days: a.slice(0, DAYS - 1).map((count, i) => ({ start: today - (DAYS - 1 - i) * DAY, count })),
      baseline,
      today: a[DAYS - 1],
      dayFraction: Math.max(0.01, (now - today) / DAY),
    });
    const readings: Record<string, Reading> = {
      "posthog:pageviews": daily(views, sum(views.slice(DAYS - 9, DAYS - 2)) / 7),
    };
    if (cfg.keyEvent) readings[`posthog:key:${cfg.keyEvent}`] = daily(keys, keyBaseline);

    const items: FetchResult["items"] = [];
    if (cfg.keyEvent && keyDayChange !== null && keyDayChange <= -40 && keyBaseline >= 5) {
      items.push({
        id: `ph-key-${today}`,
        tone: keyDayChange <= -60 ? "bad" : "warn",
        title: `${cfg.keyEvent} down ${Math.abs(Math.round(keyDayChange))}% yesterday`,
        detail: `${fmtInt(keyYesterday)} yesterday, against a daily average of ${fmtInt(keyBaseline)} the week before`,
        at: now,
        href: `${host}/project/${seg(cfg.project)}`,
        kind: "posthog.key-drop",
        signal: `posthog:key:${cfg.keyEvent}`,
        impact: dropImpact(keyBaseline - keyYesterday, cfg.keyEvent),
      });
    } else if (cfg.keyEvent && keyChange !== null && keyChange <= -25 && priorWeek(keys) >= 10) {
      items.push({
        id: `ph-key-${today}`,
        tone: keyChange <= -40 ? "bad" : "warn",
        title: `${cfg.keyEvent} down ${Math.abs(Math.round(keyChange))}% week over week`,
        detail: `${fmtInt(lastWeek(keys))} in the last 7 days, against ${fmtInt(priorWeek(keys) * (7 / 6))} the week before`,
        at: now,
        href: `${host}/project/${seg(cfg.project)}`,
        kind: "posthog.key-drop",
        signal: `posthog:key:${cfg.keyEvent}`,
        impact: dropImpact(priorWeek(keys) * (7 / 6) - lastWeek(keys), cfg.keyEvent),
      });
    }
    if (viewsChange !== null && viewsChange <= -30 && priorWeek(views) >= 100) {
      items.push({
        id: `ph-views-${today}`,
        tone: "warn",
        title: `Pageviews down ${Math.abs(Math.round(viewsChange))}% week over week`,
        detail: `${fmtCompact(lastWeek(views))} in the last 7 days`,
        at: now,
        href: `${host}/project/${seg(cfg.project)}`,
        kind: "posthog.views-drop",
        signal: "posthog:pageviews",
        // Pageviews aren't conversions: a hundred missing views count like one missing key event.
        impact: { score: Math.max(0, priorWeek(views) * (7 / 6) - lastWeek(views)) / 10, reason: `${fmtCompact(Math.max(0, priorWeek(views) * (7 / 6) - lastWeek(views)))} fewer views` },
      });
    }

    return {
      readings,
      href: `${host}/project/${seg(cfg.project)}`,
      metrics: [
        {
          id: "dau",
          label: "Active users yesterday",
          value: fmtInt(yesterdayUsers),
          sub: `7-day average ${fmtInt(avgUsers)}`,
          series: users.slice(0, DAYS - 1),
        },
        {
          id: "pageviews",
          label: "Pageviews, 7 days",
          value: fmtCompact(lastWeek(views)),
          sub: `${fmtPct(viewsChange)} week over week`,
          tone: viewsChange !== null && viewsChange <= -30 ? "warn" : undefined,
          series: views.slice(0, DAYS - 1),
        },
        ...(cfg.keyEvent
          ? [
              {
                id: "key",
                label: `${cfg.keyEvent}, 7 days`,
                value: fmtInt(lastWeek(keys)),
                sub: `${fmtPct(keyChange)} week over week`,
                tone: (keyChange !== null && keyChange <= -25 ? "warn" : undefined) as "warn" | undefined,
                series: keys.slice(0, DAYS - 1),
              },
            ]
          : []),
      ],
      items,
    };
  },
};
