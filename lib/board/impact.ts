import type { Impact } from "./types";
import { fmtInt, fmtMoney, plural, toMajor } from "./util";

/**
 * One scale for every service, so a Sentry error and a Stripe spike can be ranked against each other.
 * The unit is roughly "one dollar of revenue at risk": a user hitting an error counts as $10, and a
 * missing conversion as $10. Broken builds have no per-user number, so they get fixed weights sized
 * against those: a broken production deploy is worth about 30 affected users, a red default branch 20.
 *
 * Sorting by score only happens within a tone (bad before warn before info), so these weights decide
 * the order of problems of the same severity, never whether a warning outranks an outage.
 */
export const WEIGHT = {
  user: 10,
  event: 0.1,
  dollar: 1,
  failedPayment: 10,
  missingConversion: 10,
  prodDeploy: 300,
  previewDeploy: 20,
  defaultBranchCi: 200,
  prBranchCi: 20,
  stalePr: 2,
  /** An open high-urgency incident (PagerDuty) or an alerting production monitor (Datadog, Better Stack). */
  incident: 400,
  monitorDown: 300,
  /** A database or backend project reporting unhealthy services. */
  backendDown: 300,
  /** An urgent bug ticket: someone has already reported it, but it's one report. */
  urgentIssue: 30,
  /** A past-due subscription: its monthly amount is added via `dollar`, plus this. */
  pastDue: 10,
} as const;

/** Sentry: users affected first, event volume as a tie-breaker (capped so a noisy loop can't dominate). */
export function sentryImpact(users: number, events: number): Impact {
  const score = users * WEIGHT.user + Math.min(events, 1000) * WEIGHT.event;
  return { score, reason: users ? plural(users, "user") : plural(events, "event"), users, events };
}

/** Stripe: how much money the failed charges were for, plus a little per failure. */
export function paymentsImpact(count: number, amountMinor: number, currency: string): Impact {
  // Scored in the currency's own units. Converting rates would need another API, and most apps bill in one currency.
  const money = fmtMoney(amountMinor, currency, true);
  return {
    score: toMajor(amountMinor, currency) * WEIGHT.dollar + count * WEIGHT.failedPayment,
    reason: `${money} at risk`,
    failures: count,
    money,
  };
}

/** PostHog: how many key events went missing against the usual rate. */
export function dropImpact(missing: number, event: string): Impact {
  const n = Math.max(0, Math.round(missing));
  return { score: n * WEIGHT.missingConversion, reason: `${fmtInt(n)} fewer ${event}` };
}

export function deployImpact(production: boolean): Impact {
  return production ? { score: WEIGHT.prodDeploy, reason: "Production" } : { score: WEIGHT.previewDeploy, reason: "Preview only" };
}

export function ciImpact(defaultBranch: boolean, branch: string): Impact {
  return defaultBranch ? { score: WEIGHT.defaultBranchCi, reason: `Blocks ${branch}` } : { score: WEIGHT.prBranchCi, reason: "PR branch" };
}
