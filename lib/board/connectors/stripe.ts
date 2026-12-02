/* eslint-disable @typescript-eslint/no-explicit-any */
import { paymentsImpact } from "../impact";
import { arr, expectShape, obj, opt } from "../shape";
import type { Connector, FetchResult, Http, Reading } from "../types";
import { DAY, dayIndex, fmtInt, fmtMoney } from "../util";

const API = "https://api.stripe.com/v1";
const MAX_PAGES = 10;

const PAGE = obj({ data: arr("any"), has_more: "boolean" });
const CHARGES = arr(obj({ id: "string", status: "string", amount: "number", created: "number", currency: "string", amount_refunded: opt("number") }));
const SUBSCRIPTIONS = arr(obj({ items: opt(obj({ data: arr(obj({ quantity: opt("number") })) })) }));

async function listAll(http: Http, path: string, params: Record<string, string>, key: string): Promise<{ data: any[]; truncated: boolean }> {
  const data: any[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ ...params, limit: "100" });
    if (after) q.set("starting_after", after);
    const res = expectShape("Stripe", `${path.slice(1)} list`, await http(`${API}${path}?${q}`, { headers: { Authorization: `Bearer ${key}` } }), PAGE);
    data.push(...res.data);
    if (!res.has_more || !res.data.length) return { data, truncated: false };
    after = res.data[res.data.length - 1].id;
  }
  return { data, truncated: true };
}

/** A day of failures counts as a spike at three or more, and at least three times the usual daily rate. */
export function isSpike(perDay: number, usualPerDay: number) {
  return perDay >= Math.max(3, usualPerDay * 3);
}

/** Monthly value of one subscription item, in the price's minor unit. Ignores discounts and metered usage. */
export function monthlyAmount(item: any): number {
  const price = item.price ?? item.plan;
  const rec = price?.recurring ?? (price?.interval ? { interval: price.interval, interval_count: price.interval_count } : null);
  if (!rec || rec.usage_type === "metered") return 0;
  const unit = price.unit_amount ?? (price.unit_amount_decimal ? Number(price.unit_amount_decimal) : price.amount ?? 0);
  const total = unit * (item.quantity ?? 1);
  const every = rec.interval_count || 1;
  const perMonth = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 }[rec.interval as "day" | "week" | "month" | "year"] ?? 0;
  return (total * perMonth) / every;
}

export const stripe: Connector = {
  id: "stripe",
  label: "Stripe",
  setup:
    "Create a restricted key with Read access to Charges and Subscriptions only. A test-mode key works too and shows a test badge.",
  docsUrl: "https://dashboard.stripe.com/apikeys",
  fields: [{ key: "key", label: "Restricted key", secret: true, placeholder: "rk_live_… or rk_test_…" }],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const since7 = Math.floor((now - 7 * DAY) / 1000);
    const [subs, charges] = await Promise.all([
      listAll(http, "/subscriptions", { status: "active" }, cfg.key),
      listAll(http, "/charges", { "created[gte]": String(since7) }, cfg.key),
    ]);
    expectShape("Stripe", "subscriptions list", subs.data, SUBSCRIPTIONS);
    expectShape("Stripe", "charges list", charges.data, CHARGES);

    // MRR per currency; show the largest.
    const mrr = new Map<string, number>();
    for (const s of subs.data) {
      for (const item of s.items?.data ?? []) {
        const cur = (item.price?.currency ?? s.currency ?? "usd").toLowerCase();
        mrr.set(cur, (mrr.get(cur) ?? 0) + monthlyAmount(item));
      }
    }
    const [mrrCur, mrrVal] = [...mrr.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["usd", 0];

    const succeeded = charges.data.filter((c) => c.status === "succeeded");
    const revenueCur = succeeded[0]?.currency ?? mrrCur;
    const net = (c: any) => c.amount - (c.amount_refunded ?? 0);
    const revenue7 = succeeded.filter((c) => c.currency === revenueCur).reduce((a, c) => a + net(c), 0);
    const daily = new Array(7).fill(0);
    for (const c of succeeded) {
      if (c.currency !== revenueCur) continue;
      const i = dayIndex(c.created * 1000, now, 7);
      if (i >= 0) daily[i] += net(c);
    }

    const failed24 = charges.data.filter((c) => c.status === "failed" && now - c.created * 1000 < DAY);
    const failedPrior = charges.data.filter(
      (c) => c.status === "failed" && now - c.created * 1000 >= DAY && now - c.created * 1000 < 7 * DAY,
    );
    const reasons = new Map<string, number>();
    for (const c of failed24) {
      const r = c.failure_code ?? c.outcome?.reason ?? "unknown";
      reasons.set(r, (reasons.get(r) ?? 0) + 1);
    }
    const reasonText = [...reasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([r, n]) => `${r} ×${n}`)
      .join(", ");
    const usualPerDay = failedPrior.length / 6;

    const items: FetchResult["items"] = [];
    const readings: Record<string, Reading> = {
      "stripe:failed-payments": { type: "failures", times: failed24.map((c) => c.created * 1000).sort((a, b) => a - b), usualPerDay },
    };
    if (failed24.length) {
      const spike = isSpike(failed24.length, usualPerDay);
      // Amount at risk in the most common currency among the failures.
      const byCur = new Map<string, number>();
      for (const c of failed24) byCur.set(c.currency ?? "usd", (byCur.get(c.currency ?? "usd") ?? 0) + (c.amount ?? 0));
      const [riskCur, riskAmount] = [...byCur.entries()].sort((a, b) => b[1] - a[1])[0];
      items.push({
        id: `st-failed-${failed24[0].id}`,
        tone: spike ? "bad" : "warn",
        title: `${failed24.length} failed payment${failed24.length === 1 ? "" : "s"} in the last 24 hours`,
        detail: `${reasonText}${usualPerDay ? ` · usually about ${usualPerDay.toFixed(1)} a day` : ""}`,
        at: Math.max(...failed24.map((c) => c.created * 1000)),
        since: Math.min(...failed24.map((c) => c.created * 1000)),
        href: "https://dashboard.stripe.com/payments?status[0]=failed",
        kind: "stripe.failed-payments",
        signal: "stripe:failed-payments",
        impact: paymentsImpact(failed24.length, riskAmount, riskCur),
      });
    }

    const test = /^(sk|rk)_test_/.test(cfg.key);
    return {
      readings,
      badge: test ? "test mode" : undefined,
      href: "https://dashboard.stripe.com/",
      metrics: [
        {
          id: "mrr",
          label: "MRR",
          value: fmtMoney(mrrVal, mrrCur),
          sub: `${fmtInt(subs.data.length)}${subs.truncated ? "+" : ""} active subscriptions · before discounts`,
        },
        {
          id: "revenue",
          label: "Net revenue, 7 days",
          value: fmtMoney(revenue7, revenueCur),
          sub: `${fmtInt(succeeded.length)}${charges.truncated ? "+" : ""} successful charges`,
          series: daily,
        },
        {
          id: "failed",
          label: "Failed payments, 24 hours",
          value: fmtInt(failed24.length),
          sub: usualPerDay ? `Usually about ${usualPerDay.toFixed(1)} a day` : "None in the prior 6 days",
          tone: isSpike(failed24.length, usualPerDay) ? "bad" : failed24.length ? "warn" : "ok",
        },
      ],
      items,
    };
  },
};
