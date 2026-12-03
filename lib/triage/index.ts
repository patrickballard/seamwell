import fs from "node:fs";
import path from "node:path";
import { applyPrefs, board, configFor, DEMO } from "../board/service";
import { ensureDemoRepo } from "../demo-repo";
import { getPrefs } from "../prefs";
import { demoHttp } from "../board/fixtures";
import type { BoardData, InboxItem, ServiceSnapshot, Tone, WatchRow } from "../board/types";
import { liveHttp } from "../board/util";
import { branchTip, mergedInto } from "../git";
import { isRunning, update } from "../runtime";
import { allThreads, listWatched } from "../store";
import type { Thread } from "../types";
import { seedDemoHistory, seedDemoThread } from "./demo";
import { drafts } from "./drafts";
import { scoreFixability } from "./fixability";
import { previousFix } from "./history";
import { describeIncident } from "./incident";
import { seenBefore } from "./similar";
import { nextVerification, startWatching, verifiable } from "./verify";

/**
 * Turns the board into a triage queue: ranks are set by the connectors, and this adds drafted fixes
 * for new serious problems, starts watching fix threads once they're merged, and checks whether the
 * problem they were started from has cleared. Everything here reads; nothing writes to the services.
 */

const RANK: Record<Tone, number> = { bad: 0, warn: 1, info: 2, ok: 3, neutral: 4 };

/** The latest thread started from this item's signal (or, for older threads, this exact item). */
export function threadFor(item: InboxItem, threads: Thread[]): Thread | undefined {
  let best: Thread | undefined;
  for (const t of threads) {
    const s = t.source;
    if (!s) continue;
    const same = item.signal && s.signal ? s.signal === item.signal : s.service === item.service && s.itemId === item.id;
    if (same && (!best || t.createdAt > best.createdAt)) best = t;
  }
  return best;
}

/** Starts watching threads whose pull request was merged, or whose branch has landed on the default branch. */
export async function detectMerges(threads: Thread[], now: number) {
  await Promise.all(
    threads
      .filter((t) => !t.archived && !t.verify && verifiable(t.source) && !isRunning(t.id))
      .map(async (t) => {
        // gh reports the PR merged (squash merges included), or git sees the branch on the default branch.
        const viaPr = t.pr?.state === "merged" ? await branchTip(t.repoPath, t.branch).catch(() => null) : null;
        const merged =
          viaPr && viaPr !== t.watchedTip ? { tip: viaPr } : await mergedInto(t.repoPath, t.branch, t.baseRef, t.watchedTip).catch(() => null);
        if (!merged) return;
        // From the merge itself (a minute early, for clocks that disagree), not from when Seamwell noticed it.
        const landed = viaPr && t.pr?.mergedAt ? t.pr.mergedAt - 60_000 : now;
        const v = startWatching(t, "merged", now, landed);
        if (v) update(t.id, { verify: v, watchedTip: merged.tip });
      }),
  );
}

function verifyAll(threads: Thread[], snapshots: ServiceSnapshot[], now: number) {
  for (const t of threads) {
    const v = nextVerification(t, snapshots, now);
    if (v) update(t.id, { verify: v });
  }
}

/** Adds draft and fix state to inbox items; within a tone, problems already fixed sink to the bottom. */
export function decorate(inbox: InboxItem[], threads: Thread[], draftStatus: (i: InboxItem) => InboxItem["draft"]): InboxItem[] {
  const out = inbox.map((i) => {
    const t = threadFor(i, threads);
    const fix = t ? { threadId: t.id, title: t.title, state: t.verify?.state ?? ("open" as const), reason: t.verify?.reason } : undefined;
    const draft = draftStatus(i);
    return { ...i, ...(fix ? { fix } : {}), ...(draft ? { draft } : {}) };
  });
  return out
    .map((item, idx) => ({ item, idx }))
    .sort(
      (a, b) =>
        RANK[a.item.tone] - RANK[b.item.tone] ||
        +(a.item.fix?.state === "fixed") - +(b.item.fix?.state === "fixed") ||
        // Same impact: the one more likely to be fixable in code goes first.
        ((a.item.impact?.score ?? 0) === (b.item.impact?.score ?? 0) ? (b.item.fixability?.score ?? 0) - (a.item.fixability?.score ?? 0) : 0) ||
        a.idx - b.idx,
    )
    .map((x) => x.item);
}

