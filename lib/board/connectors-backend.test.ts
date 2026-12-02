/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { test } from "node:test";
import { clerk } from "./connectors/clerk";
import { render } from "./connectors/render";
import { supabase } from "./connectors/supabase";
import { runConnector } from "./service";
import type { Connector, Http } from "./types";
import { DAY, HOUR, startOfDayUTC } from "./util";

// `npm test` points SEAMWELL_DATA at a fresh temp folder, so the real credential file is never touched.
assert.ok((process.env.SEAMWELL_DATA ?? "").includes("sw-test"), "run with npm test so credentials go to a temp folder");

const NOW = Date.parse("2026-12-01T15:00:00Z");

const demoHttp = (c: Connector): Http => async (url) => c.demo!.http(url, NOW);

async function run(c: Connector, http: Http = demoHttp(c), cfg = c.demo!.config) {
  const snap = await runConnector(c, cfg, http, NOW);
  assert.equal(snap.ok, true, snap.error);
  return snap;
}
const metric = (s: Awaited<ReturnType<typeof run>>, id: string) => s.metrics.find((m) => m.id === id)!;

/** Wraps a connector's demo, rewriting the JSON for URLs that match. */
const patched = (c: Connector, match: RegExp, edit: (body: any, url: string) => any): Http => async (url) => {
  const body = JSON.parse(JSON.stringify(c.demo!.http(url, NOW)));
  return match.test(url) ? edit(body, url) : body;
};

// --- Render -------------------------------------------------------------------------------------

const WORKER = "srv-cr8k2m4qf0us73a1b2c0";
const CRON = "crn-cr8k3a1qf0us73a1b2d0";

test("Render demo: both services live, the earlier failure recovered, nothing in the inbox", async () => {
  const s = await run(render);
  assert.deepEqual(s.items, []);
  assert.equal(metric(s, "services").value, "All live");
  assert.equal(metric(s, "services").sub, "1 background worker · 1 cron job");
  assert.equal(metric(s, "services").tone, "ok");
  assert.equal(metric(s, "deploys").value, "6");
  assert.equal(metric(s, "deploys").series?.length, 7);
  assert.equal(metric(s, "deploys").series!.reduce((a, b) => a + b, 0), 6);
  assert.match(metric(s, "deploys").sub!, /acme-cron/);
  assert.equal(metric(s, "failed").value, "1");
  assert.equal(metric(s, "failed").sub, "All services recovered");

  const worker = s.readings![`render:deploy:${WORKER}`] as any;
  assert.equal(worker.type, "runs");
  assert.equal(worker.label, "deploy of acme-worker");
  assert.deepEqual(worker.runs.map((r: any) => r.ok), [true, true, false, true, true], "oldest first; the failure was followed by a good deploy");
  assert.ok(worker.runs.every((r: any, i: number) => i === 0 || r.at > worker.runs[i - 1].at));
  assert.equal((s.readings![`render:deploy:${CRON}`] as any).runs.length, 3);
  assert.deepEqual(s.readings![`render:suspended:${WORKER}`], { type: "issue", lastSeen: 0, resolved: true });
});

test("Render: a failed latest deploy is a bad item linked to its commit", async () => {
  const http = patched(render, new RegExp(`/services/${WORKER}/deploys`), (body) => {
    const failed = JSON.parse(JSON.stringify(body[0]));
    failed.deploy.id = "dep-failnew";
    failed.deploy.status = "update_failed";
    failed.deploy.createdAt = new Date(NOW - HOUR).toISOString();
    failed.deploy.commit = { id: "b7e2c4d9f0a1b3c5d7e9f1a2b4c6d8e0f2a4b6c8", message: "Batch webhook sends\n\nfewer connections", createdAt: new Date(NOW - HOUR).toISOString() };
    return [failed, ...body];
  });
  const s = await run(render, http);
  assert.equal(s.items.length, 1);
  const item = s.items[0];
  assert.equal(item.tone, "bad");
  assert.equal(item.kind, "render.deploy-failed");
  assert.equal(item.signal, `render:deploy:${WORKER}`);
  assert.equal(item.title, "Update failed on acme-worker");
  assert.match(item.detail!, /^Batch webhook sends · b7e2c4d · the previous deploy is still running$/);
  assert.deepEqual(item.refs, { sha: "b7e2c4d9f0a1b3c5d7e9f1a2b4c6d8e0f2a4b6c8", branch: "main" });
  assert.equal(item.href, `https://dashboard.render.com/worker/${WORKER}/deploys/dep-failnew`);
  assert.equal(item.at, NOW - HOUR);
  assert.ok(item.impact!.score > 0);
  assert.equal(metric(s, "services").value, "1 failing");
  assert.equal(metric(s, "failed").value, "2");
  assert.equal(metric(s, "failed").sub, "1 service still failing");
  const runs = (s.readings![item.signal!] as any).runs;
  assert.equal(runs[runs.length - 1].ok, false);
});

