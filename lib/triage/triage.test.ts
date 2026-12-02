import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEMO_CONFIG, DEMO_FIXED_ISSUE, demoHttp } from "../board/fixtures";
import { WEIGHT } from "../board/impact";
import { CONNECTORS, mergeInbox, runConnector } from "../board/service";
import type { Http, InboxItem, Reading, ServiceId, ServiceSnapshot } from "../board/types";
import { DAY, HOUR, MINUTE, startOfDayUTC } from "../board/util";
import { buildContext } from "../fix/context";
import { mergedInto } from "../git";
import { getThread, listThreads, putThread } from "../store";
import type { Thread, ThreadSource, Verification } from "../types";
import { DraftCache, shouldDraft } from "./drafts";
import { decorate, detectMerges, threadFor } from "./index";
import { reopenPrompt } from "./prompt";
import { nextVerification, startWatching } from "./verify";

const NOW = Date.parse("2026-12-01T15:00:00Z");
assert.ok((process.env.SEAMWELL_DATA ?? "").includes("sw-test"), "run with npm test so files go to a temp folder");

async function demoSnapshots(now = NOW, http: Http = demoHttp(now)) {
  return Promise.all(CONNECTORS.filter((c) => DEMO_CONFIG[c.id]).map((c) => runConnector(c, DEMO_CONFIG[c.id]!, http, now)));
}

// ---------- Impact ranking ----------

test("Impact: each connector says why an item matters", async () => {
  const inbox = mergeInbox(await demoSnapshots(), NOW);
  const reason = (id: string) => inbox.find((i) => i.id === id)?.impact?.reason;
  assert.equal(reason("se-9001"), "38 users");
  assert.equal(reason("se-9002"), "6 users");
  assert.equal(inbox.find((i) => i.service === "stripe")?.impact?.reason, "$348 at risk", "12 failed × $29");
  assert.equal(reason("gh-run-2001"), "Blocks main");
  assert.equal(reason("vc-dpl_prev_err"), "Preview only");
  assert.match(inbox.find((i) => i.kind === "posthog.key-drop")!.impact!.reason, /^\d+ fewer checkout_completed$/);
});

test("Impact: sorted by score within a tone, never across tones", async () => {
  const inbox = mergeInbox(await demoSnapshots(), NOW);
  const bad = inbox.filter((i) => i.tone === "bad").map((i) => i.kind);
  // $348 + 12 failures (468) > 38 users (≈401) > ~25 missing checkouts (≈250) > red main (200).
  assert.deepEqual(bad, ["stripe.failed-payments", "sentry.regressed", "posthog.key-drop", "github.ci-failed"]);
  const tones = inbox.map((i) => i.tone);
  assert.deepEqual(tones, [...tones].sort((a, b) => ["bad", "warn", "info"].indexOf(a) - ["bad", "warn", "info"].indexOf(b)));

  const item = (id: string, tone: InboxItem["tone"], score: number, at = NOW): InboxItem => ({ id, service: "sentry", tone, title: id, at, impact: { score, reason: "" } });
  const snap = { service: "sentry", label: "", ok: true, fetchedAt: NOW, metrics: [], items: [item("small-bad", "bad", 1), item("huge-warn", "warn", 9999), item("big-bad", "bad", 50), item("tie-new", "bad", 1, NOW + 1)] } as ServiceSnapshot;
  assert.deepEqual(mergeInbox([snap], NOW + 2).map((i) => i.id), ["big-bad", "tie-new", "small-bad", "huge-warn"]);
});

