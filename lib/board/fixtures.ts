/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Canned API responses shaped like the real ones, for `npm run dev:demo` and the tests.
 * They tell one story: a pricing refactor (a3f9c1e) shipped to production and broke checkout.
 */
import type { Http, ServiceId } from "./types";
import { DAY, HOUR } from "./util";

export const DEMO_CONFIG: Partial<Record<ServiceId, Record<string, string>>> = {
  github: { repo: "acme/web", token: "demo" },
  vercel: { project: "acme-web", token: "demo" },
  sentry: { org: "acme", project: "web", token: "demo", host: "https://sentry.io" },
  stripe: { key: "rk_test_demo" },
  posthog: { project: "4242", token: "demo", keyEvent: "checkout_completed", host: "https://us.posthog.com" },
};

const BAD_SHA = "a3f9c1e8d2b7400f9e1c3a5b6d7e8f9012345678";

/**
 * An issue a fix thread dealt with earlier today (see lib/triage/demo.ts). It last fired seven hours
 * ago, before the fix shipped, so the demo shows it as verified fixed.
 */
export const DEMO_FIXED_ISSUE = {
  id: "7001",
  shortId: "WEB-1C2",
  title: "TypeError: Cannot read properties of null (reading 'name')",
  culprit: "app/settings/billing/page.tsx",
  lastSeenAgo: 7 * HOUR,
};
const iso = (t: number) => new Date(t).toISOString();

// Deterministic pseudo-random so the demo looks the same on every load.
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 9301 + 49297) % 233280) / 233280);
}

function github(url: string, now: number): any {
  if (url.includes("/commits/")) {
    return {
      sha: BAD_SHA,
      commit: { message: "refactor pricing table\n\nMove plan data into one table.", author: { name: "Sam Rivera" } },
      files: [
        { filename: "lib/pricing.ts", status: "modified", additions: 9, deletions: 7, patch: "@@ -1,9 +1,11 @@\n export const PLANS = {\n-  pro: { priceId: 'price_pro_m', amount: 2900 },\n-  team: { priceId: 'price_team_m', amount: 9900 },\n+  pro: { stripePriceId: 'price_pro_m', amount: 2900, seats: 1 },\n+  team: { stripePriceId: 'price_team_m', amount: 9900, seats: 5 },\n };" },
        { filename: "app/pricing/page.tsx", status: "modified", additions: 4, deletions: 4, patch: "@@ -12,7 +12,7 @@\n-  <PlanCard priceId={plan.priceId} />\n+  <PlanCard priceId={plan.stripePriceId} />" },
      ],
    };
  }
  if (url.includes("/jobs")) {
    return { jobs: [{ name: "test", conclusion: "failure", steps: [{ name: "Install", conclusion: "success" }, { name: "Run vitest", conclusion: "failure" }] }, { name: "build", conclusion: "success", steps: [] }] };
  }
  if (url.endsWith("/repos/acme/web")) return { default_branch: "main", html_url: "https://github.com/acme/web" };
  if (url.includes("/pulls")) {
    return [
      { number: 482, title: "Add annual plan toggle", draft: false, user: { login: "sam" }, created_at: iso(now - 8 * DAY), updated_at: iso(now - 2 * DAY), html_url: "https://github.com/acme/web/pull/482", requested_reviewers: [{ login: "you" }], head: { ref: "annual-toggle", sha: "b1" } },
      { number: 486, title: "Onboarding checklist", draft: false, user: { login: "ren" }, created_at: iso(now - 1 * DAY), updated_at: iso(now - 5 * HOUR), html_url: "https://github.com/acme/web/pull/486", requested_reviewers: [{ login: "you" }], head: { ref: "feat/onboarding", sha: "c2" } },
      { number: 487, title: "Spike: edge caching for /pricing", draft: true, user: { login: "you" }, created_at: iso(now - 2 * DAY), updated_at: iso(now - 2 * DAY), html_url: "https://github.com/acme/web/pull/487", requested_reviewers: [], head: { ref: "spike/edge", sha: "d3" } },
    ];
  }
  if (url.includes("/actions/runs")) {
    const r = rng(7);
    const runs: any[] = [];
    for (let i = 0; i < 34; i++) {
      const t = now - 3 * HOUR - r() * 7 * DAY;
      runs.push({ id: 1000 + i, name: r() > 0.5 ? "CI" : "Lint", head_branch: r() > 0.4 ? "main" : "feat/onboarding", status: "completed", conclusion: "success", created_at: iso(t), run_number: 900 + i, html_url: `https://github.com/acme/web/actions/runs/${1000 + i}`, head_sha: "e5", head_commit: { message: "chore: bump deps" } });
    }
    // The bad commit: CI fails on main after the pricing refactor.
    runs.push({ id: 2001, name: "CI", head_branch: "main", status: "completed", conclusion: "failure", created_at: iso(now - 100 * 60_000), run_number: 941, html_url: "https://github.com/acme/web/actions/runs/2001", head_sha: BAD_SHA, head_commit: { message: "refactor pricing table" } });
    // A failure on a branch that a later green run fixed: should not show in the inbox.
    runs.push({ id: 2002, name: "Lint", head_branch: "feat/onboarding", status: "completed", conclusion: "failure", created_at: iso(now - 30 * HOUR), run_number: 930, html_url: "#", head_sha: "f6", head_commit: { message: "wip" } });
    runs.push({ id: 2003, name: "Lint", head_branch: "feat/onboarding", status: "completed", conclusion: "success", created_at: iso(now - 20 * HOUR), run_number: 933, html_url: "#", head_sha: "f7", head_commit: { message: "fix lint" } });
    return { total_count: runs.length, workflow_runs: runs };
  }
  throw new Error(`No GitHub fixture for ${url}`);
}

