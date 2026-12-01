import { getConfig } from "./config";
import { github } from "./connectors/github";
import { posthog } from "./connectors/posthog";
import { sentry } from "./connectors/sentry";
import { stripe } from "./connectors/stripe";
import { vercel } from "./connectors/vercel";
import { DEMO_CONFIG, demoHttp } from "./fixtures";
import type { BoardData, Connector, Http, InboxItem, ServiceId, ServiceSnapshot, Tone } from "./types";
import { DAY, liveHttp } from "./util";

export const CONNECTORS: Connector[] = [github, vercel, sentry, stripe, posthog];
const BY_ID = Object.fromEntries(CONNECTORS.map((c) => [c.id, c])) as Record<ServiceId, Connector>;

export const DEMO = process.env.PATCHBAY_DEMO === "1";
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
  __pbBoardCache?: Map<ServiceId, ServiceSnapshot>;
  __pbBoardInflight?: Map<ServiceId, Promise<ServiceSnapshot>>;
};
const cache = (g.__pbBoardCache ??= new Map());
const inflight = (g.__pbBoardInflight ??= new Map());

export function configFor(id: ServiceId) {
  return DEMO ? DEMO_CONFIG[id] : getConfig(id);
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
    p = runConnector(c, cfg, DEMO ? demoHttp(now) : liveHttp, now).finally(() => inflight.delete(c.id));
    inflight.set(c.id, p);
  }
  const snap = await p;
  cache.set(c.id, snap);
  return snap;
}

export function invalidate(id: ServiceId) {
  cache.delete(id);
}

const RANK: Record<Tone, number> = { bad: 0, warn: 1, info: 2, ok: 3, neutral: 4 };

/** Worst tone first; within a tone, highest impact first (see lib/board/impact.ts); then newest. */
export function mergeInbox(snaps: ServiceSnapshot[], now = Date.now()): InboxItem[] {
  return snaps
    .flatMap((s) => s.items)
    .filter((i) => now - i.at < 7 * DAY)
    .sort((a, b) => RANK[a.tone] - RANK[b.tone] || (b.impact?.score ?? 0) - (a.impact?.score ?? 0) || b.at - a.at);
}

export async function board(force = false): Promise<BoardData> {
  const snaps = (await Promise.all(CONNECTORS.map((c) => snapshot(c, force)))).filter((s): s is ServiceSnapshot => !!s);
  return { demo: DEMO, snapshots: snaps, inbox: mergeInbox(snaps) };
}
