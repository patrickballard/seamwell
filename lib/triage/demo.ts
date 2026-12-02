import path from "node:path";
import { DAY, HOUR } from "../board/util";
import { DEMO_FIXED_ISSUE } from "../board/fixtures";
import { sentryImpact } from "../board/impact";
import { ensureDemoFixBranch } from "../demo-repo";
import { appendEvent, getEvents, getThread, putThread, WORKTREES_DIR } from "../store";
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
    worktreePath: "/Users/you/.seamwell/worktrees/demo0fix",
    branch: "sw/fix-billing-null-plan-demo0fix",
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
    appendEvent(t.id, { kind: "user", text: `You're fixing a production problem that Seamwell spotted.\n\n## The problem\n**New: ${DEMO_FIXED_ISSUE.title}** (Sentry)\n${DEMO_FIXED_ISSUE.shortId} · ${DEMO_FIXED_ISSUE.culprit}` });
    appendEvent(t.id, { kind: "text", text: "Users without a subscription have `plan: null`, and the billing page read `user.plan.name` directly. I added a free-plan fallback in `lib/billing.ts` and a test for a user with no plan. The tests pass." });
    appendEvent(t.id, { kind: "result", text: "Done", costUsd: 0.42, durationMs: 94_000 });
  }
}

/**
 * `npm run dev:demo` only: an older fix thread for a problem like today's checkout crash, so the
 * board can show "Seen before" and the context pack its "Previous fix" section. It's demo data:
 * a Sentry issue (8870) that isn't in the fixtures any more, fixed by PR #12 about three weeks ago.
 * Its branch is real in the demo repo when git is available, so the files it changed show up.
 */
export const DEMO_OLD_THREAD_ID = "demo0old";

export function seedDemoHistory(now: number, demoRepo?: string) {
  const created = now - 19 * DAY;
  const existing = getThread(DEMO_OLD_THREAD_ID);
  if (existing && Math.abs(existing.createdAt - created) < 10 * 60_000 && (!demoRepo || existing.repoPath === demoRepo)) return;

  const branch = demoRepo ? ensureDemoFixBranch(demoRepo) : undefined;
  const title = "TypeError: Cannot read properties of undefined (reading 'priceId')";
  const fixedAt = created + 5 * HOUR;
  const t: Thread = {
    id: DEMO_OLD_THREAD_ID,
    title: `Fix: New: ${title}`,
    agent: "claude",
    permission: "ask",
    repoPath: demoRepo ?? "/Users/you/code/acme-web",
    worktreePath: path.join(WORKTREES_DIR, DEMO_OLD_THREAD_ID),
    branch: branch?.branch ?? "sw/fix-checkout-price-demo0old",
    baseRef: branch?.base ?? "0000000",
    baseBranch: "main",
    createdAt: created,
    updatedAt: fixedAt,
    pushedAt: created + 25 * 60_000,
    status: "idle",
    costUsd: 0.31,
    archived: true,
    pr: { url: "https://github.com/acme/web/pull/12", number: 12, repo: "acme/web", base: "main", state: "merged" },
    source: {
      service: "sentry",
      itemId: "se-8870",
      title: `New: ${title}`,
      kind: "sentry.new",
      signal: "sentry:8870",
      where: { culprit: "POST /api/checkout", file: "lib/checkout.ts", fn: "lineItems" },
      detail: "WEB-1A7 · POST /api/checkout · 31 events · 9 users",
      impact: sentryImpact(9, 31),
      at: created - 20 * 60_000,
      since: created - 90 * 60_000,
      href: "https://acme.sentry.io/issues/8870/",
    },
    verify: { state: "fixed", since: created + 3 * HOUR, trigger: "merged", reason: "Sentry no longer lists it as unresolved.", changedAt: fixedAt },
  };
  putThread(t);
  if (!getEvents(t.id).length) {
    appendEvent(t.id, { kind: "user", text: `You're fixing a production problem that Seamwell spotted.\n\n## The problem\n**New: ${title}** (Sentry)\nWEB-1A7 · POST /api/checkout` });
    appendEvent(t.id, {
      kind: "text",
      text:
        "Checkout threw this TypeError when a plan had no `priceId`: the annual plans were added without one, and `lineItems` in `lib/checkout.ts` read the price without checking. " +
        "I added a guard that fails with a clear error, and `lib/checkout.test.ts` with a test for a plan without a price. The test failed with the same TypeError before the fix and passes after it.",
    });
    appendEvent(t.id, { kind: "result", text: "Done", costUsd: 0.31, durationMs: 81_000 });
  }
}