function vercel(url: string, now: number): any {
  if (url.includes("/v3/deployments/")) {
    return [
      { type: "command", payload: { text: "Running \"next build\"" } },
      { type: "stdout", payload: { text: "Creating an optimized production build ..." } },
      { type: "stderr", payload: { text: "Type error: Property 'checklist' does not exist on type 'User'." } },
      { type: "stderr", payload: { text: "  app/onboarding/page.tsx:22:18" } },
      { type: "stderr", payload: { text: "Error: Command \"next build\" exited with 1" } },
    ];
  }
  if (!url.includes("/v6/deployments")) throw new Error(`No Vercel fixture for ${url}`);
  const r = rng(11);
  const deployments: any[] = [];
  for (let i = 0; i < 18; i++) {
    const created = now - 6 * HOUR - r() * 6.5 * DAY;
    const prod = r() > 0.6;
    deployments.push({ uid: `dpl_${i}`, url: `acme-web-${i}.vercel.app`, created, state: "READY", target: prod ? "production" : null, inspectorUrl: `https://vercel.com/acme/acme-web/dpl_${i}`, meta: { githubCommitRef: prod ? "main" : "annual-toggle", githubCommitMessage: "routine change", githubCommitSha: `sha${i}` } });
  }
  // An old production failure that was followed by a good deploy (recovered).
  deployments.push({ uid: "dpl_old_err", url: "acme-web-old.vercel.app", created: now - 4 * DAY, state: "ERROR", target: "production", inspectorUrl: "https://vercel.com/acme/acme-web/dpl_old_err", meta: { githubCommitRef: "main", githubCommitMessage: "upgrade next", githubCommitSha: "old" } });
  // Preview build still broken on its branch.
  deployments.push({ uid: "dpl_prev_err", url: "acme-web-git-feat-onboarding.vercel.app", created: now - 5 * HOUR, state: "ERROR", target: null, inspectorUrl: "https://vercel.com/acme/acme-web/dpl_prev_err", meta: { githubCommitRef: "feat/onboarding", githubCommitMessage: "Onboarding checklist", githubCommitSha: "c2" } });
  // The pricing refactor reached production and is "Ready" — the build passed, the bug is at runtime.
  deployments.push({ uid: "dpl_8fk2", url: "acme-web-8fk2.vercel.app", created: now - 2 * HOUR, state: "READY", target: "production", inspectorUrl: "https://vercel.com/acme/acme-web/dpl_8fk2", meta: { githubCommitRef: "main", githubCommitMessage: "refactor pricing table", githubCommitSha: BAD_SHA } });
  return { deployments };
}

