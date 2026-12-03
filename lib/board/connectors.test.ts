import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as config from "./config";
import { monthlyAmount, tieredTotal } from "./connectors/stripe";
import { DEMO_CONFIG, demoHttp } from "./fixtures";
import { CONNECTORS, mergeInbox, runConnector } from "./service";
import { DAY, HOUR, dailyBuckets } from "./util";

// `npm test` points SEAMWELL_DATA at a fresh temp folder, so the real credential file is never touched.
const tmp = process.env.SEAMWELL_DATA ?? "";
assert.ok(tmp.includes("sw-test"), "run with npm test so credentials go to a temp folder");

const NOW = Date.parse("2026-12-01T15:00:00Z");
const byId = Object.fromEntries(CONNECTORS.map((c) => [c.id, c]));

async function run(id: keyof typeof DEMO_CONFIG, cfg = DEMO_CONFIG[id]!) {
  const snap = await runConnector(byId[id], cfg, demoHttp(NOW), NOW);
  assert.equal(snap.ok, true, snap.error);
  return snap;
}
const metric = (s: Awaited<ReturnType<typeof run>>, id: string) => s.metrics.find((m) => m.id === id)!;

test("GitHub: failing CI on the default branch is a bad inbox item; a fixed branch failure is not", async () => {
  const s = await run("github");
  assert.equal(metric(s, "ci").value, "1 failing");
  assert.equal(metric(s, "ci").tone, "bad");
  const fails = s.items.filter((i) => i.id.startsWith("gh-run"));
  assert.deepEqual(fails.map((i) => i.title), ["CI failing on main"]);
  assert.equal(fails[0].refs?.sha?.slice(0, 7), "a3f9c1e");
  assert.equal(metric(s, "prs").value, "3");
  assert.equal(metric(s, "prs").sub, "2 awaiting review · 1 draft");
  assert.ok(s.items.some((i) => i.id === "gh-pr-482"), "8-day-old PR is flagged");
  assert.ok(!s.items.some((i) => i.title.includes("feat/onboarding")), "fixed branch failure isn't flagged");
  assert.equal(metric(s, "runs").series?.length, 7);
});

test("GitHub: busy repos are capped and summarised instead of flooding the inbox", async () => {
  const pr = (n: number, ref: string) => ({ number: n, title: `PR ${n}`, draft: false, user: { login: "u" }, created_at: new Date(NOW - 9 * DAY).toISOString(), html_url: `#${n}`, requested_reviewers: [], head: { ref, sha: `s${n}` } });
  const run = (i: number, branch: string, conclusion: string) => ({ id: i, name: "CI", head_branch: branch, status: "completed", conclusion, created_at: new Date(NOW - HOUR).toISOString(), run_number: i, html_url: "#", head_sha: `r${i}` });
  const http = async (url: string) => {
    if (url.endsWith("/repos/big/repo")) return { default_branch: "main", html_url: "https://github.com/big/repo" };
    if (url.includes("/pulls")) return Array.from({ length: 100 }, (_, i) => pr(i + 1, `branch-${i + 1}`));
    return { total_count: 2400, workflow_runs: [run(1, "main", "success"), run(2, "branch-1", "failure"), run(3, "no-pr-branch", "failure")] };
  };
  const s = await runConnector(byId.github, { repo: "big/repo" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "prs").value, "100+");
  assert.equal(metric(s, "runs").value, "2,400");
  assert.equal(metric(s, "runs").series, undefined, "no fake trend from a partial page");
  const titles = s.items.map((i) => i.title);
  assert.deepEqual(titles.filter((t) => t.includes("failing")), ["CI failing on branch-1"], "branch without a PR is ignored");
  assert.deepEqual(titles.filter((t) => t.includes("pull requests open")), ["100+ pull requests open over 5 days"]);
  assert.equal(s.items.length, 2);
});

