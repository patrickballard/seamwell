// Spend cap rules. Browser-safe: the cap field and the runtime share them.

/** The largest cap Seamwell accepts, as a guard against typos. */
export const MAX_CAP_USD = 10_000;

/**
 * Parses a cap typed by you: a positive dollar amount ("5", "$2.50"), or empty for no cap (null).
 * Returns undefined when it isn't a valid amount.
 */
export function parseCap(v: unknown): number | null | undefined {
  if (v == null || v === "") return null;
  // Whole cents only: an amount that rounds to $0.00 isn't a cap, so it's refused rather than dropped.
  if (typeof v === "number") return Number.isFinite(v) && v >= 0.01 && v <= MAX_CAP_USD ? Math.round(v * 100) / 100 : undefined;
  if (typeof v !== "string") return undefined;
  const s = v.trim().replace(/^\$/, "").trim();
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  if (Number(s) === 0) return undefined;
  return parseCap(Number(s));
}

/** "$5" for whole dollars, "$2.50" otherwise. */
export function capLabel(cap: number): string {
  return Number.isInteger(cap) ? `$${cap}` : `$${cap.toFixed(2)}`;
}

/** True once the thread's spend has reached its cap. */
export function capReached(cap: number | undefined, spent: number): boolean {
  return typeof cap === "number" && spent >= cap;
}

/**
 * The amount to pass to Claude Code's `--max-budget-usd` for one run. Claude Code doesn't count
 * spend restored from earlier runs of a resumed session, so each run gets what's left of the cap.
 */
export function budgetForTurn(cap: number | undefined, spent: number): number | undefined {
  if (typeof cap !== "number") return undefined;
  const left = Math.floor((cap - spent) * 100) / 100;
  return Math.max(0.01, left);
}

/** The status line shown when the cap stops a thread. */
export function capMessage(cap: number): string {
  return `Stopped at the ${capLabel(cap)} spend cap`;
}
