import { isSpike } from "../board/connectors/stripe";
import type { Reading, ServiceId, ServiceSnapshot } from "../board/types";
import { DAY, HOUR, startOfDayUTC } from "../board/util";
import type { Thread, ThreadSource, Verification } from "../types";

/**
 * Fix verification. Once a fix thread is archived or its branch is merged, every board refresh
 * compares the signal it was started from against what the services say now:
 *
 * - Sentry issue: fixed once it has gone an hour with no events after the first production deploy
 *   that followed the fix (or after the fix itself when Vercel isn't connected). Any event after
 *   that deploy means it's still happening.
 * - CI workflow / Vercel deploy: the first run or deploy after the fix decides it, and later ones
 *   can flip it back.
 * - Stripe failed payments: after six hours, fixed if failures since the fix are below spike rate.
 *   Three or more failures at spike rate mark it still happening sooner.
 * - PostHog key event: fixed when a full day after the fix is back within 25% of the baseline
 *   from before the drop.
 *
 * - Newer connectors: runs (deploys, pipelines, health checks) work like CI; an alert or incident is
 *   fixed once the service reports it resolved, and still happening if it fires after the fix.
 *
 * A fixed signal that comes back is "still happening" again, which offers to continue the thread.
 */

export const QUIET = HOUR;
/** How long after a deploy goes live an event can still come from the deploy it replaced. */
const SETTLE = 2 * 60_000;
export const PAYMENTS_WINDOW = 6 * HOUR;
/** A key event counts as recovered at 75% of its pre-drop daily average. */
export const RECOVERED = 0.75;

export type Verdict = Pick<Verification, "state" | "reason">;

/**
 * Signals Seamwell knows how to check. Stale PRs and "deploy is live" have none. The newer
 * connectors only give a signal to items they report readings for, so any of theirs can be checked.
 */
export function verifiable(src: ThreadSource | undefined): src is ThreadSource & { signal: string } {
  if (!src?.signal) return false;
  if (/^(sentry|github:ci|vercel|stripe|posthog):/.test(src.signal)) return true;
  return !/^(github|sentry|vercel|stripe|posthog):/.test(src.signal) && src.signal.includes(":");
}

/** The service a signal is read from. */
export function signalService(signal: string): ServiceId {
  return signal.split(":")[0] as ServiceId;
}

function runsLabel(signal: string, label?: string) {
  if (label) return { thing: label, where: "" };
  if (signal === "vercel:production") return { thing: "production deploy", where: "" };
  if (signal.startsWith("vercel:branch:")) return { thing: "preview build", where: ` on ${signal.slice("vercel:branch:".length)}` };
  const [, , branch, ...wf] = signal.split(":");
  return { thing: `${wf.join(":")} run`, where: ` on ${branch}` };
}

export interface JudgeInput {
  source: ThreadSource & { signal: string };
  since: number;
  /** Every connected service's readings, merged. */
  readings: Record<string, Reading>;
  /** Services whose last fetch worked. */
  ok: Set<ServiceId>;
  now: number;
}

