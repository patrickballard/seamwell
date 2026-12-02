/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT, paymentsImpact } from "../impact";
import type { Connector, FetchResult, Http, Reading } from "../types";
import { DAY, HOUR, dayIndex, fmtInt, fmtMoney, plural, toMajor } from "../util";
import { isSpike } from "./stripe";

const API = "https://api.lemonsqueezy.com/v1";
const DASH = "https://app.lemonsqueezy.com";
const PAGE = 100; // The API's maximum page size.
const MAX_PAGES = 5;
/** Distinct prices looked up for MRR. Most stores have a handful of plans. */
const MAX_PRICES = 20;

const headers = (key: string) => ({ Accept: "application/vnd.api+json", "Content-Type": "application/vnd.api+json", Authorization: `Bearer ${key}` });

/**
 * Pages through a JSON:API list, newest first. `stop` ends early once a page reaches old enough
 * records (orders are sorted by created_at, descending).
 */
async function listAll(http: Http, key: string, path: string, params: Record<string, string>, stop?: (row: any) => boolean) {
  const data: any[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const q = new URLSearchParams({ ...params, "page[size]": String(PAGE), "page[number]": String(page) });
    const res = await http(`${API}${path}?${q}`, { headers: headers(key) });
    const rows: any[] = res.data ?? [];
    data.push(...rows);
    const last = res.meta?.page?.lastPage ?? page;
    if (page >= last || rows.length < PAGE || (stop && rows.length && stop(rows[rows.length - 1]))) return { data, truncated: false };
  }
  return { data, truncated: true };
}

/**
 * Monthly value of one subscription at a price, in cents. Usage-based prices count as zero, and
 * discounts are ignored, as with Stripe.
 */
export function monthlyAmount(price: any, quantity = 1): number {
  if (!price?.renewal_interval_unit || price.usage_aggregation) return 0;
  const unit = Number(price.unit_price_decimal ?? price.unit_price ?? 0);
  const q = Math.max(1, quantity);
  let total = unit * q;
  if (price.scheme === "package") total = unit * Math.ceil(q / Math.max(1, price.package_size ?? 1));
  else if ((price.scheme === "volume" || price.scheme === "graduated") && price.tiers?.length) {
    const tiers: any[] = price.tiers;
    const cap = (t: any) => (t.last_unit === "inf" || t.last_unit == null ? Infinity : Number(t.last_unit));
    const rate = (t: any) => Number(t.unit_price_decimal ?? t.unit_price ?? 0);
    if (price.scheme === "volume") {
      const t = tiers.find((t) => q <= cap(t)) ?? tiers[tiers.length - 1];
      total = rate(t) * q + Number(t.fixed_fee ?? 0);
    } else {
      total = 0;
      let from = 0;
      for (const t of tiers) {
        const upto = Math.min(q, cap(t));
        if (upto > from) total += rate(t) * (upto - from) + Number(t.fixed_fee ?? 0);
        from = upto;
        if (from >= q) break;
      }
    }
  }
  const every = price.renewal_interval_quantity || 1;
  const perMonth = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 }[price.renewal_interval_unit as "day" | "week" | "month" | "year"] ?? 0;
  return (total * perMonth) / every;
}