test("Impact: production outranks preview, the default branch outranks a PR branch", async () => {
  const deploys = (target: string | null) => async () => ({
    deployments: [{ uid: "d1", url: "x.vercel.app", created: NOW - HOUR, state: "ERROR", target, meta: { githubCommitRef: "main" } }],
  });
  const prod = await runConnector(CONNECTORS.find((c) => c.id === "vercel")!, { project: "p", token: "t" }, deploys("production"), NOW);
  const prev = await runConnector(CONNECTORS.find((c) => c.id === "vercel")!, { project: "p", token: "t" }, deploys(null), NOW);
  assert.equal(prod.items[0].impact?.score, WEIGHT.prodDeploy);
  assert.equal(prod.items[0].kind, "vercel.prod-failed");
  assert.equal(prod.items[0].signal, "vercel:production");
  assert.equal(prev.items[0].impact?.score, WEIGHT.previewDeploy);
  assert.ok(WEIGHT.defaultBranchCi > WEIGHT.prBranchCi);
});

// ---------- Drafted fixes ----------

function countingBuild() {
  const calls: string[] = [];
  const build: typeof buildContext = (service, id, deps) => {
    calls.push(`${service}:${id}`);
    return buildContext(service, id, deps);
  };
  return { calls, build };
}

test("Drafts: regressions and payment spikes are drafted once, read-only, and no agent starts", async () => {
  const methods: string[] = [];
  const base = demoHttp(NOW);
  const http: Http = (url, init) => {
    methods.push(init?.method ?? "GET");
    return base(url, init);
  };
  const snapshots = await demoSnapshots();
  const inbox = mergeInbox(snapshots, NOW);
  methods.length = 0; // only count what drafting fetches
  const threadsBefore = listThreads().length;
  const { calls, build } = countingBuild();
  const cache = new DraftCache(build);
  const deps = { http, configFor: (id: ServiceId) => DEMO_CONFIG[id], now: NOW, demo: false };

  cache.sync(inbox, snapshots, deps);
  assert.equal(cache.status("sentry", "se-9001"), "drafting");
  await cache.settled();
  assert.deepEqual(calls.sort(), ["sentry:se-9001", `stripe:${inbox.find((i) => i.service === "stripe")!.id}`].sort());
  assert.equal(cache.status("sentry", "se-9001"), "ready");
  assert.match(cache.get("sentry", "se-9001")!.prompt, /Regressed: TypeError/);
  assert.equal(cache.status("github", "gh-run-2001"), undefined, "CI failures aren't drafted");
  assert.equal(cache.status("posthog", inbox.find((i) => i.service === "posthog")!.id), undefined);

  // A refresh doesn't rebuild.
  cache.sync(inbox, snapshots, { ...deps, now: NOW + MINUTE });
  await cache.settled();
  assert.equal(calls.length, 2);

  // Drafting only reads, and never creates a thread or spawns an agent.
  assert.ok(methods.length > 0 && methods.every((m) => m === "GET"), methods.join(","));
  assert.equal(listThreads().length, threadsBefore);

  // Items with a fix under way are skipped; items that left the inbox are forgotten.
  cache.sync(inbox.filter((i) => i.service !== "stripe"), snapshots, deps, (i) => i.id === "se-9001");
  assert.equal(cache.size, 0);
});

test("Drafts: only serious kinds, and only when bad", () => {
  const i = (kind: InboxItem["kind"], tone: InboxItem["tone"] = "bad"): InboxItem => ({ id: "x", service: "sentry", tone, title: "", at: 0, kind });
  assert.ok(shouldDraft(i("sentry.regressed")));
  assert.ok(shouldDraft(i("sentry.fatal")));
  assert.ok(shouldDraft(i("vercel.prod-failed")));
  assert.ok(shouldDraft(i("stripe.failed-payments")));
  assert.ok(!shouldDraft(i("stripe.failed-payments", "warn")), "a few failures aren't a spike");
  assert.ok(!shouldDraft(i("sentry.new", "warn")));
  assert.ok(!shouldDraft(i("vercel.preview-failed", "warn")));
  assert.ok(!shouldDraft(i("github.ci-failed")));
});

