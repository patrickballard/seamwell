import { getConfig } from "./config";
import { betterstack } from "./connectors/betterstack";
import { clerk } from "./connectors/clerk";
import { cloudflare } from "./connectors/cloudflare";
import { datadog } from "./connectors/datadog";
import { github } from "./connectors/github";
import { gitlab } from "./connectors/gitlab";
import { lemonsqueezy } from "./connectors/lemonsqueezy";
import { linear } from "./connectors/linear";
import { netlify } from "./connectors/netlify";
import { pagerduty } from "./connectors/pagerduty";
import { plausible } from "./connectors/plausible";
import { posthog } from "./connectors/posthog";
import { render } from "./connectors/render";
import { sentry } from "./connectors/sentry";
import { stripe } from "./connectors/stripe";
import { supabase } from "./connectors/supabase";
import { vercel } from "./connectors/vercel";
import { DEMO_CONFIG, demoHttp } from "./fixtures";
import type { Prefs } from "../prefs";
import type { BoardData, Connector, ItemKind, Http, InboxItem, ServiceId, ServiceSnapshot, Tone } from "./types";
import { DAY, liveHttp } from "./util";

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

/** Runs one connector and never throws: a failure becomes a snapshot with `ok: false`. */
export async function runConnector(c: Connector, cfg: Record<string, string>, http: Http, now = Date.now()): Promise<ServiceSnapshot> {
  try {
    const r = await c.fetch(cfg, http, now);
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
    };
  } catch (e) {
    return {
      service: c.id,
      label: c.label,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      fetchedAt: now,
      metrics: [],
      items: [],
    };
  }
}

const g = globalThis as unknown as {
  __swBoardCache?: Map<ServiceId, ServiceSnapshot>;
  __swBoardInflight?: Map<ServiceId, Promise<ServiceSnapshot>>;
};
const cache = (g.__swBoardCache ??= new Map());
const inflight = (g.__swBoardInflight ??= new Map());

export function configFor(id: ServiceId) {
  return DEMO ? DEMO_CONFIG[id] ?? BY_ID[id]?.demo?.config : getConfig(id);
}

/** Demo-mode HTTP for one connector: its own sample data, or the shared fixtures for the first five. */
export function demoHttpFor(c: Connector, now: number): Http {
  const own = c.demo;
  return own ? async (url) => own.http(url, now) : demoHttp(now);
}

/** Cached for a minute so the board can refresh often without hammering the APIs. */
async function snapshot(c: Connector, force: boolean): Promise<ServiceSnapshot | null> {
  const cfg = configFor(c.id);
  if (!cfg) return null;
  const hit = cache.get(c.id);
  if (!force && hit && Date.now() - hit.fetchedAt < TTL) return hit;
  let p = inflight.get(c.id);
  if (!p) {
    const now = Date.now();
    p = runConnector(c, cfg, DEMO ? demoHttpFor(c, now) : liveHttp, now).finally(() => inflight.delete(c.id));
    inflight.set(c.id, p);
  }
  const snap = await p;
  cache.set(c.id, snap);
  return snap;
}

export function invalidate(id: ServiceId) {
  cache.delete(id);
}

const ONGOING: ReadonlySet<ItemKind> = new Set<ItemKind>([
  "datadog.monitor-alert",
  "datadog.monitor-warn",
  "betterstack.monitor-down",
  "betterstack.incident",
  "pagerduty.incident",
  "supabase.unhealthy",
  "render.suspended",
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
export const DEMO_STACK: ServiceId[] = ["github", "vercel", "sentry", "datadog", "pagerduty", "betterstack", "linear", "stripe", "posthog", "supabase"];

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