test("Render: a deploy in progress doesn't hide a failure, and doesn't count as one", async () => {
  const http = patched(render, new RegExp(`/services/${CRON}/deploys`), (body) => {
    const mk = (id: string, status: string, ago: number) => ({ cursor: id, deploy: { ...body[0].deploy, id, status, createdAt: new Date(NOW - ago).toISOString() } });
    return [mk("dep-building", "build_in_progress", 5 * 60_000), mk("dep-bad", "build_failed", 2 * HOUR), ...body];
  });
  const s = await run(render, http);
  assert.deepEqual(s.items.map((i) => i.id), ["rd-dep-bad"]);
  assert.equal(s.items[0].title, "Build failed on acme-cron");
});

test("Render: suspended services are flagged unless the team paused them", async () => {
  const http = patched(render, /\/services\?/, (body) => {
    body[0].service.suspended = "suspended";
    body[0].service.suspenders = ["billing"];
    body[1].service.suspended = "suspended";
    body[1].service.suspenders = ["user"];
    return body;
  });
  const s = await run(render, http);
  assert.equal(s.items.length, 1);
  const item = s.items[0];
  assert.equal(item.kind, "render.suspended");
  assert.equal(item.tone, "bad");
  assert.equal(item.signal, `render:suspended:${WORKER}`);
  assert.match(item.title, /acme-worker is suspended/);
  assert.match(item.detail!, /billing problem/);
  assert.equal((s.readings![`render:suspended:${WORKER}`] as any).resolved, false);
  assert.equal((s.readings![`render:suspended:${CRON}`] as any).resolved, false, "paused by the team is still a reading");
  assert.equal(metric(s, "services").value, "1 suspended");
  assert.match(metric(s, "services").sub!, /1 paused by you/);
});

test("Render: the API key only ever goes in the Authorization header", async () => {
  const seen: { url: string; auth?: string }[] = [];
  const http: Http = async (url, init) => {
    seen.push({ url, auth: init?.headers?.Authorization });
    return render.demo!.http(url, NOW);
  };
  await run(render, http, { token: "rnd_secret123" });
  assert.equal(seen.length, 3, "one list plus one deploys request per service");
  assert.ok(seen.every((x) => x.auth === "Bearer rnd_secret123" && !x.url.includes("rnd_secret123")));
});

// --- Supabase -----------------------------------------------------------------------------------

test("Supabase demo: acme-prod healthy, every service up, nothing in the inbox", async () => {
  const s = await run(supabase);
  assert.deepEqual(s.items, []);
  assert.equal(metric(s, "status").value, "Healthy");
  assert.equal(metric(s, "status").tone, "ok");
  assert.match(metric(s, "status").sub!, /^acme-prod · us-east-1 · Postgres 15\./);
  assert.equal(metric(s, "services").value, "5 of 5 healthy");
  assert.equal(metric(s, "services").sub, "Database, Auth, REST API, Realtime, Storage");
  assert.equal(metric(s, "requests").series?.length, 7);
  assert.ok(metric(s, "requests").series!.every((n) => n > 0));
  assert.match(metric(s, "requests").value, /^\d+(\.\d)?K$/);
  assert.equal(s.href, "https://supabase.com/dashboard/project/qzvkhmtrbwxanpdlcfoe");
  assert.deepEqual(s.readings!["supabase:health"], { type: "runs", runs: [{ ok: true, at: NOW }], label: "health check of acme-prod" });
});

test("Supabase: an unhealthy service is a bad item", async () => {
  const http = patched(supabase, /\/health\?/, (body) =>
    body.map((h: any) => (h.name === "auth" ? { ...h, healthy: false, status: "UNHEALTHY", error: "connection refused" } : h)),
  );
  const s = await run(supabase, http);
  assert.equal(s.items.length, 1);
  const item = s.items[0];
  assert.equal(item.tone, "bad");
  assert.equal(item.kind, "supabase.unhealthy");
  assert.equal(item.signal, "supabase:health");
  assert.equal(item.title, "Auth unhealthy on acme-prod");
  assert.equal(item.detail, "Auth: connection refused");
  assert.equal(item.impact!.reason, "Auth down");
  assert.equal(metric(s, "services").value, "4 of 5 healthy");
  assert.equal(metric(s, "services").tone, "bad");
  assert.equal((s.readings!["supabase:health"] as any).runs[0].ok, false);
});

test("Supabase: a paused project is a bad item and skips the health check", async () => {
  const urls: string[] = [];
  const base = patched(supabase, /\/projects\/[a-z]+$/, (body) => ({ ...body, status: "INACTIVE" }));
  const http: Http = async (url, init) => (urls.push(url), base(url, init));
  const s = await run(supabase, http);
  assert.ok(!urls.some((u) => u.includes("/health")));
  assert.equal(s.items[0].title, "acme-prod is paused");
  assert.equal(s.items[0].impact!.reason, "Database down");
  assert.equal(metric(s, "status").value, "Paused");
  assert.equal(metric(s, "services").value, "Not checked");
});

