/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT } from "../impact";
import type { Connector, FetchResult, Impact, Reading } from "../types";
import { DAY, baseUrl, fmtCompact, fmtInt, fmtPct, pctChange, seg, startOfDayUTC } from "../util";

/** Complete days fetched before today: the last 7 and the 7 before them. */
const DAYS = 14;

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The site's UTC offset in ms, read from the resolved date range Plausible echoes back ("…T23:59:59-05:00"). The end is nearest today, in case of a daylight saving change. */
function siteOffset(res: any): number {
  const range = res?.query?.date_range;
  const m = /([+-])(\d\d):?(\d\d)$/.exec(String(Array.isArray(range) ? range[range.length - 1] : ""));
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000;
}

/**
 * Visitors aren't conversions: a missing visitor counts as a fiftieth of a missing key event,
 * roughly a 2% sign-up rate.
 */
function visitorsImpact(missing: number): Impact {
  const n = Math.max(0, Math.round(missing));
  return { score: (n * WEIGHT.missingConversion) / 50, reason: `${fmtInt(n)} fewer visitors` };
}

export const plausible: Connector = {
  id: "plausible",
  label: "Plausible",
  setup:
    "In Plausible, open Account settings › API Keys, choose New API Key and pick Stats API. Stats API keys are read-only and only see the team that was selected when you made it.",
  docsUrl: "https://plausible.io/settings/api-keys",
  fields: [
    { key: "site", label: "Site domain", placeholder: "example.com", help: "The domain exactly as it's added in Plausible." },
    { key: "key", label: "Stats API key", secret: true },
    { key: "host", label: "Plausible URL", optional: true, default: "https://plausible.io", help: "Only for self-hosted Plausible." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const host = baseUrl(cfg.host, "https://plausible.io");
    const site = (cfg.site ?? "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!site) throw new Error("Add the site's domain as it appears in Plausible.");

    // Days are in the site's reporting timezone, which may be ahead of or behind UTC, so the range
    // runs from a day early to a day late. Plausible accepts ranges that end in the future.
    const res = await http(`${host}/api/v2/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        site_id: site,
        metrics: ["visitors", "visits", "pageviews", "bounce_rate"],
        date_range: [isoDate(now - (DAYS + 1) * DAY), isoDate(now + DAY)],
        dimensions: ["time:day"],
      }),
    });

    // Index DAYS is today in the site's timezone (partial); empty days are missing from the results.
    const offset = siteOffset(res);
    const siteToday = startOfDayUTC(now + offset);
    const visitors = new Array(DAYS + 1).fill(0);
    const visits = new Array(DAYS + 1).fill(0);
    const views = new Array(DAYS + 1).fill(0);
    const bounce = new Array(DAYS + 1).fill(0);
    for (const row of (res.results ?? []) as { dimensions: string[]; metrics: (number | null)[] }[]) {
      const i = DAYS - Math.round((siteToday - Date.parse(`${row.dimensions[0]}T00:00:00Z`)) / DAY);
      if (i < 0 || i > DAYS) continue;
      [visitors[i], visits[i], views[i], bounce[i]] = row.metrics.map((v) => Number(v ?? 0));
    }
    const today = visitors[DAYS];
    const dayFraction = Math.max(0.01, (now + offset - siteToday) / DAY);
    const last7 = (a: number[]) => a.slice(DAYS - 7, DAYS);
    const prior7 = (a: number[]) => a.slice(0, DAYS - 7);

    // Today so far against the usual by this hour, and yesterday against the week before it. Each
    // also has to be down against the same weekday a week earlier, so a quiet Sunday isn't a drop.
    const usual = sum(last7(visitors)) / 7;
    const expected = usual * dayFraction;
    const todayChange = pctChange(today, expected);
    const todayVsWeek = pctChange(today, visitors[DAYS - 7] * dayFraction);
    const yesterday = visitors[DAYS - 1];
    const baseline = sum(visitors.slice(DAYS - 8, DAYS - 1)) / 7;
    const yChange = pctChange(yesterday, baseline);
    const yVsWeek = pctChange(yesterday, visitors[DAYS - 8]);

    const href = `${host}/${seg(site)}`;
    const items: FetchResult["items"] = [];
    const down = (p: number | null) => p !== null && p <= -60;
    if (dayFraction >= 0.25 && expected >= 20 && down(todayChange) && down(todayVsWeek)) {
      items.push({
        id: `pl-visitors-${siteToday}`,
        tone: "bad",
        title: `Visitors down ${Math.abs(Math.round(todayChange!))}% today`,
        detail: `${fmtInt(today)} so far, against about ${fmtInt(expected)} by this time on a usual day`,
        at: now,
        href,
        kind: "plausible.visitors-drop",
        signal: "plausible:visitors",
        impact: visitorsImpact(expected - today),
      });
    } else if (baseline >= 20 && yChange !== null && yChange <= -40 && yVsWeek !== null && yVsWeek <= -40) {
      items.push({
        id: `pl-visitors-${siteToday - DAY}`,
        tone: yChange <= -60 ? "bad" : "warn",
        title: `Visitors down ${Math.abs(Math.round(yChange))}% yesterday`,
        detail: `${fmtInt(yesterday)} yesterday, against a daily average of ${fmtInt(baseline)} the week before`,
        at: now,
        href,
        kind: "plausible.visitors-drop",
        signal: "plausible:visitors",
        impact: visitorsImpact(baseline - yesterday),
      });
    }

    const readings: Record<string, Reading> = {
      "plausible:visitors": {
        type: "daily",
        days: visitors.slice(0, DAYS).map((count, i) => ({ start: siteToday - offset - (DAYS - i) * DAY, count })),
        baseline,
        today,
        dayFraction,
      },
    };

    // Bounce rate over a week is bounces over visits, so weight each day by its visits.
    const bounceRate = (idx: number[]) => {
      const v = sum(idx.map((i) => visits[i]));
      return v ? sum(idx.map((i) => bounce[i] * visits[i])) / v : null;
    };
    const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);
    const bounceNow = bounceRate(range(DAYS - 7, DAYS));
    const bounceBefore = bounceRate(range(0, DAYS - 7));
    const viewsChange = pctChange(sum(last7(views)), sum(prior7(views)));

    return {
      readings,
      href,
      metrics: [
        {
          id: "visitors",
          label: "Visitors today",
          value: fmtInt(today),
          sub: usual ? `Usually about ${fmtInt(expected)} by this time` : "No visitors in the last 7 days",
          tone: items[0]?.tone,
          series: last7(visitors),
          href,
        },
        {
          id: "pageviews",
          label: "Pageviews, 7 days",
          value: fmtCompact(sum(last7(views))),
          sub: `${fmtPct(viewsChange)} week over week`,
          series: last7(views),
          href,
        },
        {
          id: "bounce",
          label: "Bounce rate, 7 days",
          value: bounceNow === null ? "–" : `${Math.round(bounceNow)}%`,
          sub: bounceBefore === null ? "No visits the week before" : `${Math.round(bounceBefore)}% the week before`,
          href,
        },
      ],
      items,
    };
  },

  demo: {
    config: { site: "acme.com", key: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: the marketing site acme.com, reporting in UTC. Normal weekday traffic with quieter
// weekends; nothing in the inbox, since checkout broke after sign-up, not on this site.

function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

/** Visitors for a full day, before any partial-day scaling. */
function demoDay(start: number, r: () => number) {
  const weekend = [0, 6].includes(new Date(start).getUTCDay());
  const visitors = Math.round((weekend ? 1150 : 1850) * (0.92 + r() * 0.16));
  const visits = Math.round(visitors * 1.18);
  return { visitors, visits, pageviews: Math.round(visits * (2.4 + r() * 0.3)), bounce: Math.round(46 + r() * 6) };
}

function demoHttp(url: string, now: number): unknown {
  if (!url.endsWith("/api/v2/query")) throw new Error(`No Plausible demo data for ${url}`);
  // The request body isn't visible here, but `fetch` always asks for the same range.
  const from = startOfDayUTC(now - (DAYS + 1) * DAY);
  const to = startOfDayUTC(now + DAY);
  const r = rng(31);
  const results = [];
  for (let t = from; t <= startOfDayUTC(now); t += DAY) {
    const d = demoDay(t, r);
    const part = t === startOfDayUTC(now) ? Math.min(1, ((now - t) / DAY) * 0.95) : 1;
    results.push({
      dimensions: [isoDate(t)],
      metrics: [Math.round(d.visitors * part), Math.round(d.visits * part), Math.round(d.pageviews * part), d.bounce],
    });
  }
  return {
    results,
    meta: {},
    query: {
      site_id: "acme.com",
      metrics: ["visitors", "visits", "pageviews", "bounce_rate"],
      date_range: [`${isoDate(from)}T00:00:00+00:00`, `${isoDate(to)}T23:59:59+00:00`],
      filters: [],
      dimensions: ["time:day"],
      order_by: [["time:day", "asc"]],
      include: {},
      pagination: { limit: 10000, offset: 0 },
    },
  };
}