/** Where a file from a stack trace would live: the demo repo, else the repo of the latest fix thread. */
export function repoFor(threads: Thread[], demoRepo?: string): string | undefined {
  if (demoRepo) return demoRepo;
  return [...threads].sort((a, b) => b.createdAt - a.createdAt).find((t) => t.repoPath && fs.existsSync(t.repoPath))?.repoPath;
}

/** Checks a stack-trace path against the repo, trying shorter suffixes for absolute build paths (Windows ones too). */
export function inRepoChecker(repo: string | undefined): ((file: string) => boolean | undefined) | undefined {
  if (!repo) return undefined;
  const cache = new Map<string, boolean>();
  return (file) => {
    if (cache.has(file)) return cache.get(file);
    // Either slash: stack traces from Windows servers use backslashes. Drive letters (C:) and URL schemes (webpack:, app:) aren't folders.
    const parts = file.split(/[\\/]/).filter((p) => p && p !== ".." && p !== "." && !/^[a-z][\w+.-]*:$/i.test(p));
    let found = false;
    for (let k = 0; k < Math.min(parts.length, 4) && !found; k++) {
      const rel = parts.slice(k).join("/");
      found = !!rel && fs.existsSync(path.join(repo, rel));
    }
    cache.set(file, found);
    return found;
  };
}

/** Adds a fixability score and any similar past fix to bad and warning items. */
export function annotate(inbox: InboxItem[], threads: Thread[], now: number, inRepo?: (file: string) => boolean | undefined): InboxItem[] {
  return inbox.map((item) => {
    if (item.tone !== "bad" && item.tone !== "warn") return item;
    const own = threadFor(item, threads);
    const seen = seenBefore(item, threads, own?.id);
    return { ...item, fixability: scoreFixability({ item, inbox, now, inRepo }), ...(seen ? { seen } : {}) };
  });
}

export function watchRows(threads: Thread[], now: number): WatchRow[] {
  const shown = new Set(listWatched(now).map((t) => t.id));
  return threads
    .filter((t) => t.verify && t.source && (shown.has(t.id) || !t.archived))
    .sort((a, b) => b.verify!.changedAt - a.verify!.changedAt)
    .map((t) => ({
      threadId: t.id,
      title: t.title,
      service: t.source!.service,
      state: t.verify!.state,
      reason: t.verify!.reason,
      changedAt: t.verify!.changedAt,
    }));
}

/** The board, plus ranking, drafts and fix verification. Called on every board refresh. */
export async function triagedBoard(force = false): Promise<BoardData> {
  const data = await board(force);
  const now = Date.now();
  if (DEMO) {
    seedDemoThread(now);
    try {
      data.demoRepo = ensureDemoRepo();
    } catch {
      // No git, or a read-only data folder: the demo still works, just without a repo to fix.
    }
    seedDemoHistory(now, data.demoRepo);
  }

  await detectMerges(allThreads(), now);
  verifyAll(allThreads(), data.snapshots, now);
  const threads = allThreads();

  // Don't draft what someone is already fixing, or has fixed; do draft a problem that came back.
  const underway = (i: InboxItem) => {
    const t = threadFor(i, threads);
    return !!t && t.verify?.state !== "still";
  };
  const inbox = annotate(data.inbox, threads, now, inRepoChecker(repoFor(threads, data.demoRepo)));
  drafts.sync(inbox, data.snapshots, { http: DEMO ? demoHttp(now) : liveHttp, configFor, now, demo: DEMO, previous: (i, related) => previousFix(i, threads, related) }, underway);

  // Verification and drafts above see every connected tool; the board shows only the chosen ones.
  const shown = applyPrefs(
    {
      ...data,
      inbox: decorate(inbox, threads, (i) => drafts.status(i.service, i.id)),
      watching: watchRows(threads, now),
    },
    getPrefs(),
  );
  // Deploys from every connected host count for the timeline and rollback, even hidden ones.
  const incident = describeIncident(shown.inbox, data.snapshots, threads, now);
  return incident ? { ...shown, incident } : shown;
}
