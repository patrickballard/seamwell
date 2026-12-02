import type { CodeRef, InboxItem, SeenBefore, ServiceId } from "../board/types";
import type { Thread } from "../types";

/**
 * Similar past problems: when something shows up in the inbox, look through earlier fix threads
 * (archived or not) for the same signal or a problem that looks the same. Deterministic and local.
 *
 * Two problems match when, in order of strength:
 * - they're the same signal (score 1)
 * - Sentry blames the same top in-app stack frame (0.9) or the same culprit (0.85)
 * - CI fails in the same workflow (0.8)
 * - their titles share most of their words: Jaccard overlap of at least 0.6, with three or more
 *   words in common (score = overlap × 0.8)
 *
 * A match needs a score of at least MATCH.
 */

export const MATCH = 0.6;

/** What a problem looks like for matching: an inbox item, or the item a thread was started from. */
export interface Problem {
  service: ServiceId;
  title: string;
  signal?: string;
  where?: CodeRef;
}

const PREFIX = /^(fix:\s*)?(regressed|escalating|new|fatal):\s*/i;
const STOP = new Set(["the", "and", "for", "with", "from", "into", "this", "that", "was", "are", "not", "properties", "cannot", "read", "reading", "failed", "error"]);

/** Lowercase words worth comparing: no status prefix, ids, hex, numbers or very short words. */
export function tokens(title: string): Set<string> {
  const words = title
    .replace(PREFIX, "")
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3 && !/\d/.test(w) && !STOP.has(w));
  return new Set(words);
}

export function overlap(a: string, b: string): { score: number; shared: number } {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return { score: 0, shared: 0 };
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return { score: shared / (x.size + y.size - shared), shared };
}

/** Strips path prefixes Sentry adds (app:///, webpack:///, ./) so the same file compares equal. */
export function normFile(f: string | undefined): string | undefined {
  if (!f) return undefined;
  const v = f.trim().replace(/^[a-z]+:\/\/\/?/i, "").replace(/^(\.\/|~\/|\/)+/, "").replace(/\?.*$/, "");
  return v || undefined;
}

/** "github:ci:main:CI" → "CI": the workflow, whatever the branch. */
export function workflowOf(p: Problem): string | undefined {
  if (p.where?.workflow) return p.where.workflow;
  const m = p.signal?.match(/^(github|gitlab):(?:ci|pipeline):[^:]+:(.+)$/);
  return m?.[2];
}

export function similarity(a: Problem, b: Problem): { score: number; why: string } | null {
  if (a.signal && a.signal === b.signal) return { score: 1, why: "Same signal" };
  const fa = normFile(a.where?.file);
  const fb = normFile(b.where?.file);
  if (fa && fa === fb) {
    const fn = a.where?.fn && a.where.fn === b.where?.fn ? ` in ${a.where.fn}` : "";
    return { score: 0.9, why: `Same top stack frame (${fa}${fn})` };
  }
  const ca = a.where?.culprit?.trim();
  if (ca && ca === b.where?.culprit?.trim()) return { score: 0.85, why: `Same culprit (${ca})` };
  const wa = workflowOf(a);
  if (wa && a.service === b.service && wa === workflowOf(b)) return { score: 0.8, why: `Same CI workflow (${wa})` };
  const o = overlap(a.title, b.title);
  if (o.shared >= 3 && o.score >= MATCH) return { score: o.score * 0.8, why: "Similar title" };
  return null;
}

function problemOf(t: Thread): Problem | undefined {
  const s = t.source;
  if (!s) return undefined;
  return { service: s.service, title: s.title || t.title, signal: s.signal, where: s.where };
}

/** When a thread's fix was confirmed, if it was. */
export function fixedAt(t: Thread): number | undefined {
  return t.verify?.state === "fixed" ? t.verify.changedAt : undefined;
}

/**
 * The best earlier fix thread for this item, or undefined. `exclude` is the item's own fix thread,
 * which the inbox already shows as its fix state. Ties go to the most recent thread.
 */
export function seenBefore(item: InboxItem, threads: Thread[], exclude?: string): SeenBefore | undefined {
  const me: Problem = { service: item.service, title: item.title, signal: item.signal, where: item.where };
  let best: { t: Thread; score: number; why: string } | undefined;
  for (const t of threads) {
    if (t.id === exclude || t.createdAt > item.at) continue;
    const p = problemOf(t);
    if (!p) continue;
    const m = similarity(me, p);
    if (!m || m.score < MATCH) continue;
    if (!best || m.score > best.score || (m.score === best.score && t.createdAt > best.t.createdAt)) best = { t, ...m };
  }
  if (!best) return undefined;
  const t = best.t;
  const fixed = fixedAt(t);
  const since = fixed ?? t.createdAt;
  // Every later thread for a problem like that one (up to this item), plus this item if it appeared after the fix.
  const base = problemOf(t)!;
  const later = threads.filter(
    (o) => o.id !== t.id && o.id !== exclude && o.createdAt > since && o.createdAt <= item.at && problemOf(o) && (similarity(base, problemOf(o)!)?.score ?? 0) >= MATCH,
  ).length;
  const comebacks = later + ((item.since ?? item.at) > since ? 1 : 0);
  return {
    threadId: t.id,
    title: t.title,
    at: since,
    fixed: fixed !== undefined,
    ...(t.pr ? { pr: { number: t.pr.number, url: t.pr.url } } : {}),
    comebacks,
    why: best.why,
  };
}