test("GitHub: in a busy repo, main's CI covers the week, not just the latest page", async () => {
  const run = (i: number, name: string, branch: string, conclusion: string, ago: number) => ({ id: i, name, head_branch: branch, status: "completed", conclusion, created_at: new Date(NOW - ago).toISOString(), run_number: i, html_url: "#", head_sha: `r${i}` });
  const urls: string[] = [];
  const http = async (url: string) => {
    urls.push(url);
    if (url.endsWith("/repos/busy/repo")) return { default_branch: "main", html_url: "https://github.com/busy/repo" };
    if (url.includes("/pulls")) return [];
    // The default branch's own runs reach back further than the all-branch page.
    if (url.includes("branch=main")) return { total_count: 2, workflow_runs: [run(1, "CI", "main", "success", HOUR), run(9, "Nightly", "main", "failure", 2 * DAY)] };
    return { total_count: 1400, workflow_runs: [run(1, "CI", "main", "success", HOUR), run(2, "CI", "feature", "success", HOUR)] };
  };
  const s = await runConnector(byId.github, { repo: "busy/repo" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "ci").value, "1 failing");
  assert.equal(metric(s, "ci").sub, "2 workflows");
  assert.deepEqual(s.items.map((i) => i.title), ["Nightly failing on main"]);
  assert.equal(metric(s, "runs").sub, "0 failed in the latest 2", "the run counts still describe the page");
  assert.equal(urls.length, 4);

  // A quiet repo, where one page holds every run, makes no extra request.
  urls.length = 0;
  const quiet = async (url: string) => {
    urls.push(url);
    if (url.endsWith("/repos/busy/repo")) return { default_branch: "main", html_url: "#" };
    if (url.includes("/pulls")) return [];
    return { total_count: 1, workflow_runs: [run(1, "CI", "main", "success", HOUR)] };
  };
  await runConnector(byId.github, { repo: "busy/repo" }, quiet, NOW);
  assert.equal(urls.length, 3);
});

