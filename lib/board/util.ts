import type { Http } from "./types";

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const MINUTE = 60_000;

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Real network client. Error messages never include request headers, so tokens can't leak into the UI. */
export const liveHttp: Http = async (url, init = {}) => {
  const res = await fetch(url, {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body,
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const host = new URL(url).host;
    // GitHub answers 403 (not 429) when its rate limit is used up, which isn't a token problem.
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const at = reset ? ` It resets at ${new Date(reset * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "";
      const hasToken = !!init.headers && Object.keys(init.headers).some((k) => k.toLowerCase() === "authorization");
      throw new HttpError(429, `${host} rate limit is used up.${at}${hasToken ? "" : " Adding a token raises the limit from 60 to 5,000 requests an hour."}`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new HttpError(res.status, `${host} rejected the token (${res.status}). Check it hasn't expired and has the read scopes listed.`);
    }
    if (res.status === 404) throw new HttpError(404, `${host} returned 404. Check the project or repository names.`);
    if (res.status === 429) throw new HttpError(429, `${host} is rate-limiting requests (429). It will retry on the next refresh.`);
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {}
    throw new HttpError(res.status, `${host} returned ${res.status}. ${detail}`.trim());
  }
  return res.json();
};

/** Index of the UTC day `t` falls in, within the last `days` days ending today (today = days - 1). -1 if outside. */
export function dayIndex(t: number, now: number, days: number): number {
  const end = startOfDayUTC(now) + DAY;
  const i = days - 1 - Math.floor((end - 1 - t) / DAY);
  return i >= 0 && i < days ? i : -1;
}

/** Counts per day for the last `days` days, oldest first. */
export function dailyBuckets(timestamps: number[], now: number, days: number): number[] {
  const out = new Array(days).fill(0);
  for (const t of timestamps) {
    const i = dayIndex(t, now, days);
    if (i >= 0) out[i]++;
  }
  return out;
}

export function startOfDayUTC(t: number) {
  return Math.floor(t / DAY) * DAY;
}

export function fmtInt(n: number) {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

export function fmtCompact(n: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Stripe amounts are in the currency's minor unit; zero-decimal currencies (JPY, KRW…) aren't. */
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);

export function toMajor(minor: number, currency: string) {
  return ZERO_DECIMAL.has(currency.toLowerCase()) ? minor : minor / 100;
}

/** `whole` drops the cents, for short labels like "$348 at risk". */
export function fmtMoney(minor: number, currency: string, whole = false) {
  const major = toMajor(minor, currency);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: whole ? 0 : undefined,
    maximumFractionDigits: whole || major >= 1000 ? 0 : 2,
  }).format(major);
}

export function pctChange(now: number, before: number): number | null {
  if (!before) return null;
  return ((now - before) / before) * 100;
}

export function fmtPct(p: number | null) {
  if (p === null) return "no prior data";
  const r = Math.round(p);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)}%`;
}

export function ago(t: number, now: number) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function plural(n: number, word: string) {
  return `${fmtInt(n)} ${word}${n === 1 ? "" : "s"}`;
}

/** Accepts https URLs, and http only for localhost (self-hosted dev instances). */
export function baseUrl(raw: string | undefined, fallback: string) {
  const v = (raw || fallback).trim().replace(/\/+$/, "");
  const u = new URL(v);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) {
    throw new Error(`${v} must start with https://`);
  }
  return v;
}

export function seg(s: string) {
  return encodeURIComponent(s.trim());
}