test("Drafts: a failed build is retried only after ten minutes", async () => {
  let n = 0;
  const cache = new DraftCache(async () => {
    n++;
    throw new Error("down");
  });
  const item: InboxItem = { id: "se-1", service: "sentry", tone: "bad", title: "", at: 0, kind: "sentry.regressed", fixability: { score: 80, label: "likely", reasons: [] } };
  const deps = (now: number) => ({ http: demoHttp(now), configFor: () => undefined, now, demo: false });
  cache.sync([item], [], deps(NOW));
  await cache.settled();
  assert.equal(cache.status("sentry", "se-1"), "failed");
  cache.sync([item], [], deps(NOW + 5 * MINUTE));
  cache.sync([item], [], deps(NOW + 11 * MINUTE));
  await cache.settled();
  assert.equal(n, 2);
});

// ---------- Fix verification ----------

function thread(source: ThreadSource, verify?: Verification): Thread {
  return {
    id: "t1",
    title: "Fix",
    agent: "claude",
    permission: "ask",
    repoPath: "/r",
    worktreePath: "/w",
    branch: "sw/x",
    baseRef: "0",
    createdAt: 0,
    updatedAt: 0,
    status: "idle",
    costUsd: 0,
    archived: true,
    source,
    verify,
  };
}

function snap(service: ServiceId, readings: Record<string, Reading>, ok = true): ServiceSnapshot {
  return { service, label: service, ok, fetchedAt: NOW, metrics: [], items: [], readings };
}

/** Feeds successive snapshots through the verifier, the way board refreshes do, and returns each state. */
function replay(t: Thread, steps: { now: number; snaps: ServiceSnapshot[] }[]) {
  const seen: string[] = [];
  for (const s of steps) {
    const v = nextVerification(t, s.snaps, s.now);
    if (v) t.verify = v;
    seen.push(t.verify!.state);
  }
  return seen;
}

const T0 = NOW - 10 * HOUR;

test("Verify: Sentry waits for the deploy, an hour of quiet, then catches it coming back", () => {
  const t = thread({ service: "sentry", itemId: "se-1", title: "x", signal: "sentry:1" });
  t.verify = startWatching(t, "archived", T0);
  assert.equal(t.verify?.state, "watching");
  const issue = (lastSeen: number): Reading => ({ type: "issue", lastSeen });
  const prod = (...at: number[]): Reading => ({ type: "runs", runs: at.map((a) => ({ ok: true, at: a })) });

  const states = replay(t, [
    { now: T0 + 5 * MINUTE, snaps: [snap("sentry", { "sentry:1": issue(T0 - MINUTE) }), snap("vercel", { "vercel:production": prod(T0 - HOUR) })] },
    { now: T0 + 30 * MINUTE, snaps: [snap("sentry", { "sentry:1": issue(T0 - MINUTE) }), snap("vercel", { "vercel:production": prod(T0 - HOUR, T0 + 20 * MINUTE) })] },
    { now: T0 + 90 * MINUTE, snaps: [snap("sentry", { "sentry:1": issue(T0 - MINUTE) }), snap("vercel", { "vercel:production": prod(T0 - HOUR, T0 + 20 * MINUTE) })] },
    // Sentry is down: the verdict stands.
    { now: T0 + 2 * HOUR, snaps: [snap("sentry", {}, false), snap("vercel", { "vercel:production": prod(T0 + 20 * MINUTE) })] },
    { now: T0 + 3 * HOUR, snaps: [snap("sentry", { "sentry:1": issue(T0 + 170 * MINUTE) }), snap("vercel", { "vercel:production": prod(T0 + 20 * MINUTE) })] },
  ]);
  assert.deepEqual(states, ["watching", "watching", "fixed", "fixed", "still"]);
  assert.match(t.verify!.reason, /^Came back after it was fixed\. Sentry saw it again after the fix deployed\.$/);
  assert.equal(t.verify!.changedAt, T0 + 3 * HOUR);
});