test("GitHub: past 100 open pull requests, the waiting list starts from the real oldest", async () => {
  const pr = (n: number, daysOld: number) => ({ number: n, title: `PR ${n}`, draft: false, user: { login: "u" }, created_at: new Date(NOW - daysOld * DAY).toISOString(), html_url: `#${n}`, requested_reviewers: [], head: { ref: `b${n}`, sha: `s${n}` } });
  const http = async (url: string) => {
    if (url.endsWith("/repos/big/repo")) return { default_branch: "main", html_url: "https://github.com/big/repo" };
    // Newest first by default; the oldest are years old and only show up when asked for.
    if (url.includes("direction=asc")) return [pr(1, 1800), pr(2, 1700), pr(3, 1600)];
    if (url.includes("/pulls")) return Array.from({ length: 100 }, (_, i) => pr(1000 - i, i / 10));
    return { total_count: 2500, workflow_runs: [] };
  };
  const s = await runConnector(byId.github, { repo: "big/repo" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  const waiting = s.items.find((i) => i.id === "gh-prs-stale")!;
  assert.match(waiting.detail!, /^Oldest: #1 PR 1 · #2 PR 2 · #3 PR 3$/);
  assert.match(metric(s, "prs").sub!, /^Newest 100: /);
  assert.equal(metric(s, "runs").value, "2,500+", "GitHub's count stops at 2,500");
});

test("GitHub: a malformed repository name is a readable error", async () => {
  const snap = await runConnector(byId.github, { repo: "acme", token: "x" }, demoHttp(NOW), NOW);
  assert.equal(snap.ok, false);
  assert.match(snap.error!, /owner\/name/);
});

test("Vercel: production state, still-broken branches, and recovered failures", async () => {
  const s = await run("vercel");
  assert.equal(metric(s, "prod").value, "Ready");
  assert.match(metric(s, "prod").sub!, /refactor pricing table/);
  const titles = s.items.map((i) => i.title);
  assert.ok(titles.includes("Preview build failed on feat/onboarding"));
  assert.ok(!titles.some((t) => t.startsWith("Production deploy failed")), "old prod failure was followed by a good deploy");
  assert.ok(titles.includes("Production deploy is live"));
  assert.equal(metric(s, "failed").value, "2");
});

test("Sentry: regressions are bad, new issues warn, hourly series sums stats", async () => {
  const s = await run("sentry");
  assert.equal(metric(s, "regressed").value, "1");
  assert.equal(metric(s, "unresolved").value, "23");
  const reg = s.items.find((i) => i.id === "se-9001")!;
  assert.equal(reg.tone, "bad");
  assert.match(reg.title, /^Regressed: TypeError/);
  assert.equal(s.items.find((i) => i.id === "se-9002")!.tone, "warn");
  assert.equal(metric(s, "events").series?.length, 24);
  assert.ok(metric(s, "events").series!.slice(-2).every((n) => n >= 104), "spike lands in the last two hours");
});

test("Sentry: rejects a non-https host", async () => {
  const snap = await runConnector(byId.sentry, { ...DEMO_CONFIG.sentry, host: "http://evil.example" }, demoHttp(NOW), NOW);
  assert.equal(snap.ok, false);
  assert.match(snap.error!, /https/);
});

test("Stripe: MRR normalises yearly and multi-seat prices", async () => {
  const s = await run("stripe");
  // 30 × $29 + 8 × $290/12 + 2 × 3 × $99 = $870 + $193.33 + $594 = $1,657.33
  assert.equal(metric(s, "mrr").value, "$1,657");
  assert.equal(s.badge, "test mode");
  assert.equal(metric(s, "failed").value, "12");
  assert.equal(metric(s, "failed").tone, "bad");
  const item = s.items[0];
  assert.match(item.title, /^12 failed payments/);
  assert.match(item.detail!, /card_declined ×8/);
});

test("Stripe: monthlyAmount handles intervals, counts and metered prices", () => {
  const p = (unit_amount: number, interval: string, interval_count = 1, usage_type = "licensed") => ({
    price: { unit_amount, recurring: { interval, interval_count, usage_type } },
  });
  assert.equal(monthlyAmount({ ...p(1200, "year"), quantity: 1 }), 100);
  assert.equal(monthlyAmount({ ...p(3000, "month", 3), quantity: 2 }), 2000);
  assert.equal(Math.round(monthlyAmount({ ...p(100, "week"), quantity: 1 })), Math.round((100 * 52) / 12));
  assert.equal(monthlyAmount({ ...p(500, "month", 1, "metered"), quantity: 1 }), 0);
  assert.equal(monthlyAmount({ price: { unit_amount: 500 } }), 0, "one-off prices aren't recurring revenue");
});

test("PostHog: flags the key event drop and ignores today's partial day", async () => {
  const s = await run("posthog");
  const key = s.items.find((i) => i.id.startsWith("ph-key"));
  assert.ok(key, "drop detected");
  assert.match(key!.title, /^checkout_completed down \d+% yesterday$/);
  assert.equal(key!.tone, "bad");
  assert.equal(metric(s, "dau").series?.length, 13, "today excluded from series");
  assert.ok(!s.items.some((i) => i.id.startsWith("ph-views")), "pageviews are steady");
});

test("PostHog: a slow weekly decline still alerts when no single day crashes", async () => {
  const days: [string, number, number, number][] = [];
  for (let d = 13; d >= 0; d--) {
    const day = new Date(NOW - d * DAY).toISOString().slice(0, 10);
    days.push([day, 1000, 5000, d >= 8 ? 50 : 32]); // steady 50/day, then steady 32/day
  }
  const http = async () => ({ results: days });
  const snap = await runConnector(byId.posthog, DEMO_CONFIG.posthog!, http, NOW);
  const key = snap.items.find((i) => i.id.startsWith("ph-key"));
  assert.match(key!.title, /week over week$/);
});

test("PostHog: without a key event there is no key metric", async () => {
  const s = await run("posthog", { ...DEMO_CONFIG.posthog, keyEvent: "" });
  assert.equal(s.metrics.length, 2);
});

test("Inbox: bad before warn before info, highest impact then newest within a tone, old items dropped", async () => {
  const snaps = await Promise.all((Object.keys(DEMO_CONFIG) as (keyof typeof DEMO_CONFIG)[]).map((id) => run(id)));
  snaps[0].items.push({ id: "old", service: "github", tone: "bad", title: "ancient", at: NOW - 8 * DAY });
  const inbox = mergeInbox(snaps, NOW);
  const rank = { bad: 0, warn: 1, info: 2, ok: 3, neutral: 4 };
  for (let i = 1; i < inbox.length; i++) {
    const a = inbox[i - 1];
    const b = inbox[i];
    const score = (i: typeof a) => i.impact?.score ?? 0;
    const sameTone = a.tone === b.tone && (score(a) > score(b) || (score(a) === score(b) && a.at >= b.at));
    assert.ok(rank[a.tone] < rank[b.tone] || sameTone, `${a.title} before ${b.title}`);
  }
  assert.ok(!inbox.some((i) => i.id === "old"));
  assert.equal(inbox[0].tone, "bad");
});

test("dailyBuckets puts timestamps on the right UTC day", () => {
  const b = dailyBuckets([NOW, NOW - DAY, NOW - DAY - 1, NOW - 6 * DAY, NOW - 7 * DAY], NOW, 7);
  assert.deepEqual(b, [1, 0, 0, 0, 0, 2, 1]);
});

test("Credentials: masked secrets keep the saved token, required fields are enforced, file is private", () => {
  const gh = byId.github;
  assert.match(config.resolveValues(byId.sentry, { org: "o", project: "p" }).error!, /Auth token is required/);
  assert.equal(config.resolveValues(gh, { repo: "a/b" }).values!.token, undefined, "GitHub token is optional for public repos");
  config.saveConfig(gh, { repo: "a/b", token: "github_pat_SECRET1234" });
  const mode = fs.statSync(path.join(tmp, "connections.json")).mode & 0o777;
  // Windows has no Unix file modes (the data folder is locked with icacls instead).
  if (process.platform !== "win32") assert.equal(mode, 0o600);

  const v = config.view(gh);
  assert.equal(v.values.token, "••••1234");
  assert.ok(!JSON.stringify(v).includes("SECRET"), "view never exposes the token");

  const kept = config.resolveValues(gh, { repo: "a/c", token: v.values.token });
  assert.equal(kept.values!.token, "github_pat_SECRET1234");
  const replaced = config.resolveValues(gh, { repo: "a/c", token: "new_token" });
  assert.equal(replaced.values!.token, "new_token");

  const sentryDefaults = config.resolveValues(byId.sentry, { org: "o", project: "p", token: "t" });
  assert.equal(sentryDefaults.values!.host, "https://sentry.io");

  config.deleteConfig(gh);
  assert.equal(config.view(gh).configured, false);
});

test("A used-up GitHub rate limit isn't reported as a bad token", async () => {
  const { liveHttp } = await import("./util");
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('{"message":"API rate limit exceeded"}', {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(NOW / 1000) + 600) },
    })) as typeof fetch;
  try {
    await assert.rejects(liveHttp("https://api.github.com/repos/a/b"), (e: Error) => {
      assert.match(e.message, /rate limit is used up/);
      assert.match(e.message, /Adding a token raises the limit/);
      assert.doesNotMatch(e.message, /rejected the token/);
      return true;
    });
    await assert.rejects(liveHttp("https://api.github.com/repos/a/b", { headers: { Authorization: "Bearer x" } }), (e: Error) => !/Adding a token/.test(e.message));
  } finally {
    globalThis.fetch = real;
  }
});