test("Supabase: usage without the analytics permission doesn't break the card", async () => {
  const { HttpError } = await import("./util");
  const http: Http = async (url) => {
    if (url.includes("usage.api-counts")) throw new HttpError(403, "api.supabase.com rejected the token (403).");
    return supabase.demo!.http(url, NOW);
  };
  const s = await run(supabase, http);
  assert.equal(metric(s, "requests").value, "Not available");
  assert.match(metric(s, "requests").sub!, /Usage analytics/);
  assert.equal(metric(s, "services").value, "5 of 5 healthy");
});

// --- Clerk --------------------------------------------------------------------------------------

test("Clerk demo: ~4,800 users, steady sign-ups, today on track, nothing in the inbox", async () => {
  const s = await run(clerk);
  assert.deepEqual(s.items, []);
  assert.equal(metric(s, "users").value, "4,812");
  const series = metric(s, "signups").series!;
  assert.equal(series.length, 7, "seven complete days, today excluded");
  assert.ok(series.every((n) => n >= 30 && n <= 45), `30–45 a day: ${series}`);
  const today = Number(metric(s, "today").value);
  assert.ok(today >= 12 && today <= 35, `today so far: ${today}`);
  assert.equal(s.badge, undefined);

  const r = s.readings!["clerk:signups"] as any;
  assert.equal(r.type, "daily");
  assert.equal(r.days.length, 8);
  assert.equal(r.days[7].start, startOfDayUTC(NOW) - DAY);
  assert.ok(r.baseline >= 30 && r.baseline <= 45);
  assert.equal(r.today, today);
  assert.equal(r.dayFraction, 15 / 24);
});

/** Demo users, with yesterday's sign-ups thinned to `keep` of them. */
const thinYesterday = (keep: number): Http => {
  const y0 = startOfDayUTC(NOW) - DAY;
  return patched(clerk, /\/users\?/, (users: any[]) => {
    let kept = 0;
    return users.filter((u) => u.created_at < y0 || u.created_at >= y0 + DAY || kept++ < keep);
  });
};

test("Clerk: a sign-up drop yesterday becomes an item", async () => {
  const s = await run(clerk, thinYesterday(8));
  assert.equal(s.items.length, 1);
  const item = s.items[0];
  assert.equal(item.kind, "clerk.signups-drop");
  assert.equal(item.signal, "clerk:signups");
  assert.equal(item.tone, "bad");
  assert.match(item.title, /^Sign-ups down \d+% yesterday$/);
  assert.match(item.detail!, /^8 yesterday, against a daily average of \d+ the week before$/);
  assert.match(item.impact!.reason, /^\d+ fewer sign-ups$/);
  assert.equal(metric(s, "signups").tone, "warn");
});

test("Clerk: a quiet morning today, or a small app, isn't a drop", async () => {
  const today0 = startOfDayUTC(NOW);
  const quietToday = patched(clerk, /\/users\?/, (users: any[]) => users.filter((u) => u.created_at < today0));
  assert.deepEqual((await run(clerk, quietToday)).items, []);

  // A handful of sign-ups a week: a zero day is normal.
  const tiny = patched(clerk, /\/users\?/, (users: any[]) => users.filter((_, i) => i % 12 === 0 && users[i].created_at < today0 - DAY));
  assert.deepEqual((await run(clerk, tiny)).items, []);
});

test("Clerk: a busy app pages up to the cap and only judges days it fully covers", async () => {
  // 400 sign-ups a day: three pages of 500 reach back about 3.75 days.
  const today0 = startOfDayUTC(NOW);
  const all: number[] = [];
  for (let t = NOW; t > today0 - 8 * DAY; t -= DAY / 400) all.push(Math.floor(t));
  const calls: string[] = [];
  const http: Http = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith("/count")) return { object: "total_count", total_count: 90_000 };
    const off = Number(u.searchParams.get("offset"));
    const lim = Number(u.searchParams.get("limit"));
    return all.slice(off, off + lim).map((t, i) => ({ id: `user_${off + i}`, object: "user", created_at: t }));
  };
  const s = await run(clerk, http, { key: "sk_test_x" });
  assert.equal(calls.filter((u) => u.includes("/users?")).length, 3);
  assert.equal(s.badge, "development instance");
  assert.match(metric(s, "signups").sub!, /newest 1,500 only/);
  const r = s.readings!["clerk:signups"] as any;
  assert.ok(r.days.length >= 2 && r.days.length < 8, "partial days are left out of the reading");
  assert.ok(r.days.every((d: any) => d.count === 400));
  assert.deepEqual(s.items, []);
});