test("Verify: a deploy that started before Seamwell noticed the merge still counts, and the switch-over is forgiven", () => {
  // Seen live: GitHub merged at T0, Vercel started building 5 seconds later, went live 40 seconds
  // after that, and Seamwell only noticed the merge on its next look a minute later.
  const merged = T0;
  const t = thread({ service: "sentry", itemId: "se-1", title: "x", signal: "sentry:1" });
  t.verify = startWatching(t, "merged", merged + MINUTE, merged - MINUTE);
  assert.equal(t.verify!.since, merged - MINUTE, "counts from the merge, not from noticing it");
  const prod: Reading = { type: "runs", runs: [{ ok: true, at: merged + 5_000, live: merged + 45_000 }] };
  // One request on the old deploy failed 20 seconds after the new one went live: not the fix failing.
  const straggler: Reading = { type: "issue", lastSeen: merged + 65_000 };
  assert.deepEqual(replay(t, [{ now: merged + 10 * MINUTE, snaps: [snap("sentry", { "sentry:1": straggler }), snap("vercel", { "vercel:production": prod })] }]), ["watching"]);
  assert.match(t.verify!.reason, /^No events since the fix deployed/);
  // Errors that keep coming well after the switch mean the fix didn't work.
  const again: Reading = { type: "issue", lastSeen: merged + 8 * MINUTE };
  assert.deepEqual(replay(t, [{ now: merged + 10 * MINUTE, snaps: [snap("sentry", { "sentry:1": again }), snap("vercel", { "vercel:production": prod })] }]), ["still"]);
});

test("Verify: Sentry without Vercel counts from the fix; a resolved issue is fixed", () => {
  const t = thread({ service: "sentry", itemId: "se-1", title: "x", signal: "sentry:1" });
  t.verify = startWatching(t, "merged", T0);
  assert.deepEqual(replay(t, [{ now: T0 + 2 * HOUR, snaps: [snap("sentry", {})] }]), ["fixed"]);
  assert.match(t.verify!.reason, /no longer lists it/);
  const u = thread({ service: "sentry", itemId: "se-1", title: "x", signal: "sentry:1" });
  u.verify = startWatching(u, "merged", T0);
  assert.deepEqual(replay(u, [{ now: T0 + 2 * HOUR, snaps: [snap("sentry", { "sentry:1": { type: "issue", lastSeen: T0 + HOUR } })] }]), ["still"]);
});

test("Verify: CI is decided by the next run on that branch, and can flip back", () => {
  const t = thread({ service: "github", itemId: "gh-run-1", title: "x", signal: "github:ci:main:CI" });
  t.verify = startWatching(t, "archived", T0);
  const runs = (...r: [boolean, number][]): Record<string, Reading> => ({ "github:ci:main:CI": { type: "runs", runs: r.map(([ok, at]) => ({ ok, at })) } });
  const states = replay(t, [
    { now: T0 + MINUTE, snaps: [snap("github", runs([false, T0 - HOUR]))] },
    { now: T0 + HOUR, snaps: [snap("github", runs([false, T0 - HOUR], [false, T0 + 30 * MINUTE]))] },
    { now: T0 + 2 * HOUR, snaps: [snap("github", runs([false, T0 - HOUR], [false, T0 + 30 * MINUTE], [true, T0 + 90 * MINUTE]))] },
  ]);
  assert.deepEqual(states, ["watching", "still", "fixed"]);
  assert.equal(t.verify!.reason, "The latest CI run on main passed.");
});

test("Verify: Vercel production deploys", () => {
  const t = thread({ service: "vercel", itemId: "vc-1", title: "x", signal: "vercel:production" });
  t.verify = startWatching(t, "merged", T0);
  const r = (ok: boolean): Record<string, Reading> => ({ "vercel:production": { type: "runs", runs: [{ ok, at: T0 + HOUR }] } });
  assert.deepEqual(replay(t, [{ now: T0 + 2 * HOUR, snaps: [snap("vercel", r(false))] }, { now: T0 + 3 * HOUR, snaps: [snap("vercel", r(true))] }]), ["still", "fixed"]);
});