test("Stripe: tiered prices, volume and graduated, fetched on their own", async () => {
  const tiers = [{ up_to: 10, unit_amount: 1000, flat_amount: null }, { up_to: null, unit_amount: 800, flat_amount: 500 }];
  assert.equal(tieredTotal({ tiers_mode: "volume", tiers }, 12), 12 * 800 + 500);
  assert.equal(tieredTotal({ tiers_mode: "volume", tiers }, 4), 4 * 1000);
  assert.equal(tieredTotal({ tiers_mode: "graduated", tiers }, 12), 10 * 1000 + 2 * 800 + 500);
  assert.equal(tieredTotal({ tiers_mode: "graduated", tiers: [{ up_to: 5, unit_amount_decimal: "250.5" }] }, 2), 501);

  const item = { quantity: 12, price: { id: "price_t", billing_scheme: "tiered", currency: "usd", recurring: { interval: "month", interval_count: 1 } } };
  const urls: string[] = [];
  const http = async (url: string) => {
    urls.push(url);
    if (url.includes("/prices/price_t")) return { id: "price_t", tiers_mode: "volume", tiers };
    if (url.includes("/subscriptions")) return { data: [{ id: "sub_1", items: { data: [item] } }], has_more: false };
    return { data: [], has_more: false };
  };
  const s = await runConnector(byId.stripe, { key: "rk_test_x" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "mrr").value, "$101.00");
  assert.ok(urls.some((u) => u.endsWith("/prices/price_t?expand[]=tiers")));

  // A key that can't read prices: MRR says so instead of counting them as nothing without a word.
  const denied = async (url: string) => {
    if (url.includes("/prices/")) throw new Error("403");
    return http(url);
  };
  const d = await runConnector(byId.stripe, { key: "rk_test_x" }, denied, NOW);
  assert.match(metric(d, "mrr").sub!, /tiered prices not included/);
});

