import fs from "node:fs";
import type { BoardData, InboxItem, SeenBefore } from "../board/types";
import type { PreviousFix } from "../fix/context";
import { branchTip, git } from "../git";
import { allThreads, getEvents } from "../store";
import type { DiffFile, Thread } from "../types";
import { deploysOf, timelineThread } from "./incident";
import type { PostmortemInput } from "./postmortem";
import { seenBefore } from "./similar";
import { buildTimeline } from "./timeline";

/** Server only: what past fix threads left behind, read from the thread store and git. */

/** The agent's last message in a thread, which is usually its summary. */
export function lastSummary(threadId: string): string | undefined {
  const events = getEvents(threadId);
  for (let k = events.length - 1; k >= 0; k--) {
    const e = events[k];
    if (e.kind === "text" && e.text?.trim()) return e.text.trim();
  }
  return undefined;
}

function parseNumstat(out: string): DiffFile[] {
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...p] = line.split("\t");
      return { path: p.join("\t"), added: a === "-" ? 0 : Number(a), removed: r === "-" ? 0 : Number(r) };
    });
}

/**
 * The files a thread changed: its worktree against the starting commit while the worktree exists,
 * else its branch. Undefined when neither is still there. Read-only: nothing is staged or checked out.
 */
export async function changedFiles(t: Thread): Promise<DiffFile[] | undefined> {
  try {
    if (!t.archived && fs.existsSync(t.worktreePath)) return parseNumstat(await git(t.worktreePath, ["diff", "--numstat", t.baseRef]));
    if (!fs.existsSync(t.repoPath) || !(await branchTip(t.repoPath, t.branch))) return undefined;
    return parseNumstat(await git(t.repoPath, ["diff", "--numstat", t.baseRef, `refs/heads/${t.branch}`]));
  } catch {
    return undefined;
  }
}

/** The latest thread started from this item, which the inbox already shows as its fix state. */
function ownThread(item: InboxItem, threads: Thread[]) {
  return threads
    .filter((t) => t.source && (item.signal && t.source.signal ? t.source.signal === item.signal : t.source.service === item.service && t.source.itemId === item.id))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
}

/**
 * An earlier fix for a similar problem, with its summary and changed files, for the context pack.
 * The item's own match comes first; failing that, one for a related problem that started with it,
 * since an incident's evidence is shared (a payment spike's cause may be a crash fixed before).
 */
export async function previousFix(item: InboxItem, threads: Thread[] = allThreads(), related: InboxItem[] = []): Promise<PreviousFix | undefined> {
  let seen: SeenBefore | undefined;
  for (const i of [item, ...related.filter((r) => r.tone === "bad" || r.tone === "warn")]) {
    seen = seenBefore(i, threads, ownThread(i, threads)?.id);
    if (seen) break;
  }
  if (!seen) return undefined;
  const t = threads.find((x) => x.id === seen.threadId)!;
  return { seen, summary: lastSummary(t.id), files: await changedFiles(t), branch: t.branch };
}

/** The item a thread was started from: live from the board if it's still there, else as it was saved. */
export function sourceItem(t: Thread, inbox: InboxItem[]): InboxItem | undefined {
  const s = t.source;
  if (!s) return undefined;
  const live = inbox.find((i) => (s.signal && i.signal === s.signal) || (i.service === s.service && i.id === s.itemId));
  if (live) return live;
  return {
    id: s.itemId,
    service: s.service,
    tone: "bad",
    title: s.title,
    detail: s.detail,
    at: s.at ?? t.createdAt,
    since: s.since,
    href: s.href,
    kind: s.kind,
    signal: s.signal,
    impact: s.impact,
    where: s.where,
  };
}

/**
 * Everything a postmortem needs, from local data only. For a thread, its incident if it's fixing the
 * current one, else its own source item. For the incident, its fix thread if one has started.
 */
export async function postmortemInput(
  target: { threadId?: string },
  data: BoardData,
  threads: Thread[],
  now: number,
): Promise<PostmortemInput | { error: string }> {
  const inc = data.incident;
  const t = target.threadId ? threads.find((x) => x.id === target.threadId) : inc?.fix ? threads.find((x) => x.id === inc.fix?.threadId) : undefined;
  if (target.threadId && !t) return { error: "No such thread." };
  if (!target.threadId && !inc) return { error: "There's no incident on the board right now." };

  const thread = t
    ? { id: t.id, title: t.title, summary: lastSummary(t.id), pr: t.pr, branch: t.branch, files: await changedFiles(t), verify: t.verify }
    : undefined;
  if (inc && (!target.threadId || inc.fix?.threadId === target.threadId)) {
    return { title: inc.top.title, items: inc.all, timeline: inc.timeline, sha: inc.sha, commitMessage: inc.commit, thread, now };
  }
  if (!t) return { error: "No such thread." };
  const item = sourceItem(t, data.inbox);
  const items = item ? [item] : [];
  const timeline = buildTimeline({ items, sha: item?.refs?.sha, deploys: deploysOf(data.snapshots), thread: timelineThread(t), now });
  return { title: item?.title ?? t.title.replace(/^Fix:\s*/, ""), items, timeline, sha: item?.refs?.sha, thread, now };
}
