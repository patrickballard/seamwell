import { HOUR } from "../board/util";
import { DEMO_FIXED_ISSUE } from "../board/fixtures";
import { appendEvent, getEvents, getThread, putThread } from "../store";
import type { Thread } from "../types";

/**
 * `npm run dev:demo` only: one archived fix thread from earlier today, so the board can show a
 * verified fix. Its Sentry issue (in the fixtures) last fired before the next production deploy.
 * Fixture times move with the clock, so the thread's times are kept six hours behind it too.
 */
export const DEMO_THREAD_ID = "demo0fix";

export function seedDemoThread(now: number) {
  const existing = getThread(DEMO_THREAD_ID);
  const since = now - 6 * HOUR;
  if (existing?.verify && Math.abs(existing.verify.since - since) < 10 * 60_000) return;

  const t: Thread = {
    id: DEMO_THREAD_ID,
    title: `Fix: New: ${DEMO_FIXED_ISSUE.title}`,
    agent: "claude",
    permission: "ask",
    repoPath: "/Users/you/code/acme-web",
    worktreePath: "/Users/you/.patchbay/worktrees/demo0fix",
    branch: "pb/fix-billing-null-plan-demo0fix",
    baseRef: "0000000",
    createdAt: since - 40 * 60_000,
    updatedAt: since,
    status: "idle",
    costUsd: 0.42,
    archived: true,
    source: {
      service: "sentry",
      itemId: `se-${DEMO_FIXED_ISSUE.id}`,
      title: `New: ${DEMO_FIXED_ISSUE.title}`,
      kind: "sentry.new",
      signal: `sentry:${DEMO_FIXED_ISSUE.id}`,
    },
    verify: existing?.verify
      ? { ...existing.verify, since }
      : { state: "watching", since, trigger: "archived", reason: "Waiting for the first check.", changedAt: since },
  };
  putThread(t);
  if (!getEvents(t.id).length) {
    appendEvent(t.id, { kind: "user", text: `You're fixing a production problem that Patchbay spotted.\n\n## The problem\n**New: ${DEMO_FIXED_ISSUE.title}** (Sentry)\n${DEMO_FIXED_ISSUE.shortId} · ${DEMO_FIXED_ISSUE.culprit}` });
    appendEvent(t.id, { kind: "text", text: "Users without a subscription have `plan: null`, and the billing page read `user.plan.name` directly. I added a free-plan fallback in `lib/billing.ts` and a test for a user with no plan. The tests pass." });
    appendEvent(t.id, { kind: "result", text: "Done", costUsd: 0.42, durationMs: 94_000 });
  }
}