/** What the evidence says right now. `null` when the service couldn't be read, so the last verdict stands. */
export function judge({ source, since, readings, ok, now }: JudgeInput): Verdict | null {
  const signal = source.signal;
  const service = signalService(signal);
  if (!ok.has(service)) return null;
  const r = readings[signal];

  if (service === "sentry") {
    let deployAt = since;
    let after = "the fix";
    if (ok.has("vercel")) {
      const prod = readings["vercel:production"];
      const deploy = prod?.type === "runs" ? prod.runs.find((d) => d.ok && d.at >= since) : undefined;
      if (!deploy) return { state: "watching", reason: "Waiting for a production deploy after the fix." };
      // From when the deploy started serving, not when its build began: the old one serves until then.
      deployAt = deploy.live ?? deploy.at;
      after = "the fix deployed";
    }
    // Requests already running on the old deploy can still fail for a moment after the switch; an
    // event in that window isn't the fix failing. One that keeps happening is caught after it.
    if (r?.type === "issue" && r.lastSeen > deployAt + SETTLE) return { state: "still", reason: `Sentry saw it again after ${after}.` };
    if (now - deployAt < QUIET) {
      return { state: "watching", reason: `No events since ${after}. Seamwell calls it fixed after an hour without one.` };
    }
    return { state: "fixed", reason: r ? `No events in the hour since ${after}.` : `Sentry no longer lists it as unresolved.` };
  }

  if (signal.startsWith("github:ci:") || service === "vercel" || r?.type === "runs") {
    const { thing, where } = runsLabel(signal, r?.type === "runs" ? r.label : undefined);
    const runs = r?.type === "runs" ? r.runs.filter((x) => x.at > since) : [];
    const last = runs[runs.length - 1];
    if (!last) return { state: "watching", reason: `Waiting for the next ${thing}${where}.` };
    return last.ok
      ? { state: "fixed", reason: `The latest ${thing}${where} passed.` }
      : { state: "still", reason: `The latest ${thing}${where} failed again.` };
  }

  if (service === "stripe") {
    if (r?.type !== "failures") return { state: "fixed", reason: "No failed payments since the fix." };
    const count = r.times.filter((t) => t > since).length;
    const hours = Math.min(24, Math.max(QUIET / HOUR, (now - since) / HOUR));
    const spiking = count >= 3 && isSpike((count / hours) * 24, r.usualPerDay);
    if (spiking) return { state: "still", reason: "Payments are still failing at spike rate since the fix." };
    if (now - since < PAYMENTS_WINDOW) {
      return { state: "watching", reason: "Checking the failure rate for six hours after the fix." };
    }
    return { state: "fixed", reason: "Failed payments are back below spike rate." };
  }

  if (service === "posthog" || r?.type === "daily") {
    if (r?.type !== "daily") return null;
    const kind = signal.split(":")[1] ?? "count";
    const name = signal.startsWith("posthog:key:")
      ? signal.slice("posthog:key:".length)
      : service === "posthog"
        ? "Pageviews"
        : kind.charAt(0).toUpperCase() + kind.slice(1).replace(/-/g, " ");
    const baseline = source.baseline ?? r.baseline;
    const firstFullDay = startOfDayUTC(since) + DAY;
    const days = r.days.filter((d) => d.start >= firstFullDay);
    const last = days[days.length - 1];
    if (!last) return { state: "watching", reason: `Waiting for a full day of ${name} after the fix.` };
    return last.count >= RECOVERED * baseline
      ? { state: "fixed", reason: `${name} is back within 25% of its usual daily count.` }
      : { state: "still", reason: `${name} is still more than 25% below its usual daily count.` };
  }

  // Newer connectors: an alert or incident is fixed once the service reports it resolved.
  if (r?.type === "issue") {
    if (r.resolved) return { state: "fixed", reason: "It's resolved." };
    if (r.lastSeen > since) return { state: "still", reason: "It fired again after the fix." };
    return { state: "watching", reason: "Still open. Waiting for it to resolve." };
  }
  if (!r && !/^(github|vercel|stripe|posthog):/.test(signal)) {
    return { state: "watching", reason: "Waiting for the next reading." };
  }

  return null;
}

/** Merges every working snapshot's readings, and lists which services answered. */
export function readingsOf(snapshots: ServiceSnapshot[]) {
  const readings: Record<string, Reading> = {};
  const ok = new Set<ServiceId>();
  for (const s of snapshots) {
    if (!s.ok) continue;
    ok.add(s.service);
    Object.assign(readings, s.readings ?? {});
  }
  return { readings, ok };
}

/**
 * The next verification for a thread, or `undefined` when nothing changed. Only threads that are
 * archived or merged (they already have `verify`) are checked.
 */
export function nextVerification(t: Thread, snapshots: ServiceSnapshot[], now: number): Verification | undefined {
  if (!t.verify || !verifiable(t.source)) return undefined;
  const { readings, ok } = readingsOf(snapshots);
  const v = judge({ source: t.source, since: t.verify.since, readings, ok, now });
  if (!v) return undefined;
  const prev = t.verify;
  // A fix that held and then broke is a regression: say so, since it's the case that needs you most.
  const reason = v.state === "still" && (prev.state === "fixed" || prev.reason.startsWith("Came back")) ? `Came back after it was fixed. ${v.reason}` : v.reason;
  if (v.state === prev.state && reason === prev.reason) return undefined;
  return { ...prev, state: v.state, reason, changedAt: v.state === prev.state ? prev.changedAt : now };
}

/**
 * Starts watching: the thread was archived or its branch merged. `since` is when the fix landed:
 * the pull request's merge time when GitHub reports one. Seamwell only notices a merge on its next
 * look, and a deploy that started in between (Vercel builds on merge) must still count as the fix's.
 */
export function startWatching(t: Thread, trigger: Verification["trigger"], now: number, since = now): Verification | undefined {
  if (!verifiable(t.source)) return undefined;
  return { state: "watching", since: Math.min(since, now), trigger, reason: "Waiting for the first check.", changedAt: now };
}