function sentryStats(now: number, base: number, spikeFrom?: number, spike = 0) {
  const pts: [number, number][] = [];
  for (let h = 23; h >= 0; h--) {
    const t = Math.floor((now - h * HOUR) / 1000);
    pts.push([t, base + (spikeFrom !== undefined && h <= spikeFrom ? spike : 0)]);
  }
  return { "24h": pts };
}

function sentry(url: string, now: number): any {
  if (url.includes("/events/latest/")) {
    return {
      entries: [
        {
          type: "exception",
          data: {
            values: [
              {
                type: "TypeError",
                value: "Cannot read properties of undefined (reading 'priceId')",
                stacktrace: {
                  frames: [
                    { function: "handler", filename: "node_modules/next/dist/server/route.js", lineNo: 210, inApp: false },
                    { function: "POST", filename: "app/api/checkout/route.ts", lineNo: 18, colNo: 29, inApp: true, context: [[17, "  const plan = PLANS[body.plan];"], [18, "  const { priceId } = plan.priceId ? plan : PLANS.pro.price;"]] },
                    { function: "lineItems", filename: "lib/checkout.ts", lineNo: 7, inApp: true, context: [[7, "  return [{ price: plan.priceId, quantity }];"]] },
                  ],
                },
              },
            ],
          },
        },
        { type: "request", data: { method: "POST", url: "https://acme.app/api/checkout" } },
      ],
      tags: [
        { key: "release", value: BAD_SHA },
        { key: "environment", value: "production" },
        { key: "browser", value: "Chrome 142" },
      ],
    };
  }
  if (!url.includes("/issues/")) throw new Error(`No Sentry fixture for ${url}`);
  const issues: any[] = [
    { id: "9001", shortId: "WEB-1F3", title: "TypeError: Cannot read properties of undefined (reading 'priceId')", culprit: "POST /api/checkout", metadata: { type: "TypeError", value: "Cannot read properties of undefined (reading 'priceId')", filename: "lib/checkout.ts", function: "lineItems" }, level: "error", status: "unresolved", substatus: "regressed", count: "214", userCount: 38, firstSeen: iso(now - 20 * DAY), lastSeen: iso(now - 4 * 60_000), permalink: "https://acme.sentry.io/issues/9001/", stats: sentryStats(now, 0, 1, 104) },
    { id: "9002", shortId: "WEB-1F9", title: "ResendError: Too many requests", culprit: "lib/email.ts in sendReceipt", metadata: { type: "ResendError", value: "Too many requests", filename: "lib/email.ts", function: "sendReceipt" }, level: "warning", status: "unresolved", substatus: "new", count: "9", userCount: 6, firstSeen: iso(now - 6 * HOUR), lastSeen: iso(now - 40 * 60_000), permalink: "https://acme.sentry.io/issues/9002/", stats: sentryStats(now, 0, 5, 1) },
  ];
  const f = DEMO_FIXED_ISSUE;
  issues.push({ id: f.id, shortId: f.shortId, title: f.title, culprit: f.culprit, metadata: { type: "TypeError", filename: f.culprit, function: "BillingPage" }, level: "error", status: "unresolved", substatus: "ongoing", count: "41", userCount: 12, firstSeen: iso(now - 30 * HOUR), lastSeen: iso(now - f.lastSeenAgo), permalink: `https://acme.sentry.io/issues/${f.id}/`, stats: sentryStats(now, 0) });
  for (let i = 0; i < 20; i++) {
    issues.push({ id: `8${i}`, shortId: `WEB-${i}`, title: `Old issue ${i}`, culprit: "app", level: "error", status: "unresolved", substatus: "ongoing", count: "3", userCount: 1, firstSeen: iso(now - 30 * DAY), lastSeen: iso(now - 2 * DAY), permalink: "#", stats: sentryStats(now, i % 3 === 0 ? 1 : 0) });
  }
  return issues;
}

