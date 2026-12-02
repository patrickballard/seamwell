import type { DeployRecord, InboxItem, ServiceId, Tone } from "../board/types";
import type { Thread } from "../types";

/**
 * An incident's timeline, in time order: the suspect commit, production deploys, each signal's
 * first bad reading, the fix thread, its pull request, the deploy that shipped the fix and the
 * verification result. Built only from what the board and the thread already know.
 */

export type TimelineKind = "commit" | "deploy" | "signal" | "thread" | "pr-opened" | "pr-merged" | "fix-deploy" | "verify";

export interface TimelineEntry {
  at: number;
  kind: TimelineKind;
  title: string;
  detail?: string;
  tone?: Tone;
  service?: ServiceId;
  href?: string;
}

/** A production deploy and the service it came from. */
export type ServiceDeploy = DeployRecord & { service: ServiceId };

/** The parts of a fix thread the timeline reads. */
export type TimelineThread = Pick<Thread, "id" | "title" | "createdAt" | "pushedAt" | "pr" | "verify">;

export interface TimelineInput {
  /** The incident's items (or a thread's source item). */
  items: InboxItem[];
  sha?: string;
  commitMessage?: string;
  deploys: ServiceDeploy[];
  thread?: TimelineThread;
  now: number;
  /** How far before the first signal to show deploys. */
  lookback?: number;
}

const HOUR = 3_600_000;
const NAMES: Partial<Record<ServiceId, string>> = { vercel: "Vercel", netlify: "Netlify", render: "Render", cloudflare: "Cloudflare Pages" };
const short = (sha?: string) => sha?.slice(0, 7);

export function buildTimeline({ items, sha, commitMessage, deploys: every, thread, now, lookback = 24 * HOUR }: TimelineInput): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  // When the suspect commit shipped somewhere, only that project's deploys tell the story; other
  // sites and services deploying the same day are noise.
  const shipped = sha ? every.find((d) => d.sha === sha) : undefined;
  const deploys = shipped ? every.filter((d) => d.service === shipped.service && d.project?.id === shipped.project?.id) : every;
  const problems = items.filter((i) => (i.tone === "bad" || i.tone === "warn") && !i.kind?.endsWith(".live"));
  const firstBad = Math.min(...problems.map((i) => i.since ?? i.at), thread?.createdAt ?? Infinity, now);

  // The suspect commit: when it was first seen anywhere (a CI run or a deploy of it).
  if (sha) {
    const seen = [
      ...items.filter((i) => i.refs?.sha === sha).map((i) => i.since ?? i.at),
      ...deploys.filter((d) => d.sha === sha).map((d) => d.at),
    ];
    if (seen.length) {
      out.push({ at: Math.min(...seen), kind: "commit", title: `Suspect commit ${short(sha)}`, detail: commitMessage ?? deploys.find((d) => d.sha === sha)?.message, tone: "neutral" });
    }
  }

  // Production deploys from a day before the first sign of trouble, up to now. The one that shipped
  // the fix is marked separately below.
  // A confirmed fix closes the story: later deploys aren't part of it.
  const v = thread?.verify;
  const end = v?.state === "fixed" ? v.changedAt : now;
  const fixDeploy = v ? [...deploys].filter((d) => d.ok && d.at >= v.since && d.at <= end).sort((a, b) => a.at - b.at)[0] : undefined;
  const shown = deploys
    .filter((d) => d !== fixDeploy && d.at >= firstBad - lookback && d.at <= end)
    .sort((a, b) => b.at - a.at)
    .slice(0, 4);
  for (const d of shown) {
    out.push({
      at: d.at,
      kind: "deploy",
      title: d.ok ? `Deployed to production${d.sha === sha && sha ? " (suspect commit)" : ""}` : "Production deploy failed",
      detail: [NAMES[d.service] ?? d.service, d.message, short(d.sha)].filter(Boolean).join(" · "),
      tone: d.ok ? "info" : "bad",
      service: d.service,
      href: d.href,
    });
  }

  for (const i of problems) {
    out.push({ at: i.since ?? i.at, kind: "signal", title: i.title, detail: "First bad reading", tone: i.tone, service: i.service, href: i.href });
  }

  if (thread) {
    out.push({ at: thread.createdAt, kind: "thread", title: "Fix thread started", detail: thread.title, tone: "info", href: `#${thread.id}` });
    if (thread.pr) {
      out.push({ at: thread.pushedAt ?? thread.createdAt, kind: "pr-opened", title: `Pull request #${thread.pr.number} opened`, tone: "info", href: thread.pr.url });
    }
    if (v?.trigger === "merged" || thread.pr?.state === "merged") {
      const at = v?.trigger === "merged" ? v.since : undefined;
      if (at !== undefined) out.push({ at, kind: "pr-merged", title: thread.pr ? `Pull request #${thread.pr.number} merged` : "Fix merged", tone: "ok", href: thread.pr?.url });
    }
    if (fixDeploy) {
      out.push({
        at: fixDeploy.at,
        kind: "fix-deploy",
        title: "Fix deployed to production",
        detail: [NAMES[fixDeploy.service] ?? fixDeploy.service, fixDeploy.message, short(fixDeploy.sha)].filter(Boolean).join(" · "),
        tone: "ok",
        service: fixDeploy.service,
        href: fixDeploy.href,
      });
    }
    if (v && v.state !== "watching") {
      out.push({ at: v.changedAt, kind: "verify", title: v.state === "fixed" ? "Verified fixed" : "Still happening after the fix", detail: v.reason, tone: v.state === "fixed" ? "ok" : "bad", href: `#${thread.id}` });
    } else if (v) {
      out.push({ at: v.since, kind: "verify", title: "Checking the fix", detail: v.reason, tone: "info", href: `#${thread.id}` });
    }
  }

  // Stable: entries at the same moment keep the order they were added in (cause before effect).
  return out.map((e, idx) => ({ e, idx })).sort((a, b) => a.e.at - b.e.at || a.idx - b.idx).map((x) => x.e);
}
