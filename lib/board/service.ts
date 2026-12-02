import { getConfig } from "./config";
import { betterstack } from "./connectors/betterstack";
import { baseten } from "./connectors/baseten";
import { clerk } from "./connectors/clerk";
import { cloudflare } from "./connectors/cloudflare";
import { datadog } from "./connectors/datadog";
import { github } from "./connectors/github";
import { gitlab } from "./connectors/gitlab";
import { huggingface } from "./connectors/huggingface";
import { lemonsqueezy } from "./connectors/lemonsqueezy";
import { linear } from "./connectors/linear";
import { netlify } from "./connectors/netlify";
import { pagerduty } from "./connectors/pagerduty";
import { plausible } from "./connectors/plausible";
import { posthog } from "./connectors/posthog";
import { render } from "./connectors/render";
import { replicate } from "./connectors/replicate";
import { runpod } from "./connectors/runpod";
import { sentry } from "./connectors/sentry";
import { stripe } from "./connectors/stripe";
import { supabase } from "./connectors/supabase";
import { vercel } from "./connectors/vercel";
import { DEMO_CONFIG, demoHttp } from "./fixtures";
import type { Prefs } from "../prefs";
import { DriftError, isDrift } from "./shape";
import type { BoardData, CallRecord, Connector, ErrorKind, FetchResult, ItemKind, Http, InboxItem, RunRecord, ServiceId, ServiceSnapshot, Tone } from "./types";
import { DAY, HttpError, makeLiveHttp, traceHttp } from "./util";
import { exhausted, paceMs } from "./pace";
import { freshConfig } from "../oauth/refresh";

/** In catalogue order (lib/board/catalog.ts), which is the board's order until someone picks their own. */
export const CONNECTORS: Connector[] = [
  github,
  gitlab,
  vercel,
  netlify,
  cloudflare,
  render,
  sentry,
  datadog,
  betterstack,
  pagerduty,
  linear,
  supabase,
  clerk,
  replicate,
  runpod,
  huggingface,
  baseten,
  stripe,
  lemonsqueezy,
  posthog,
  plausible,
];
const BY_ID = Object.fromEntries(CONNECTORS.map((c) => [c.id, c])) as Record<ServiceId, Connector>;

export const DEMO = process.env.SEAMWELL_DEMO === "1";
const TTL = 60_000;

export function connector(id: string): Connector | undefined {
  return BY_ID[id as ServiceId];
}

const BROKEN = /\bNaN\b|\bundefined\b|Invalid Date|Infinity/;

/**
 * Catches a connector that read a changed response without noticing: numbers that came out as NaN,
 * dates that didn't parse. Wrong numbers on the board are worse than an error.
 */
export function sanity(label: string, r: FetchResult) {
  for (const m of r.metrics) {
    if (BROKEN.test(m.value)) throw new DriftError(`${label} returned data Seamwell couldn't read: ${m.label} came out as "${m.value}". Seamwell probably needs an update for this.`);
    if (m.series?.some((n) => !Number.isFinite(n))) throw new DriftError(`${label} returned data Seamwell couldn't read: the ${m.label} chart has gaps that aren't numbers.`);
  }
  for (const i of r.items) {
    if (!Number.isFinite(i.at)) throw new DriftError(`${label} returned data Seamwell couldn't read: "${i.title}" has no valid time.`);
  }
  for (const [key, reading] of Object.entries(r.readings ?? {})) {
    const nums =
      reading.type === "issue"
        ? [reading.lastSeen]
        : reading.type === "runs"
          ? reading.runs.map((x) => x.at)
          : reading.type === "failures"
            ? [...reading.times, reading.usualPerDay]
            : [reading.baseline, reading.today, ...reading.days.flatMap((d) => [d.start, d.count])];
    if (nums.some((n) => !Number.isFinite(n))) throw new DriftError(`${label} returned data Seamwell couldn't read for ${key}.`);
  }
}