test("Verify: Stripe waits six hours unless failures keep spiking", () => {
  const usual = { type: "failures" as const, usualPerDay: 0.5 };
  const t = thread({ service: "stripe", itemId: "st-1", title: "x", signal: "stripe:failed-payments" });
  t.verify = startWatching(t, "archived", T0);
  const before = Array.from({ length: 12 }, (_, i) => T0 - i * 5 * MINUTE);
  assert.deepEqual(
    replay(t, [
      { now: T0 + HOUR, snaps: [snap("stripe", { "stripe:failed-payments": { ...usual, times: [...before, T0 + 20 * MINUTE] } })] },
      { now: T0 + 7 * HOUR, snaps: [snap("stripe", { "stripe:failed-payments": { ...usual, times: [...before, T0 + 20 * MINUTE] } })] },
    ]),
    ["watching", "fixed"],
  );
  const u = thread({ service: "stripe", itemId: "st-1", title: "x", signal: "stripe:failed-payments" });
  u.verify = startWatching(u, "archived", T0);
  const after = [10, 20, 30, 40, 50].map((m) => T0 + m * MINUTE);
  assert.deepEqual(replay(u, [{ now: T0 + HOUR, snaps: [snap("stripe", { "stripe:failed-payments": { ...usual, times: [...before, ...after] } })] }]), ["still"]);
});

test("Verify: PostHog needs a full day back within 25% of the pre-drop baseline", () => {
  const since = startOfDayUTC(NOW) - 2 * DAY + 15 * HOUR; // mid-afternoon two days ago
  const t = thread({ service: "posthog", itemId: "ph-1", title: "x", signal: "posthog:key:checkout", baseline: 40 });
  t.verify = startWatching(t, "archived", since);
  // The reading's own baseline (12) is dragged down by the drop; the thread keeps the one from before it.
  // Each snapshot holds complete days up to the day before `now`.
  const at = (now: number, counts: number[]) => ({
    now,
    snaps: [
      snap("posthog", {
        "posthog:key:checkout": { type: "daily", days: counts.map((count, i) => ({ start: startOfDayUTC(now) - (counts.length - i) * DAY, count })), baseline: 12, today: 5, dayFraction: 0.6 },
      }),
    ],
  });
  const states = replay(t, [at(since + 2 * HOUR, [40, 38, 41]), at(NOW - DAY, [38, 41, 11]), at(NOW, [41, 11, 20]), at(NOW + DAY, [11, 20, 33])]);
  assert.deepEqual(states, ["watching", "watching", "still", "fixed"]);
  assert.equal(t.verify!.reason, "checkout is back within 25% of its usual daily count.");
});

test("Verify: the demo's fixed Sentry issue checks out as fixed against the fixtures", async () => {
  const t = thread({ service: "sentry", itemId: `se-${DEMO_FIXED_ISSUE.id}`, title: "x", signal: `sentry:${DEMO_FIXED_ISSUE.id}` });
  t.verify = startWatching(t, "archived", NOW - 6 * HOUR);
  assert.deepEqual(replay(t, [{ now: NOW, snaps: await demoSnapshots() }]), ["fixed"]);
  // While the regression it's not about keeps firing: a thread for it would be still happening.
  const r = thread({ service: "sentry", itemId: "se-9001", title: "x", signal: "sentry:9001" });
  r.verify = startWatching(r, "archived", NOW - 6 * HOUR);
  assert.deepEqual(replay(r, [{ now: NOW, snaps: await demoSnapshots() }]), ["still"]);
});

test("Verify: items without a checkable signal aren't watched", () => {
  assert.equal(startWatching(thread({ service: "github", itemId: "gh-prs-stale", title: "x" }), "archived", T0), undefined);
  assert.equal(startWatching(thread({ service: "vercel", itemId: "vc-live", title: "x", kind: "vercel.live" }), "archived", T0), undefined);
});

// ---------- Inbox decoration and continuing ----------