export const lemonsqueezy: Connector = {
  id: "lemonsqueezy",
  label: "Lemon Squeezy",
  setup:
    "Lemon Squeezy stops taking sign-ups and shuts down on March 31, 2027. Create an API key in Settings › API. Lemon Squeezy keys can't be limited to read access, so Seamwell only sends GET requests with it. A test-mode key works too and shows a test badge.",
  docsUrl: "https://app.lemonsqueezy.com/settings/api",
  fields: [
    { key: "key", label: "API key", secret: true },
    { key: "store", label: "Store ID", placeholder: "12345", help: "The number shown next to the store in Settings › Stores." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const store = (cfg.store ?? "").trim().replace(/^#/, "");
    if (!/^\d+$/.test(store)) throw new Error("Store ID should be a number, as shown in Lemon Squeezy under Settings › Stores.");
    const subs = (status: string) => listAll(http, cfg.key, "/subscriptions", { "filter[store_id]": store, "filter[status]": status });
    const [active, pastDue, unpaid, orders] = await Promise.all([
      subs("active"),
      subs("past_due"),
      subs("unpaid"),
      listAll(http, cfg.key, "/orders", { "filter[store_id]": store }, (o) => now - Date.parse(o.attributes.created_at) >= 7 * DAY),
    ]);

    // Subscriptions carry a price id but no amount, so look up each distinct price once.
    const behind = [...pastDue.data, ...unpaid.data];
    const priceIds = [...new Set([...active.data, ...behind].map((s) => s.attributes.first_subscription_item?.price_id).filter(Boolean))];
    const prices = new Map<string, any>();
    await Promise.all(
      priceIds.slice(0, MAX_PRICES).map(async (id) => {
        const res = await http(`${API}/prices/${encodeURIComponent(String(id))}`, { headers: headers(cfg.key) });
        prices.set(String(id), res.data?.attributes);
      }),
    );
    const monthly = (s: any) => {
      const item = s.attributes.first_subscription_item;
      return item ? monthlyAmount(prices.get(String(item.price_id)), item.quantity ?? 1) : 0;
    };

    // Lemon Squeezy has one currency per store; the orders say which.
    const currency = String(orders.data[0]?.attributes.currency ?? "USD").toLowerCase();
    const mrr = active.data.reduce((a, s) => a + monthly(s), 0);

    // Revenue: paid orders in the last 7 days, after tax (Lemon Squeezy remits it) and refunds.
    const recent = orders.data.filter((o) => now - Date.parse(o.attributes.created_at) < 7 * DAY);
    const paid = recent.filter((o) => o.attributes.status === "paid" || o.attributes.status === "partial_refund");
    const net = (o: any) => Math.max(0, (o.attributes.total ?? 0) - (o.attributes.tax ?? 0) - (o.attributes.refunded_amount ?? 0));
    const daily = new Array(7).fill(0);
    for (const o of paid) {
      const i = dayIndex(Date.parse(o.attributes.created_at), now, 7);
      if (i >= 0) daily[i] += net(o);
    }
    const revenue7 = daily.reduce((a, b) => a + b, 0);

    const failed = recent.filter((o) => o.attributes.status === "failed");
    const failed24 = failed.filter((o) => now - Date.parse(o.attributes.created_at) < DAY);
    const usualPerDay = (failed.length - failed24.length) / 6;

    const items: FetchResult["items"] = [];
    const readings: Record<string, Reading> = {};
    const updated = (s: any) => Date.parse(s.attributes.updated_at);

    // Past due: a renewal failed and Lemon Squeezy is still retrying (four tries over about two
    // weeks). Unpaid: every retry failed. Either way the customer may be about to churn.
    const behindMonthly = behind.reduce((a, s) => a + monthly(s), 0);
    const lastBehind = behind.length ? Math.max(...behind.map(updated)) : 0;
    readings["lemonsqueezy:past-due"] = { type: "issue", lastSeen: lastBehind, resolved: behind.length === 0 };
    if (behind.length) {
      const newest = [...behind].sort((a, b) => updated(b) - updated(a));
      const who = newest
        .slice(0, 3)
        .map((s) => `${s.attributes.user_name} (${s.attributes.variant_name}, ${s.attributes.status_formatted.toLowerCase()})`)
        .join(", ");
      items.push({
        id: `ls-past-due-${newest[0].id}`,
        // Past due alone is still being retried; unpaid means the retries ran out.
        tone: unpaid.data.length ? "warn" : "info",
        title:
          behind.length === 1
            ? `One ${newest[0].attributes.product_name} subscription is ${newest[0].attributes.status === "unpaid" ? "unpaid" : "past due"}`
            : `${fmtInt(behind.length)} subscriptions are past due or unpaid`,
        detail: `${who}${behind.length > 3 ? ` and ${fmtInt(behind.length - 3)} more` : ""}`,
        at: lastBehind,
        href: `${DASH}/subscriptions`,
        kind: "lemonsqueezy.past-due",
        signal: "lemonsqueezy:past-due",
        impact: {
          score: toMajor(behindMonthly, currency) * WEIGHT.dollar + behind.length * WEIGHT.pastDue,
          reason: `${fmtMoney(behindMonthly, currency, true)}/mo at risk`,
        },
      });
    }

    readings["lemonsqueezy:failed-payments"] = {
      type: "issue",
      lastSeen: failed24.length ? Math.max(...failed24.map((o) => Date.parse(o.attributes.created_at))) : 0,
      resolved: failed24.length === 0,
    };
    if (failed24.length) {
      const spike = isSpike(failed24.length, usualPerDay);
      const amount = failed24.reduce((a, o) => a + (o.attributes.total ?? 0), 0);
      items.push({
        id: `ls-failed-${failed24[0].id}`,
        tone: spike ? "bad" : "warn",
        title: `${plural(failed24.length, "failed payment")} in the last 24 hours`,
        detail: `${failed24
          .slice(0, 3)
          .map((o) => `${o.attributes.first_order_item?.product_name ?? "order"} ${o.attributes.total_formatted ?? fmtMoney(o.attributes.total ?? 0, currency)}`)
          .join(", ")}${usualPerDay ? ` · usually about ${usualPerDay.toFixed(1)} a day` : ""}`,
        at: Math.max(...failed24.map((o) => Date.parse(o.attributes.created_at))),
        href: `${DASH}/orders`,
        kind: "lemonsqueezy.failed-payments",
        signal: "lemonsqueezy:failed-payments",
        impact: paymentsImpact(failed24.length, amount, currency),
      });
    }

    const test = [...active.data, ...orders.data].some((r) => r.attributes.test_mode);
    const pricesMissing = priceIds.length > MAX_PRICES;
    return {
      readings,
      badge: test ? "test mode" : undefined,
      href: DASH,
      metrics: [
        {
          id: "mrr",
          label: "MRR",
          value: fmtMoney(mrr, currency),
          sub: `${fmtInt(active.data.length)}${active.truncated ? "+" : ""} active subscriptions · before discounts${pricesMissing ? " · first 20 prices only" : ""}`,
          href: `${DASH}/subscriptions`,
        },
        {
          id: "revenue",
          label: "Revenue, 7 days",
          value: fmtMoney(revenue7, currency),
          sub: `${fmtInt(paid.length)}${orders.truncated ? "+" : ""} paid orders · after tax and refunds`,
          series: daily,
          href: `${DASH}/orders`,
        },
        {
          id: "past-due",
          label: "Past due",
          value: fmtInt(behind.length),
          sub: behind.length
            ? `${fmtMoney(behindMonthly, currency, true)} a month · ${fmtInt(unpaid.data.length)} unpaid after retries`
            : `None · ${failed24.length ? plural(failed24.length, "failed payment") : "no failed payments"} in 24 hours`,
          tone: unpaid.data.length ? "warn" : behind.length ? "info" : "ok",
          href: `${DASH}/subscriptions`,
        },
      ],
      items,
    };
  },

  demo: {
    config: { key: "demo", store: "48213" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: "Acme Templates", a smaller second product sold through Lemon Squeezy. Healthy: steady
// renewals and new orders, no failed payments today, and one subscription whose renewal failed two
// days ago that Lemon Squeezy is still retrying.

const STORE = 48213;
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, ".000000Z");
const self = (path: string) => ({ self: `${API}${path}` });

/** Deterministic pseudo-random, as in fixtures.ts, so the demo looks the same on every load. */
function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

const PRICES: Record<string, { variant: number; variantName: string; cents: number; unit: "month" | "year" }> = {
  "301": { variant: 1101, variantName: "Pro Monthly", cents: 1900, unit: "month" },
  "302": { variant: 1102, variantName: "Pro Yearly", cents: 19000, unit: "year" },
  "303": { variant: 1103, variantName: "Team Monthly", cents: 4900, unit: "month" },
};
const FIRST = ["Maya", "Liam", "Aisha", "Tom", "Chen", "Sofia", "Diego", "Hannah", "Kofi", "Elena", "Ravi", "Nora", "Ben", "Yuki", "Omar", "Ines"];
const LAST = ["Okafor", "Lindqvist", "Patel", "Moreau", "Kim", "Silva", "Novak", "Brennan", "Haddad", "Rossi", "Tanaka", "Fischer", "Mensah", "Costa"];

function subscription(n: number, now: number, status: "active" | "past_due", r: () => number) {
  const priceId = n % 7 === 0 ? "303" : n % 3 === 0 ? "302" : "301";
  const p = PRICES[priceId];
  const name = `${FIRST[n % FIRST.length]} ${LAST[(n * 5) % LAST.length]}`;
  const created = now - Math.round((20 + r() * 600) * DAY);
  const updated = status === "past_due" ? now - 2 * DAY - 3 * HOUR : created + Math.round(r() * 3) * DAY;
  const id = 90000 + n;
  return {
    type: "subscriptions",
    id: String(id),
    attributes: {
      store_id: STORE,
      customer_id: 70000 + n,
      order_id: 80000 + n,
      order_item_id: 81000 + n,
      product_id: 5501,
      variant_id: p.variant,
      product_name: "Acme Templates",
      variant_name: p.variantName,
      user_name: name,
      user_email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
      status,
      status_formatted: status === "active" ? "Active" : "Past due",
      card_brand: n % 4 === 0 ? "mastercard" : "visa",
      card_last_four: String(1000 + ((n * 37) % 9000)),
      pause: null,
      cancelled: false,
      trial_ends_at: null,
      billing_anchor: 1 + (n % 28),
      first_subscription_item: {
        id: 60000 + n,
        subscription_id: id,
        price_id: Number(priceId),
        quantity: priceId === "303" ? 3 + (n % 4) : 1,
        is_usage_based: false,
        created_at: iso(created),
        updated_at: iso(created),
      },
      urls: { update_payment_method: `https://acme-templates.lemonsqueezy.com/subscription/${id}/payment-details?expires=0&signature=demo`, customer_portal: `https://acme-templates.lemonsqueezy.com/billing?expires=0&signature=demo` },
      renews_at: iso(now + Math.round(1 + r() * 28) * DAY),
      ends_at: null,
      created_at: iso(created),
      updated_at: iso(updated),
      test_mode: false,
    },
    relationships: {},
    links: self(`/subscriptions/${id}`),
  };
}

function order(n: number, at: number, r: () => number) {
  const priceId = r() < 0.15 ? "303" : r() < 0.25 ? "302" : "301";
  const p = PRICES[priceId];
  const qty = priceId === "303" ? 3 : 1;
  const subtotal = p.cents * qty;
  const tax = r() < 0.4 ? Math.round(subtotal * 0.2) : 0;
  const total = subtotal + tax;
  const refunded = n % 41 === 0;
  const id = 3200000 + n;
  const name = `${FIRST[(n * 3) % FIRST.length]} ${LAST[(n * 7) % LAST.length]}`;
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  return {
    type: "orders",
    id: String(id),
    attributes: {
      store_id: STORE,
      customer_id: 70000 + n,
      identifier: `0d9a${String(n).padStart(4, "0")}-5f2c-4b1e-8a77-c3e1${String(id).padStart(8, "0")}`,
      order_number: 18000 + n,
      user_name: name,
      user_email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
      currency: "USD",
      currency_rate: "1.0000000",
      subtotal,
      setup_fee: 0,
      discount_total: 0,
      tax,
      total,
      subtotal_usd: subtotal,
      tax_usd: tax,
      total_usd: total,
      tax_name: tax ? "VAT" : null,
      tax_rate: tax ? "20.00" : "0.00",
      tax_inclusive: false,
      status: refunded ? "refunded" : "paid",
      status_formatted: refunded ? "Refunded" : "Paid",
      refunded,
      refunded_at: refunded ? iso(at + 3 * HOUR) : null,
      refunded_amount: refunded ? total : 0,
      subtotal_formatted: money(subtotal),
      tax_formatted: money(tax),
      total_formatted: money(total),
      first_order_item: {
        id: 4100000 + n,
        order_id: id,
        product_id: 5501,
        variant_id: p.variant,
        product_name: "Acme Templates",
        variant_name: p.variantName,
        price: p.cents,
        quantity: qty,
        created_at: iso(at),
        updated_at: iso(at),
        test_mode: false,
      },
      urls: { receipt: `https://app.lemonsqueezy.com/my-orders/${id}?signature=demo` },
      created_at: iso(at),
      updated_at: iso(at),
      test_mode: false,
    },
    relationships: {},
    links: self(`/orders/${id}`),
  };
}

function page(all: any[], url: URL, path: string) {
  const size = Number(url.searchParams.get("page[size]") ?? 10);
  const number = Number(url.searchParams.get("page[number]") ?? 1);
  const lastPage = Math.max(1, Math.ceil(all.length / size));
  const rows = all.slice((number - 1) * size, number * size);
  return {
    meta: { page: { currentPage: number, from: rows.length ? (number - 1) * size + 1 : null, lastPage, perPage: size, to: rows.length ? (number - 1) * size + rows.length : null, total: all.length } },
    jsonapi: { version: "1.0" },
    links: {
      first: `${API}${path}?page[number]=1&page[size]=${size}&sort=-createdAt`,
      last: `${API}${path}?page[number]=${lastPage}&page[size]=${size}&sort=-createdAt`,
    },
    data: rows,
  };
}

function demoHttp(raw: string, now: number): unknown {
  const url = new URL(raw);
  const path = url.pathname.replace(/^\/v1/, "");
  if (url.origin + "/v1" !== API) throw new Error(`No Lemon Squeezy demo data for ${raw}`);
  if (path.startsWith("/prices/")) {
    const id = path.slice("/prices/".length);
    const p = PRICES[id];
    if (!p) throw new Error(`No Lemon Squeezy demo price ${id}`);
    return {
      jsonapi: { version: "1.0" },
      links: self(`/prices/${id}`),
      data: {
        type: "prices",
        id,
        attributes: {
          variant_id: p.variant,
          category: "subscription",
          scheme: "standard",
          usage_aggregation: null,
          unit_price: p.cents,
          unit_price_decimal: null,
          setup_fee_enabled: false,
          setup_fee: null,
          package_size: 1,
          tiers: null,
          renewal_interval_unit: p.unit,
          renewal_interval_quantity: 1,
          trial_interval_unit: null,
          trial_interval_quantity: null,
          min_price: null,
          suggested_price: null,
          tax_code: "eservice",
          created_at: "2025-03-04T10:12:44.000000Z",
          updated_at: "2025-03-04T10:12:44.000000Z",
        },
        relationships: { variant: { links: { related: `${API}/prices/${id}/variant`, self: `${API}/prices/${id}/relationships/variant` } } },
        links: self(`/prices/${id}`),
      },
    };
  }
  if (url.searchParams.get("filter[store_id]") !== String(STORE)) return page([], url, path);
  if (path === "/subscriptions") {
    const status = url.searchParams.get("filter[status]");
    const r = rng(11);
    const all = Array.from({ length: 147 }, (_, i) => subscription(i + 1, now, "active", r));
    if (status === "active") return page(all.sort((a, b) => b.attributes.created_at.localeCompare(a.attributes.created_at)), url, path);
    if (status === "past_due") return page([subscription(148, now, "past_due", rng(12))], url, path);
    return page([], url, path);
  }
  if (path === "/orders") {
    // About five orders a day, newest first, going back three and a half weeks.
    const r = rng(23);
    const all = Array.from({ length: 125 }, (_, i) => order(125 - i, now - 25 * 60_000 - i * 4.6 * HOUR - Math.round(r() * 90) * 60_000, r));
    return page(all, url, path);
  }
  throw new Error(`No Lemon Squeezy demo data for ${raw}`);
}
