import type { InboxItem, SeenBefore, ServiceId, ServiceSnapshot } from "../board/types";
import type { Thread } from "../types";
import { suggestRollback, type RollbackSuggestion } from "./rollback";
import { buildTimeline, type ServiceDeploy, type TimelineEntry, type TimelineThread } from "./timeline";

/** Problems in several tools that started together, as one story. */
export interface Incident {
  top: InboxItem;
  steps: InboxItem[];
  /** Every problem in the incident, including later ones from a tool already in `steps`. */
  all: InboxItem[];
  tools: ServiceId[];
  sha?: string;
  commit?: string;
  start: number;
}

/** What the incident card shows, built on the server on each board refresh. */
export interface IncidentView extends Incident {
  timeline: TimelineEntry[];
  rollback?: RollbackSuggestion;
  seen?: SeenBefore;
  /** The thread fixing it, if one has started. */
  fix?: { threadId: string; title: string; state: NonNullable<InboxItem["fix"]>["state"] };
}

const WINDOW = 3 * 3_600_000;
const urgent = (i: InboxItem) => i.tone === "bad" || i.tone === "warn";

/**
 * Problems in different tools that started together are usually one problem. The worst item anchors
 * it; anything serious within three hours of it, or sharing its commit, joins it, along with the
 * production deploy that shipped just before. Shown only when at least two tools agree.
 */
export function findIncident(all_: InboxItem[]): Incident | null {
  // A problem whose fix Seamwell has confirmed isn't part of a live incident, even while its old
  // events still make it look busy.
  const inbox = all_.filter((i) => i.fix?.state !== "fixed");
  const top = inbox.find((i) => i.tone === "bad");
  if (!top) return null;
  const shas = new Set(inbox.filter((i) => urgent(i) && Math.abs(i.at - top.at) <= WINDOW).flatMap((i) => (i.refs?.sha ? [i.refs.sha] : [])));
  // Serious problems in the window, plus anything pointing at the same commit. Warnings in the
  // window alone are usually unrelated noise, so they stay in the inbox but out of the story.
  const related = inbox.filter(
    (i) => (i.tone === "bad" && Math.abs(i.at - top.at) <= WINDOW) || (urgent(i) && !!i.refs?.sha && shas.has(i.refs.sha)),
  );
  const deploy = inbox
    .filter((i) => i.kind?.endsWith(".live") && i.at <= top.at + WINDOW && top.at - i.at <= 24 * 3_600_000)
    .sort((a, b) => b.at - a.at)[0];
  const all = [...(deploy ? [deploy] : []), ...related].sort((a, b) => a.at - b.at);
  const tools = [...new Set(all.map((s) => s.service))];
  if (tools.length < 2) return null;
  // One step per tool (its first sign of trouble), so the story reads as a sequence of tools.
  const seen = new Set<ServiceId>();
  const steps = all.filter((s) => !seen.has(s.service) && seen.add(s.service));
  const sha = deploy?.refs?.sha ?? related.find((i) => i.refs?.sha)?.refs?.sha;
  const commit = deploy?.detail?.split(" · ")[0];
  return { top, steps, all, tools, sha, commit, start: Math.min(...all.map((i) => i.since ?? i.at)) };
}

/** Every connected tool's production deploys, tagged with the tool. */
export function deploysOf(snapshots: ServiceSnapshot[]): ServiceDeploy[] {
  return snapshots.flatMap((s) => (s.ok ? (s.deploys ?? []).map((d) => ({ ...d, service: s.service })) : []));
}

export function timelineThread(t: Thread): TimelineThread {
  return { id: t.id, title: t.title, createdAt: t.createdAt, pushedAt: t.pushedAt, pr: t.pr, verify: t.verify };
}

/** The incident plus its timeline, a rollback suggestion and any similar past fix. */
export function describeIncident(inbox: InboxItem[], snapshots: ServiceSnapshot[], threads: Thread[], now: number): IncidentView | undefined {
  const inc = findIncident(inbox);
  if (!inc) return undefined;
  const deploys = deploysOf(snapshots);
  const fixed = inc.all.find((i) => i.fix && i === inc.top) ?? inc.all.find((i) => i.fix);
  const thread = fixed?.fix ? threads.find((t) => t.id === fixed.fix!.threadId) : undefined;
  const live = inc.all.find((i) => i.kind?.endsWith(".live"));
  const timeline = buildTimeline({ items: inc.all, sha: inc.sha, commitMessage: inc.commit, deploys, thread: thread && timelineThread(thread), now });
  const rollback = suggestRollback(deploys, inc.sha, live?.id.replace(/^[a-z]+-/, ""));
  const seen = inc.top.seen ?? inc.all.find((i) => i.seen)?.seen;
  return {
    ...inc,
    timeline,
    ...(rollback ? { rollback } : {}),
    ...(seen ? { seen } : {}),
    ...(fixed?.fix ? { fix: { threadId: fixed.fix.threadId, title: fixed.fix.title, state: fixed.fix.state } } : {}),
  };
}