export function errorKind(e: unknown): ErrorKind {
  if (isDrift(e)) return "drift";
  if (e instanceof HttpError) return e.status === 401 || e.status === 403 ? "auth" : e.status === 429 ? "rate" : "other";
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError" || /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET/.test(e.message + String((e as { cause?: unknown }).cause ?? "")))) return "network";
  return "other";
}

/** Runs one connector and never throws: a failure becomes a snapshot with `ok: false`. */
export async function runConnector(c: Connector, cfg: Record<string, string>, http: Http, now = Date.now()): Promise<ServiceSnapshot> {
  try {
    const r = await c.fetch(cfg, http, now);
    sanity(c.label, r);
    return {
      service: c.id,
      label: c.label,
      ok: true,
      fetchedAt: now,
      badge: r.badge,
      href: r.href,
      metrics: r.metrics,
      items: r.items.map((i) => ({ ...i, service: c.id })),
      readings: r.readings,
      ...(r.deploys ? { deploys: r.deploys.filter((d) => Number.isFinite(d.at)).slice(0, 25) } : {}),
    };
  } catch (e) {
    return {
      service: c.id,
      label: c.label,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      errorKind: errorKind(e),
      fetchedAt: now,
      metrics: [],
      items: [],
    };
  }
}

const g = globalThis as unknown as {
  __swBoardCache?: Map<ServiceId, ServiceSnapshot>;
  __swBoardInflight?: Map<ServiceId, Promise<ServiceSnapshot>>;
  __swRuns?: Map<ServiceId, RunRecord>;
};
const cache = (g.__swBoardCache ??= new Map());
const inflight = (g.__swBoardInflight ??= new Map());
const runs = (g.__swRuns ??= new Map());

/** Runs a connector and keeps a record of its requests for Inspect. */
export async function runRecorded(c: Connector, cfg: Record<string, string>, now = Date.now()): Promise<ServiceSnapshot> {
  const calls: CallRecord[] = [];
  const http = DEMO ? traceHttp(demoHttpFor(c, now), calls) : makeLiveHttp(calls);
  const t0 = Date.now();
  const snap = await runConnector(c, cfg, http, now);
  runs.set(c.id, { service: c.id, at: now, ms: Date.now() - t0, ok: snap.ok, error: snap.error, errorKind: snap.errorKind, demo: DEMO, calls });
  return snap;
}

/** The latest run of a connector, or undefined before its first refresh. */
export function lastRun(id: ServiceId): RunRecord | undefined {
  return runs.get(id);
}

export function configFor(id: ServiceId) {
  return DEMO ? DEMO_CONFIG[id] ?? BY_ID[id]?.demo?.config : getConfig(id);
}

/** Demo-mode HTTP for one connector: its own sample data, or the shared fixtures for the first five. */
export function demoHttpFor(c: Connector, now: number): Http {
  const own = c.demo;
  return own ? async (url) => own.http(url, now) : demoHttp(now);
}

/**
 * Cached for a minute so the board can refresh often without hammering the APIs. When a tool's rate
 * limit is running low the cache is kept longer (see pace.ts), and Refresh doesn't skip it then:
 * only `explicit` (Inspect's rerun of one tool) does, and not even that once the requests are used up.
 */
async function snapshot(c: Connector, force: boolean, explicit = false): Promise<ServiceSnapshot | null> {
  const cfg = configFor(c.id);
  if (!cfg) return null;
  const hit = cache.get(c.id);
  const last = runs.get(c.id);
  const now0 = Date.now();
  const ttl = last && !DEMO ? paceMs(last.calls, now0) : TTL;
  const spent = !!last && !DEMO && exhausted(last.calls, now0);
  const fresh = !!hit && now0 - hit.fetchedAt < ttl;
  if (fresh && (!force || spent || (ttl > TTL && !explicit))) return hit;
  let p = inflight.get(c.id);
  if (!p) {
    const now = Date.now();
    p = freshConfig(c, cfg, now)
      .then(
        (fresh) => runRecorded(c, fresh, now),
        // A signed-in token that can't be renewed: ask to sign in again, like a rejected token.
        (e): ServiceSnapshot => ({ service: c.id, label: c.label, ok: false, error: e instanceof Error ? e.message : String(e), errorKind: "auth", fetchedAt: now, metrics: [], items: [] }),
      )
      .finally(() => inflight.delete(c.id));
    inflight.set(c.id, p);
  }
  let snap = await p;
  // Rate-limited: keep showing the last good data, marked as stale, rather than an empty error card.
  const good = hit?.ok ? hit : undefined;
  if (!snap.ok && snap.errorKind === "rate" && good) {
    snap = { ...good, stale: { reason: snap.error ?? "Rate-limited.", since: good.stale?.since ?? good.fetchedAt }, fetchedAt: snap.fetchedAt };
  }
  cache.set(c.id, snap);
  return snap;
}

