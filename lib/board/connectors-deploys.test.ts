/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cloudflare } from "./connectors/cloudflare";
import { gitlab } from "./connectors/gitlab";
import { netlify } from "./connectors/netlify";
import { runConnector } from "./service";
import type { Connector } from "./types";
import { DAY, HOUR } from "./util";

const NOW = Date.parse("2026-12-01T15:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

async function demo(c: Connector) {
  const s = await runConnector(c, c.demo!.config, async (url) => c.demo!.http(url, NOW), NOW);
  assert.equal(s.ok, true, s.error);
  return s;
}
type Snap = Awaited<ReturnType<typeof demo>>;
const metric = (s: Snap, id: string) => s.metrics.find((m) => m.id === id)!;
const runs = (s: Snap, signal: string) => {
  const r = s.readings?.[signal];
  assert.equal(r?.type, "runs", `reading for ${signal}`);
  return r as Extract<NonNullable<typeof r>, { type: "runs" }>;
};

test("Demo data is deterministic and unknown URLs throw", () => {
  for (const c of [gitlab, netlify, cloudflare]) {
    assert.ok(c.demo, `${c.id} has demo data`);
    assert.throws(() => c.demo!.http("https://example.com/nope", NOW), /fixture/);
  }
  assert.deepEqual(netlify.demo!.http(`https://api.netlify.com/api/v1/sites/${netlify.demo!.config.site}/deploys?per_page=100`, NOW), netlify.demo!.http(`https://api.netlify.com/api/v1/sites/${netlify.demo!.config.site}/deploys?per_page=100`, NOW));
});

test("GitLab demo: green main, recovered MR pipeline, one stale-MR summary", async () => {
  const s = await demo(gitlab);
  assert.equal(s.href, "https://gitlab.com/acme/mobile-api");
  assert.equal(metric(s, "pipeline").label, "Pipeline on main");
  assert.equal(metric(s, "pipeline").value, "Passing");
  assert.equal(metric(s, "pipeline").tone, "ok");
  assert.equal(metric(s, "mrs").value, "4");
  assert.equal(metric(s, "mrs").sub, "2 awaiting review · 1 draft");
  assert.equal(metric(s, "pipelines").value, "21");
  assert.equal(metric(s, "pipelines").sub, "2 failed");
  assert.equal(metric(s, "pipelines").series?.length, 7);
  assert.equal(metric(s, "pipelines").series!.reduce((a, b) => a + b, 0), 21);

  // The push-token MR failed, then went green: no item. The scratch branch has no MR: no item.
  assert.equal(s.items.length, 1);
  const [stale] = s.items;
  assert.equal(stale.kind, "gitlab.stale-mrs");
  assert.equal(stale.tone, "info");
  assert.equal(stale.title, "2 merge requests open over 5 days");
  assert.match(stale.detail!, /^Oldest: !209 Rate-limit device registration · !211 Upgrade to Go 1.23$/);
  assert.equal(stale.signal, undefined, "nothing to verify a fix by");

  // Merge request pipelines are named after their source branch.
  assert.deepEqual(runs(s, "gitlab:pipeline:feature/push-tokens").runs.map((r) => r.ok), [false, true]);
  assert.equal(runs(s, "gitlab:pipeline:feature/push-tokens").label, "pipeline on feature/push-tokens");
  const main = runs(s, "gitlab:pipeline:main").runs;
  assert.equal(main.length, 14, "canceled pipelines aren't runs");
  assert.ok(main.every((r, i) => i === 0 || r.at >= main[i - 1].at), "oldest first");
  assert.ok(!Object.keys(s.readings!).some((k) => k.includes("refs/merge-requests")));
});

test("GitLab: a failing pipeline on main is a bad item with sha and branch; a fixed one clears", async () => {
  const pipe = (id: number, ref: string, status: string, ago: number) => ({ id, iid: id, sha: `sha${id}`, ref, status, source: "push", created_at: iso(NOW - ago), updated_at: iso(NOW - ago), web_url: `https://gl.example.com/a/b/-/pipelines/${id}` });
  const make = (pipelines: any[]) => async (url: string) => {
    assert.ok(url.startsWith("https://gl.example.com/api/v4/projects/a%2Fb"), url);
    if (url.includes("/merge_requests")) return [{ iid: 3, title: "Add retries", draft: false, source_branch: "retries", created_at: iso(NOW - DAY), reviewers: [] }];
    if (url.includes("/pipelines")) return pipelines;
    return { default_branch: "main", web_url: "https://gl.example.com/a/b" };
  };
  const cfg = { project: "a/b", token: "t", host: "https://gl.example.com/" };

  const broken = await runConnector(gitlab, cfg, make([pipe(2, "main", "failed", HOUR), pipe(1, "main", "success", 5 * HOUR), pipe(3, "refs/merge-requests/3/head", "failed", 2 * HOUR)]), NOW);
  assert.equal(broken.ok, true, broken.error);
  assert.equal(metric(broken, "pipeline").value, "Failing");
  assert.deepEqual(broken.items.map((i) => [i.title, i.tone, i.signal]), [
    ["Pipeline failing on main", "bad", "gitlab:pipeline:main"],
    ["Pipeline failing on retries", "warn", "gitlab:pipeline:retries"],
  ]);
  assert.deepEqual(broken.items[0].refs, { sha: "sha2", branch: "main" });
  assert.equal(broken.items[0].impact?.reason, "Blocks main");
  assert.equal(broken.items[1].impact?.reason, "MR branch");
  assert.match(broken.items[1].detail!, /!3 Add retries/);
  assert.equal(broken.items[0].href, "https://gl.example.com/a/b/-/pipelines/2");

  const fixed = await runConnector(gitlab, cfg, make([pipe(4, "main", "success", 10 * 60_000), pipe(2, "main", "failed", HOUR)]), NOW);
  assert.equal(metric(fixed, "pipeline").value, "Passing");
  assert.equal(fixed.items.length, 0);
  assert.deepEqual(runs(fixed, "gitlab:pipeline:main").runs.map((r) => r.ok), [false, true]);
});

test("GitLab: an empty project and a missing project path", async () => {
  const http = async (url: string) => (url.endsWith("%2Fempty") ? { default_branch: "main", web_url: "https://gitlab.com/a/empty" } : []);
  const s = await runConnector(gitlab, { project: "a/empty", token: "t" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "pipeline").value, "No runs");
  assert.equal(metric(s, "pipeline").tone, "neutral");
  assert.equal(metric(s, "mrs").value, "0");
  assert.deepEqual(metric(s, "pipelines").series, [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(s.items.length, 0);
  assert.deepEqual(s.readings, {});

  const bad = await runConnector(gitlab, { project: " ", token: "t" }, http, NOW);
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /group\/project/);
  const insecure = await runConnector(gitlab, { project: "a/b", token: "t", host: "http://gitlab.internal" }, http, NOW);
  assert.match(insecure.error!, /https/);
});

test("GitLab: busy projects are capped and don't chart a partial week", async () => {
  const pipelines = Array.from({ length: 100 }, (_, i) => ({ id: i, iid: i, sha: `s${i}`, ref: i < 10 ? `b${i}` : "main", status: i < 10 ? "failed" : "success", created_at: iso(NOW - HOUR - i * 60_000), web_url: "#" }));
  const mrs = Array.from({ length: 100 }, (_, i) => ({ iid: i, title: `MR ${i}`, draft: false, source_branch: `b${i}`, created_at: iso(NOW - 9 * DAY), reviewers: [] }));
  const http = async (url: string) => (url.includes("/pipelines") ? pipelines : url.includes("/merge_requests") ? mrs : { default_branch: "main", web_url: "https://gitlab.com/a/b" });
  const s = await runConnector(gitlab, { project: "a/b", token: "t" }, http, NOW);
  assert.equal(metric(s, "pipelines").value, "100+");
  assert.equal(metric(s, "pipelines").series, undefined);
  assert.equal(metric(s, "mrs").value, "100+");
  assert.equal(s.items.filter((i) => i.kind === "gitlab.pipeline-failed").length, 6);
  assert.deepEqual(s.items.filter((i) => i.kind === "gitlab.stale-mrs").map((i) => i.title), ["100+ merge requests open over 5 days"]);
});

test("Netlify demo: production fine, one failed deploy preview on blog/launch-post", async () => {
  const s = await demo(netlify);
  assert.equal(s.href, "https://app.netlify.com/sites/acme-marketing");
  assert.equal(metric(s, "prod").value, "Ready");
  assert.equal(metric(s, "prod").tone, "ok");
  assert.equal(metric(s, "prod").sub, "7h ago · Update pricing FAQ");
  assert.equal(metric(s, "deploys").value, "15");
  assert.equal(metric(s, "deploys").sub, "9 to production");
  assert.equal(metric(s, "deploys").series?.length, 7);
  assert.equal(metric(s, "failed").value, "2");
  assert.equal(metric(s, "failed").tone, "warn");

  assert.equal(s.items.length, 1, "the recovered soc2-page preview isn't flagged");
  const [item] = s.items;
  assert.equal(item.title, "Preview build failed on blog/launch-post");
  assert.equal(item.tone, "warn");
  assert.equal(item.kind, "netlify.preview-failed");
  assert.equal(item.signal, "netlify:branch:blog/launch-post");
  assert.equal(item.at, NOW - 5 * HOUR);
  assert.equal(item.refs?.branch, "blog/launch-post");
  assert.match(item.refs!.sha!, /^[0-9a-f]{40}$/);
  assert.match(item.href!, /^https:\/\/app\.netlify\.com\/sites\/acme-marketing\/deploys\/[0-9a-f]{24}$/);
  assert.equal(item.impact?.reason, "Preview only");
  assert.equal(item.detail, "Build script returned non-zero exit code: 2 · Add launch post images");

  const prod = runs(s, "netlify:production");
  assert.equal(prod.label, "production deploy");
  assert.equal(prod.runs.length, 9);
  assert.ok(prod.runs.every((r) => r.ok));
  assert.deepEqual(runs(s, "netlify:branch:blog/launch-post").runs.map((r) => r.ok), [true, false]);
  assert.equal(runs(s, "netlify:branch:blog/launch-post").label, "preview build on blog/launch-post");
  assert.deepEqual(runs(s, "netlify:branch:soc2-page").runs.map((r) => r.ok), [false, true]);
});

test("Netlify: a failed production deploy is bad until the next good one; canceled builds aren't failures", async () => {
  const d = (id: string, state: string, ago: number, context = "production", error?: string) => ({ id, state, context, branch: "main", commit_ref: `sha-${id}`, title: `commit ${id}`, error_message: error ?? null, created_at: iso(NOW - ago), admin_url: "https://app.netlify.com/sites/s", ssl_url: "https://s.example.com" });
  const http = (deploys: any[]) => async (url: string) => {
    assert.equal(url, "https://api.netlify.com/api/v1/sites/site-1/deploys?per_page=100");
    return deploys;
  };
  const cfg = { site: "site-1", token: "t" };

  const broken = await runConnector(netlify, cfg, http([d("c", "error", HOUR, "production", "Canceled build"), d("b", "error", 2 * HOUR, "production", "Build script returned non-zero exit code: 1"), d("a", "ready", DAY)]), NOW);
  assert.equal(broken.ok, true, broken.error);
  assert.equal(metric(broken, "prod").value, "Failed");
  assert.equal(metric(broken, "failed").value, "1");
  assert.equal(metric(broken, "failed").tone, "bad");
  assert.deepEqual(broken.items.map((i) => [i.title, i.tone, i.kind, i.signal, i.refs?.sha]), [["Production deploy failed on main", "bad", "netlify.prod-failed", "netlify:production", "sha-b"]]);
  assert.equal(broken.items[0].impact?.reason, "Production");

  const fixed = await runConnector(netlify, cfg, http([d("d", "ready", 10 * 60_000), d("b", "error", 2 * HOUR, "production", "Build script returned non-zero exit code: 1"), d("a", "ready", DAY)]), NOW);
  assert.equal(fixed.items.length, 0);
  assert.equal(metric(fixed, "prod").value, "Ready");
  assert.deepEqual(runs(fixed, "netlify:production").runs.map((r) => r.ok), [true, false, true]);
});

test("Netlify: a site with no deploys", async () => {
  const s = await runConnector(netlify, { site: "x", token: "t" }, async () => [], NOW);
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "prod").value, "No deploys");
  assert.equal(metric(s, "deploys").value, "0");
  assert.equal(metric(s, "failed").tone, "ok");
  assert.equal(s.items.length, 0);
});