test("Sentry: an error firing now is red and ranks like an outage, even for one user", async () => {
  const hour = (h: number) => Math.floor((NOW - h * HOUR) / 1000);
  const issue = (id: string, recentEvents: number, users: number) => ({
    id, shortId: `S-${id}`, title: `Error ${id}`, culprit: "POST /api/checkout", level: "error", status: "unresolved", substatus: "new",
    count: String(recentEvents + 2), userCount: users, firstSeen: new Date(NOW - 3 * HOUR).toISOString(), lastSeen: new Date(NOW - 60_000).toISOString(),
    permalink: "#", stats: { "24h": [[hour(5), 2], [hour(1), 0], [hour(0), recentEvents]] },
  });
  const s = await runConnector(byId.sentry, { org: "o", project: "p", token: "t" }, async () => [issue("1", 18, 1), issue("2", 4, 1), issue("3", 40, 60)], NOW);
  const by = (id: string) => s.items.find((i) => i.id === `se-${id}`)!;
  assert.equal(by("1").tone, "bad");
  assert.equal(by("1").impact!.reason, "18 events in the last 2 hours");
  assert.equal(by("1").impact!.score, 300, "ranks like a broken production deploy");
  assert.equal(by("2").tone, "warn", "a few events stay amber");
  assert.equal(by("2").impact!.reason, "1 user");
  assert.equal(by("3").impact!.reason, "60 users", "many users already says it best");
});

test("Sentry: uses the organization issues endpoint, and copes with missing titles and times", async () => {
  const urls: string[] = [];
  const iso = (ms: number) => new Date(ms).toISOString();
  const http = async (url: string) => {
    urls.push(url);
    return [
      { id: "1", shortId: "S-1", title: null, level: "error", substatus: "new", count: "3", userCount: 1, firstSeen: iso(NOW - HOUR), lastSeen: null, permalink: "#" },
      { id: "2", shortId: "S-2", title: "No times at all", level: "error", substatus: "new", count: "1", userCount: 1, firstSeen: null, lastSeen: null, permalink: "#" },
    ];
  };
  const s = await runConnector(byId.sentry, { org: "acme", project: "web", token: "t" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.match(urls[0], /\/api\/0\/organizations\/acme\/issues\/\?project=web&query=is%3Aunresolved&statsPeriod=14d&groupStatsPeriod=24h/);
  assert.deepEqual(s.items.map((i) => i.title), ["New: Untitled issue"], "an issue with no times is left out");
  assert.equal(s.items[0].at, NOW - HOUR);
});

test("Vercel: a failed production deploy says the last good one is still serving", async () => {
  const dep = (uid: string, state: string, ago: number, msg: string) => ({ uid, created: NOW - ago, url: `${uid}.vercel.app`, target: "production", state, meta: { githubCommitRef: "main", githubCommitMessage: msg } });
  const http = async () => ({ deployments: [dep("d2", "ERROR", 5 * 60_000, "Rename plan price field"), dep("d1", "READY", HOUR, "Fix coupon lookup")] });
  const s = await runConnector(byId.vercel, { project: "p", token: "t" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "prod").value, "Last deploy failed");
  assert.equal(metric(s, "prod").sub, "Still serving the deploy from 1h ago · Fix coupon lookup");
  assert.equal(metric(s, "prod").tone, "bad");
});