export function invalidate(id: ServiceId) {
  cache.delete(id);
}

/** Keeps a snapshot just fetched elsewhere (the connection test), so the board doesn't fetch it again. */
export function remember(snap: ServiceSnapshot) {
  cache.set(snap.service, snap);
}

/** Fetches one tool again now, skipping the cache unless its rate limit is used up. */
export async function refreshOne(c: Connector): Promise<ServiceSnapshot | null> {
  return snapshot(c, true, true);
}

const ONGOING: ReadonlySet<ItemKind> = new Set<ItemKind>([
  "datadog.monitor-alert",
  "datadog.monitor-warn",
  "betterstack.monitor-down",
  "betterstack.incident",
  "pagerduty.incident",
  "supabase.unhealthy",
  "render.suspended",
  "runpod.unhealthy",
  "runpod.backlog",
  "runpod.low-balance",
  "huggingface.endpoint-failed",
  "huggingface.endpoint-stuck",
]);

const RANK: Record<Tone, number> = { bad: 0, warn: 1, info: 2, ok: 3, neutral: 4 };

/** Worst tone first; within a tone, highest impact first (see lib/board/impact.ts); then newest. */
export function mergeInbox(snaps: ServiceSnapshot[], now = Date.now()): InboxItem[] {
  return snaps
    .flatMap((s) => s.items)
    // Old items age out after a week, except alerts and incidents that are still open: those stay until resolved.
    .filter((i) => now - i.at < 7 * DAY || (i.kind !== undefined && ONGOING.has(i.kind)))
    .sort((a, b) => RANK[a.tone] - RANK[b.tone] || (b.impact?.score ?? 0) - (a.impact?.score ?? 0) || b.at - a.at);
}

/** Every connected tool, whether or not it's on the board: fix verification needs them all. */
export async function board(force = false): Promise<BoardData> {
  const snaps = (await Promise.all(CONNECTORS.map((c) => snapshot(c, force)))).filter((s): s is ServiceSnapshot => !!s);
  const connected = snaps.map((s) => s.service);
  return { demo: DEMO, snapshots: snaps, inbox: mergeInbox(snaps), connected, stack: connected };
}

/** What demo mode shows before anyone customises it: the five originals plus a few of the newer tools. */
export const DEMO_STACK: ServiceId[] = ["github", "vercel", "sentry", "datadog", "pagerduty", "betterstack", "linear", "stripe", "posthog", "supabase", "replicate", "runpod"];

/** The tools on the board, in order: the saved choice, else every connected tool in catalogue order. */
export function stackOf(prefs: Prefs, connected: ServiceId[]): ServiceId[] {
  if (prefs.stack) return prefs.stack.filter((id) => BY_ID[id]);
  if (DEMO) return DEMO_STACK;
  return CONNECTORS.map((c) => c.id).filter((id) => connected.includes(id));
}

/** Narrows the board to the chosen tools and their order. Hidden tools' items leave the inbox too. */
export function applyPrefs(data: BoardData, prefs: Prefs): BoardData {
  const stack = stackOf(prefs, data.connected ?? []);
  const on = new Set(stack);
  const snapshots = data.snapshots.filter((s) => on.has(s.service)).sort((a, b) => stack.indexOf(a.service) - stack.indexOf(b.service));
  return { ...data, stack, snapshots, inbox: data.inbox.filter((i) => on.has(i.service)) };
}