test("Cloudflare demo: the docs site is healthy, with readings for every environment", async () => {
  const s = await demo(cloudflare);
  assert.equal(s.href, "https://dash.cloudflare.com/8f3a2c1d9e7b4a6f5c0d1e2f3a4b5c6d/pages/view/acme-docs");
  assert.equal(metric(s, "prod").value, "Ready");
  assert.equal(metric(s, "prod").sub, "4h ago · Document webhook retries");
  assert.equal(metric(s, "prod").href, "https://docs.acme.com");
  assert.equal(metric(s, "deploys").value, "14");
  assert.equal(metric(s, "deploys").sub, "8 to production");
  assert.equal(metric(s, "deploys").series!.reduce((a, b) => a + b, 0), 14);
  assert.equal(metric(s, "failed").value, "0");
  assert.equal(metric(s, "failed").tone, "ok");
  assert.equal(s.items.length, 0);
  assert.equal(runs(s, "cloudflare:production").runs.length, 8);
  assert.equal(runs(s, "cloudflare:production").label, "production deploy");
  assert.equal(runs(s, "cloudflare:branch:orders-pagination-docs").runs.length, 2);
});

test("Cloudflare: failed deploys by environment, a later success clears, an empty project", async () => {
  const dep = (id: string, env: string, branch: string, stage: string, status: string, ago: number) => ({ id, environment: env, url: `https://${id}.p.pages.dev`, created_on: iso(NOW - ago), is_skipped: false, latest_stage: { name: stage, status }, deployment_trigger: { metadata: { branch, commit_hash: `sha-${id}`, commit_message: `msg ${id}` } } });
  const http = (prod: any[], preview: any[]) => async (url: string) => {
    const u = new URL(url);
    assert.equal(u.pathname, "/client/v4/accounts/acc/pages/projects/site/deployments");
    assert.equal(u.searchParams.get("per_page"), "25");
    return { success: true, result: u.searchParams.get("env") === "production" ? prod : preview, result_info: {} };
  };
  const cfg = { account: "acc", project: "site", token: "t" };

  const s = await runConnector(
    cloudflare,
    cfg,
    http([dep("p2", "production", "main", "build", "failure", HOUR), dep("p1", "production", "main", "deploy", "success", DAY)], [dep("v2", "preview", "fix-nav", "deploy", "success", 2 * HOUR), dep("v1", "preview", "fix-nav", "build", "failure", 3 * HOUR), dep("v3", "preview", "new-theme", "build", "failure", 4 * HOUR)]),
    NOW,
  );
  assert.equal(s.ok, true, s.error);
  assert.equal(metric(s, "prod").value, "Failed");
  assert.deepEqual(s.items.map((i) => [i.title, i.tone, i.kind, i.signal]), [
    ["Production deploy failed on main", "bad", "cloudflare.prod-failed", "cloudflare:production"],
    ["Preview build failed on new-theme", "warn", "cloudflare.preview-failed", "cloudflare:branch:new-theme"],
  ]);
  assert.equal(s.items[0].detail, "Failed at build · msg p2");
  assert.deepEqual(s.items[0].refs, { sha: "sha-p2", branch: "main" });
  assert.equal(s.items[0].href, "https://dash.cloudflare.com/acc/pages/view/site/p2");
  assert.deepEqual(runs(s, "cloudflare:branch:fix-nav").runs.map((r) => r.ok), [false, true], "fixed preview is a reading, not an item");

  const empty = await runConnector(cloudflare, cfg, http([], []), NOW);
  assert.equal(empty.ok, true, empty.error);
  assert.equal(metric(empty, "prod").value, "No deploys");
  assert.equal(empty.items.length, 0);

  const missing = await runConnector(cloudflare, { account: "", project: "site", token: "t" }, http([], []), NOW);
  assert.match(missing.error!, /Account ID/);
});