function stripe(url: string, now: number): any {
  const sec = (t: number) => Math.floor(t / 1000);
  if (url.includes("/subscriptions")) {
    const data: any[] = [];
    const price = (amount: number, interval: string) => ({ unit_amount: amount, currency: "usd", recurring: { interval, interval_count: 1, usage_type: "licensed" } });
    for (let i = 0; i < 30; i++) data.push({ id: `sub_m${i}`, items: { data: [{ quantity: 1, price: price(2900, "month") }] } });
    for (let i = 0; i < 8; i++) data.push({ id: `sub_y${i}`, items: { data: [{ quantity: 1, price: price(29000, "year") }] } });
    for (let i = 0; i < 2; i++) data.push({ id: `sub_t${i}`, items: { data: [{ quantity: 3, price: price(9900, "month") }] } });
    return { data, has_more: false };
  }
  if (url.includes("/charges")) {
    const r = rng(3);
    const data: any[] = [];
    for (let i = 0; i < 64; i++) {
      data.push({ id: `ch_ok${i}`, status: "succeeded", amount: r() > 0.8 ? 29000 : 2900, amount_refunded: 0, currency: "usd", created: sec(now - r() * 7 * DAY) });
    }
    const codes = ["card_declined", "card_declined", "card_declined", "card_declined", "card_declined", "card_declined", "card_declined", "card_declined", "expired_card", "expired_card", "expired_card", "processing_error"];
    const messages: Record<string, string> = { card_declined: "Your card was declined.", expired_card: "Your card has expired.", processing_error: "An error occurred while processing your card." };
    codes.forEach((code, i) => data.push({ id: `ch_f${i}`, status: "failed", failure_code: code, failure_message: messages[code], amount: 2900, currency: "usd", created: sec(now - (5 + i * 9) * 60_000) }));
    for (let i = 0; i < 3; i++) data.push({ id: `ch_old${i}`, status: "failed", failure_code: "card_declined", amount: 2900, currency: "usd", created: sec(now - (2 + i) * DAY) });
    return { data: data.sort((a, b) => b.created - a.created), has_more: false };
  }
  throw new Error(`No Stripe fixture for ${url}`);
}

function posthog(url: string, now: number): any {
  if (!url.includes("/query/")) throw new Error(`No PostHog fixture for ${url}`);
  const r = rng(5);
  const results: any[] = [];
  for (let d = 13; d >= 0; d--) {
    const day = new Date(now - d * DAY).toISOString().slice(0, 10);
    const partial = d === 0 ? 0.45 : 1;
    const users = Math.round((950 + r() * 160) * partial);
    const views = Math.round((5200 + r() * 700) * partial);
    // Checkout completions fall off a cliff over the last few days.
    const key = Math.round((d <= 2 ? 10 + r() * 4 : 38 + r() * 8) * partial);
    results.push([day, users, views, key]);
  }
  return { columns: ["day", "users", "pageviews", "key_events"], results };
}

export function demoHttp(now: number): Http {
  return async (url) => {
    const host = new URL(url).host;
    if (host === "api.github.com") return github(url, now);
    if (host === "api.vercel.com") return vercel(url, now);
    if (host.endsWith("sentry.io")) return sentry(url, now);
    if (host === "api.stripe.com") return stripe(url, now);
    if (host.endsWith("posthog.com")) return posthog(url, now);
    throw new Error(`No demo data for ${host}`);
  };
}
