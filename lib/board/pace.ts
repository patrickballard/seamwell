import type { CallRecord } from "./types";

/** The usual time between fetches of one tool. */
export const BASE_TTL_MS = 60_000;

/** Share of the remaining requests the board's own refreshes may use; the rest is left for Refresh and Inspect. */
const SHARE = 0.8;

/**
 * How long to keep a tool's data before fetching it again, from the rate-limit headers of its last
 * fetch. With plenty of requests left this is a minute. When the requests left wouldn't last until the
 * limit resets at one fetch a minute (GitHub without a token allows 60 an hour), the fetches are spread
 * out so they do, and when there aren't enough for another fetch it waits for the reset.
 */
export function paceMs(calls: CallRecord[], now: number): number {
  const rated = calls.filter((c) => c.rate && Number.isFinite(c.rate.remaining) && c.rate.reset && c.rate.reset > now);
  if (!rated.length) return BASE_TTL_MS;
  // The calls usually share one budget, so the lowest count is what's left of it.
  const remaining = Math.min(...rated.map((c) => c.rate!.remaining));
  const reset = Math.max(...rated.map((c) => c.rate!.reset!));
  const untilReset = reset - now;
  const fetches = Math.floor((remaining * SHARE) / Math.max(calls.length, 1));
  if (fetches < 1) return Math.max(BASE_TTL_MS, untilReset);
  return Math.max(BASE_TTL_MS, Math.ceil(untilReset / fetches));
}

/** True when the last fetch left too few requests for another one before the limit resets. */
export function exhausted(calls: CallRecord[], now: number): boolean {
  const rated = calls.filter((c) => c.rate && Number.isFinite(c.rate.remaining) && c.rate.reset && c.rate.reset > now);
  if (!rated.length) return false;
  return Math.min(...rated.map((c) => c.rate!.remaining)) < calls.length;
}
