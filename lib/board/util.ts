import { outline } from "./shape";
import type { CallRecord, Http } from "./types";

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

const SECRET_PARAM = /key|token|secret|password|auth|sig|session/i;

/** The URL with token-like query parameters replaced, so it's safe to show and to paste into an issue. */
export function redactUrl(url: string) {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAM.test(k)) u.searchParams.set(k, "REDACTED");
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return "(unparseable URL)";
  }
}

function rateOf(h: Headers): CallRecord["rate"] {
  const get = (...names: string[]) => names.map((n) => h.get(n)).find((v) => v !== null && v !== "");
  const remaining = Number(get("x-ratelimit-remaining", "ratelimit-remaining", "x-rate-limit-remaining"));
  if (!Number.isFinite(remaining)) return undefined;
  const limit = Number(get("x-ratelimit-limit", "ratelimit-limit", "x-rate-limit-limit"));
  const reset = Number(get("x-ratelimit-reset", "x-rate-limit-reset"));
  return { remaining, limit: Number.isFinite(limit) ? limit : undefined, reset: Number.isFinite(reset) && reset > 1e9 ? reset * 1000 : undefined };
}

const PREVIEW = 4_000;

/**
 * Real network client. Error messages never include request headers, so tokens can't leak into the UI.
 * With `calls`, records each request for Inspect.
 */
export function makeLiveHttp(calls?: CallRecord[]): Http {
  return async (url, init = {}) => {
    const t0 = Date.now();
    const rec: CallRecord = { method: init.method ?? "GET", url: redactUrl(url), ms: 0, ok: false };
    calls?.push(rec);
    try {
      const res = await fetch(url, {
        method: init.method ?? "GET",
        headers: init.headers,
        body: init.body,
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      rec.status = res.status;
      rec.rate = rateOf(res.headers);
      const out = await handle(url, init, res);
      rec.ok = true;
      if (calls) {
        rec.outline = outline(out.json);
        rec.bytes = out.text.length;
        rec.preview = out.text.slice(0, PREVIEW);
      }
      return out.json;
    } catch (e) {
      rec.error = e instanceof Error ? (e.name === "TimeoutError" ? `${new URL(url).host} didn't answer within 15 seconds.` : e.message) : String(e);
      throw e;
    } finally {
      rec.ms = Date.now() - t0;
    }
  };
}

/** Records requests made through another client (demo data, tests) the same way. */
export function traceHttp(http: Http, calls: CallRecord[]): Http {
  return async (url, init = {}) => {
    const t0 = Date.now();
    const rec: CallRecord = { method: init.method ?? "GET", url: redactUrl(url), ms: 0, ok: false };
    calls.push(rec);
    try {
      const out = await http(url, init);
      rec.ok = true;
      rec.status = 200;
      rec.outline = outline(out);
      const text = JSON.stringify(out) ?? "";
      rec.bytes = text.length;
      rec.preview = text.slice(0, PREVIEW);
      return out;
    } catch (e) {
      rec.error = e instanceof Error ? e.message : String(e);
      if (e instanceof HttpError) rec.status = e.status;
      throw e;
    } finally {
      rec.ms = Date.now() - t0;
    }
  };
}

export const liveHttp: Http = makeLiveHttp();

async function handle(url: string, init: { headers?: Record<string, string> }, res: Response): Promise<{ json: unknown; text: string }> {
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
  const text = await res.text();
  try {
    return { json: text ? JSON.parse(text) : null, text };
  } catch {
    throw new HttpError(res.status, `${new URL(url).host} sent a response that isn't JSON. It may be down or behind a login page.`);
  }
}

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