test("Inbox: fix state is attached by signal, and fixed problems sink within their tone", () => {
  const item = (id: string, tone: InboxItem["tone"], signal?: string): InboxItem => ({ id, service: "sentry", tone, title: id, at: 0, signal });
  const fixed = thread({ service: "sentry", itemId: "se-old-id", title: "a", signal: "sentry:a" }, { state: "fixed", since: 0, trigger: "archived", reason: "ok", changedAt: 0 });
  const still = { ...thread({ service: "sentry", itemId: "se-b", title: "b", signal: "sentry:b" }, { state: "still", since: 0, trigger: "archived", reason: "again", changedAt: 0 }), id: "t2" };
  const open = { ...thread({ service: "sentry", itemId: "se-c", title: "c" }), id: "t3", archived: false };
  const out = decorate([item("se-a", "bad", "sentry:a"), item("se-b", "bad", "sentry:b"), item("se-c", "bad"), item("se-d", "warn")], [fixed, still, open], (i) => (i.id === "se-b" ? "ready" : undefined));
  assert.deepEqual(out.map((i) => i.id), ["se-b", "se-c", "se-a", "se-d"]);
  assert.deepEqual(out.map((i) => i.fix?.state), ["still", "open", "fixed", undefined]);
  assert.equal(out[0].fix?.reason, "again");
  assert.equal(out[0].draft, "ready");
  assert.equal(threadFor(item("se-c", "bad"), [open])?.id, "t3", "older threads match by item id");
});

test("Continue: the follow-up says why and carries the new evidence", () => {
  const p = reopenPrompt("Came back after it was fixed. Sentry saw it again after the fix deployed.", "## The problem\nX");
  assert.match(p, /happening again/);
  assert.match(p, /Sentry saw it again/);
  assert.match(p, /already on this branch/);
  assert.ok(p.endsWith("## The problem\nX"));
});

test("Merge detection: watching starts once the thread's branch is on main", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-test-merge-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "a"), "1");
  git("add", ".");
  git("commit", "-qm", "init");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "sw/fix");
  assert.equal(await mergedInto(dir, "sw/fix", base), null, "no commits of its own yet");
  fs.writeFileSync(path.join(dir, "a"), "2");
  git("commit", "-qam", "fix");
  assert.equal(await mergedInto(dir, "sw/fix", base), null);
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "merge", "sw/fix");
  const merged = await mergedInto(dir, "sw/fix", base);
  assert.equal(merged?.into, "main");
  assert.equal(await mergedInto(dir, "sw/fix", base, merged?.tip), null, "a merge already counted (or continued from) isn't counted again");
  assert.equal(await mergedInto(dir, "sw/gone", base), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Merge detection: a PR that gh reports merged starts watching, even when it was squashed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-test-squash-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "a"), "1");
  git("add", ".");
  git("commit", "-qm", "init");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "sw/squashed");
  fs.writeFileSync(path.join(dir, "a"), "2");
  git("commit", "-qam", "fix");
  git("checkout", "-q", "main");

  const t: Thread = {
    ...thread({ service: "sentry", itemId: "se-5", title: "x", signal: "sentry:5" }),
    id: "squash01",
    archived: false,
    repoPath: dir,
    branch: "sw/squashed",
    baseRef: base,
    pr: { url: "https://github.com/a/b/pull/1", number: 1, repo: "a/b", state: "open" },
  };
  putThread(t);
  await detectMerges([getThread("squash01")!], NOW);
  assert.equal(getThread("squash01")!.verify, undefined, "an open PR on an unmerged branch isn't watched");

  putThread({ ...getThread("squash01")!, pr: { ...t.pr!, state: "merged" } });
  await detectMerges([getThread("squash01")!], NOW);
  const v = getThread("squash01")!.verify;
  assert.equal(v?.state, "watching");
  assert.equal(v?.trigger, "merged");
  assert.equal(getThread("squash01")!.watchedTip, git("rev-parse", "sw/squashed"));
  fs.rmSync(dir, { recursive: true, force: true });
});
