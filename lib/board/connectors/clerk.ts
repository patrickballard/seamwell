/* eslint-disable @typescript-eslint/no-explicit-any */
import { dropImpact } from "../impact";
import type { Connector, FetchResult, Reading } from "../types";
import { DAY, HOUR, MINUTE, dailyBuckets, dayIndex, fmtInt, fmtPct, pctChange, startOfDayUTC } from "../util";

const API = "https://api.clerk.com/v1";
const USERS_HREF = "https://dashboard.clerk.com/last-active?path=users";
/** Today plus the 8 complete days before it: yesterday, and the 7 days it's compared against. */
const DAYS = 9;
const PAGE = 500;
const MAX_PAGES = 3;

export const SIGNUPS_SIGNAL = "clerk:signups";

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

export const clerk: Connector = {
  id: "clerk",
  label: "Clerk",
  setup:
    "Copy the secret key from API keys in the Clerk dashboard, for your production instance. Clerk has no read-only key, so it can also change users; Seamwell only reads them.",
  docsUrl: "https://dashboard.clerk.com/last-active?path=api-keys",
  fields: [{ key: "key", label: "Secret key", secret: true, placeholder: "sk_live_…" }],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.key}` };
    const today = startOfDayUTC(now);
    const from = today - (DAYS - 1) * DAY;

    // Users created in the window, newest first, a page at a time. A very busy app hits the cap, and
    // then only the days the pages fully cover are counted.
    const listPage = (offset: number) => {
      const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset), order_by: "-created_at", created_at_after: String(from - 1) });
      return http(`${API}/users?${q}`, { headers }) as Promise<any[]>;
    };
    const [count, first] = await Promise.all([http(`${API}/users/count`, { headers }), listPage(0)]);
    const users: any[] = [...first];
    let page: any[] = first;
    for (let p = 1; p < MAX_PAGES && page.length === PAGE; p++) {
      page = await listPage(p * PAGE);
      users.push(...page);
    }
    const capped = page.length === PAGE;

    const times = users.map((u) => Number(u.created_at)).filter((t) => t >= from);
    const counts = dailyBuckets(times, now, DAYS);
    // With a capped list the oldest day it reaches is partial, and anything before it is missing.
    const firstFull = capped && times.length ? dayIndex(Math.min(...times), now, DAYS) + 1 : 0;
    const total = Number(count.total_count) || 0;

    const y = DAYS - 2; // yesterday
    const yesterday = counts[y];
    const baselineDays = counts.slice(firstFull, y);
    const baseline = baselineDays.length >= 3 ? sum(baselineDays) / baselineDays.length : null;
    const dayChange = baseline !== null && firstFull <= y ? pctChange(yesterday, baseline) : null;
    const lastWeek = counts.slice(Math.max(1, firstFull), DAYS - 1);
    const avg = lastWeek.length ? sum(lastWeek) / lastWeek.length : 0;
    const drop = baseline !== null && dayChange !== null && dayChange <= -40 && baseline >= 5;

    const readings: Record<string, Reading> = {
      [SIGNUPS_SIGNAL]: {
        type: "daily",
        days: counts
          .slice(0, DAYS - 1)
          .map((n, i) => ({ start: today - (DAYS - 1 - i) * DAY, count: n }))
          .slice(firstFull),
        baseline: baseline ?? 0,
        today: counts[DAYS - 1],
        dayFraction: Math.max(0.01, (now - today) / DAY),
      },
    };

    const items: FetchResult["items"] = [];
    // Only complete days are judged, so a quiet morning never looks like a drop.
    if (drop) {
      items.push({
        id: `ck-signups-${today}`,
        tone: dayChange! <= -60 ? "bad" : "warn",
        title: `Sign-ups down ${Math.abs(Math.round(dayChange!))}% yesterday`,
        detail: `${fmtInt(yesterday)} yesterday, against a daily average of ${fmtInt(baseline!)} the week before`,
        at: now,
        href: USERS_HREF,
        kind: "clerk.signups-drop",
        signal: SIGNUPS_SIGNAL,
        impact: dropImpact(baseline! - yesterday, "sign-ups"),
      });
    }

    const week = sum(counts.slice(DAYS - 7));
    const growth = pctChange(total, total - week);

    return {
      badge: cfg.key?.startsWith("sk_test_") ? "development instance" : undefined,
      href: USERS_HREF,
      readings,
      metrics: [
        {
          id: "users",
          label: "Total users",
          value: fmtInt(total),
          sub: `${fmtPct(growth)} in the last 7 days`,
          href: USERS_HREF,
        },
        {
          id: "signups",
          label: "Sign-ups, 7 days",
          value: fmtInt(sum(counts.slice(1, DAYS - 1))),
          sub: `${fmtInt(yesterday)} yesterday · ${fmtInt(avg)} a day on average${capped ? ` · newest ${fmtInt(users.length)} only` : ""}`,
          tone: drop ? "warn" : undefined,
          series: counts.slice(1, DAYS - 1),
        },
        {
          id: "today",
          label: "Sign-ups today",
          value: fmtInt(counts[DAYS - 1]),
          sub: `A usual day has ${fmtInt(avg)}`,
        },
      ],
      items,
    };
  },

  demo: {
    config: { key: "sk_live_demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: sign-up happens before checkout, so it's untouched by the pricing bug and on track today.

const TOTAL = 4_812;

// Deterministic pseudo-random so the demo looks the same on every load.
function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

/** Sign-up times over the last 9 days, newest first: 30–45 a day, and today only up to `now`. */
function demoSignups(now: number): number[] {
  const r = rng(11);
  const today = startOfDayUTC(now);
  const out: number[] = [];
  for (let d = DAYS - 1; d >= 0; d--) {
    const start = today - d * DAY;
    const n = 30 + Math.floor(r() * 16);
    for (let k = 0; k < n; k++) {
      const t = start + Math.floor(r() * 24) * HOUR + Math.floor(r() * 60) * MINUTE;
      if (t <= now) out.push(t);
    }
  }
  return out.sort((a, b) => b - a);
}

function demoHttp(url: string, now: number): unknown {
  const u = new URL(url);
  if (u.origin + u.pathname === `${API}/users/count`) return { object: "total_count", total_count: TOTAL };
  if (u.origin + u.pathname === `${API}/users`) {
    const after = Number(u.searchParams.get("created_at_after") ?? 0);
    const limit = Number(u.searchParams.get("limit") ?? 10);
    const offset = Number(u.searchParams.get("offset") ?? 0);
    return demoSignups(now)
      .filter((t) => t > after)
      .slice(offset, offset + limit)
      .map((t, i) => {
        const id = `user_2p${(t / 1000).toString(36)}${(i + offset).toString(36).padStart(3, "0")}`;
        return {
          id,
          object: "user",
          username: null,
          first_name: null,
          last_name: null,
          image_url: "https://img.clerk.com/default",
          has_image: false,
          primary_email_address_id: `idn_${id.slice(5)}`,
          email_addresses: [],
          banned: false,
          locked: false,
          created_at: t,
          updated_at: t,
          last_sign_in_at: t,
          last_active_at: t,
        };
      });
  }
  throw new Error(`No Clerk demo data for ${url}`);
}
