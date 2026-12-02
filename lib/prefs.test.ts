import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPrefs, CONNECTORS, stackOf } from "./board/service";
import type { BoardData, InboxItem, ServiceSnapshot } from "./board/types";
import { clean, getPrefs, savePrefs } from "./prefs";
import { judge, verifiable } from "./triage/verify";

const KNOWN = new Set<string>(CONNECTORS.map((c) => c.id));

test("prefs: unknown tools, options and junk are dropped before saving", () => {
  const p = clean(
    { stack: ["github", "nope", "github", 4, "sentry"], accent: "neon", density: "compact", brandTint: "yes", hiddenMetrics: { github: ["prs", 3], nope: ["x"] }, collapsed: ["vercel", "zzz"] },
    KNOWN,
  );
  assert.deepEqual(p, { stack: ["github", "sentry"], collapsed: ["vercel"], hiddenMetrics: { github: ["prs"] }, density: "compact" });
});

test("prefs: saving merges into what's there", () => {
  savePrefs({ stack: ["sentry"], accent: "purple" });
  savePrefs({ density: "compact" });
  assert.deepEqual(getPrefs(), { stack: ["sentry"], accent: "purple", density: "compact" });
  savePrefs({ stack: undefined, accent: undefined, density: undefined });
});

const snap = (service: ServiceSnapshot["service"]): ServiceSnapshot => ({ service, label: service, ok: true, fetchedAt: 0, metrics: [], items: [] });
const item = (service: InboxItem["service"], id: string): InboxItem => ({ id, service, tone: "bad", title: id, at: 0 });

test("board: shows the chosen tools in the chosen order, and only their inbox items", () => {
  const data: BoardData = {
    demo: false,
    snapshots: [snap("github"), snap("sentry"), snap("stripe")],
    inbox: [item("github", "a"), item("sentry", "b"), item("stripe", "c")],
    connected: ["github", "sentry", "stripe"],
  };
  const out = applyPrefs(data, { stack: ["stripe", "github", "gitlab"] });
  assert.deepEqual(out.stack, ["stripe", "github", "gitlab"], "a chosen tool that isn't connected stays in the stack");
  assert.deepEqual(out.snapshots.map((s) => s.service), ["stripe", "github"]);
  assert.deepEqual(out.inbox.map((i) => i.id), ["a", "c"]);
});

test("board: with no choice saved, every connected tool shows in catalogue order", () => {
  assert.deepEqual(stackOf({}, ["stripe", "github"]), ["github", "stripe"]);
});

test("verify: newer tools' runs and incidents are checked without per-service code", () => {
  assert.ok(verifiable({ service: "netlify", itemId: "x", title: "t", signal: "netlify:production" }));
  assert.ok(!verifiable({ service: "github", itemId: "x", title: "t", signal: "github:prs:stale" }));
  const base = { since: 1000, ok: new Set(["netlify", "pagerduty"] as const), now: 5000 };
  const runs = (ok: boolean) => ({ "netlify:production": { type: "runs" as const, runs: [{ ok: false, at: 500 }, { ok, at: 2000 }], label: "production deploy" } });
  const src = { service: "netlify" as const, itemId: "x", title: "t", signal: "netlify:production" };
  assert.equal(judge({ ...base, source: src, readings: runs(true) })?.reason, "The latest production deploy passed.");
  assert.equal(judge({ ...base, source: src, readings: runs(false) })?.state, "still");

  const inc = { service: "pagerduty" as const, itemId: "x", title: "t", signal: "pagerduty:incident:P1" };
  const reading = (lastSeen: number, resolved?: boolean) => ({ "pagerduty:incident:P1": { type: "issue" as const, lastSeen, resolved } });
  assert.equal(judge({ ...base, source: inc, readings: reading(900) })?.state, "watching");
  assert.equal(judge({ ...base, source: inc, readings: reading(3000) })?.state, "still");
  assert.equal(judge({ ...base, source: inc, readings: reading(3000, true) })?.state, "fixed");
});
