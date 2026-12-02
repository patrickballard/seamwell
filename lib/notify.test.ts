import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxItem } from "./board/types";
import { RateLimiter } from "./notify/limiter";
import {
  approvalMessage,
  checkUrl,
  finishedMessage,
  incidentMessage,
  redact,
  slackEscape,
  slackPayload,
  verifyMessage,
  webhookPayload,
} from "./notify/payload";
import { newRed } from "./notify/service";
import { clearNotifyCacheForTests, saveSettings, settingsView, webhookUrl } from "./notify/config";
import { setSecretStoreForTests } from "./secrets";

const APP = "http://127.0.0.1:3114";
const NOW = Date.UTC(2026, 11, 2, 12);

const item = (over: Partial<InboxItem> = {}): InboxItem => ({ id: "9001", service: "sentry", tone: "bad", title: "TypeError in checkout", at: NOW, signal: "sentry:9001", ...over });

// ---------- Redaction ----------

test("redact: keeps one short line and hides anything that looks like a secret", () => {
  assert.equal(redact("TypeError: x is undefined\n    at checkout (app/api/checkout/route.ts:12:5)\n    at next"), "TypeError: x is undefined");
  assert.equal(redact("TypeError: boom at handler (/srv/app.js:10:3) at x"), "TypeError: boom");
  const secrets = [
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "sk_live_51Habcdefghijklmnop",
    "rk_test_abcdefgh12345678",
    "xoxb-1234567890-abcdefghij",
    "Bearer abc.def.ghi",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk",
    "https://user:pass@example.com/x",
    "https://hooks.slack.com/services/T000/B000/XXXXXXXX",
    "token=abcdef123",
    "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  ];
  for (const s of secrets) {
    const out = redact(`Failed with ${s} today`);
    assert.ok(!out.includes(s), `leaked ${s}: ${out}`);
    assert.match(out, /\[hidden\]/);
  }
  // Ordinary words survive.
  assert.equal(redact("Token expired for 38 users"), "Token expired for 38 users");
  assert.equal(redact("x".repeat(500)).length <= 160, true);
  assert.equal(redact(undefined), "");
});

test("slack: text is escaped so service data can't ping a channel or add links", () => {
  assert.equal(slackEscape("<!channel> & <https://evil|click>"), "&lt;!channel&gt; &amp; &lt;https://evil|click&gt;");
  const p = slackPayload(incidentMessage([item({ title: "<!channel> checkout down" })], APP, NOW));
  assert.ok(!JSON.stringify(p).includes("<!channel>"));
});

// ---------- Payloads ----------

test("payload: an incident carries title, tools, impact and a link, as Block Kit with fallback text", () => {
  const items = [
    item({ impact: { score: 380, reason: "38 users" }, detail: "Stack: at foo (bar.js:1:1)" }),
    item({ id: "pay", service: "stripe", title: "Failed payments spike", signal: "stripe:failed" }),
  ];
  const p = slackPayload(incidentMessage(items, APP, NOW));
  assert.match(p.text, /2 new problems on the board · TypeError in checkout · 38 users/);
  assert.equal(p.blocks[0].type, "header");
  const json = JSON.stringify(p);
  assert.match(json, /Sentry, Stripe/);
  assert.match(json, /<http:\/\/127\.0\.0\.1:3114\/\|Open in Seamwell>/);
  // The item's detail (stack traces, logs) is never sent.
  assert.ok(!json.includes("bar.js"));
});

test("payload: a generic webhook gets plain JSON with the same fields", () => {
  const t = { id: "t1", title: "Fix checkout", agent: "claude" as const, status: "idle" as const, costUsd: 0.42, source: { service: "sentry" as const, itemId: "9001", title: "TypeError" } };
  const p = webhookPayload(finishedMessage(t, APP, NOW));
  assert.deepEqual(p, {
    source: "seamwell",
    event: "finished",
    headline: "Claude Code finished",
    title: "Fix checkout",
    detail: "Cost so far: $0.42 (API-equivalent).",
    tools: ["Sentry"],
    link: `${APP}/#t1`,
    at: new Date(NOW).toISOString(),
    text: "Claude Code finished · Fix checkout · Cost so far: $0.42 (API-equivalent).",
  });
});

test("payload: approvals name the tool, never the command", () => {
  const m = approvalMessage({ id: "t1", title: "Fix", agent: "claude" }, "Bash", 150_000, APP, NOW);
  assert.equal(m.detail, "It has waited 3 minutes to use Bash.");
  const odd = approvalMessage({ id: "t1", title: "Fix", agent: "claude" }, "rm -rf / && curl evil", 150_000, APP, NOW);
  assert.ok(!JSON.stringify(webhookPayload(odd)).includes("rm -rf"));
});

test("payload: verification says fixed, came back, or still happening", () => {
  const base = { id: "t1", title: "Fix", source: { service: "sentry" as const, itemId: "1", title: "TypeError in checkout" } };
  const v = (state: "fixed" | "still") => ({ state, since: 0, trigger: "archived" as const, reason: "No events for an hour", changedAt: 0 });
  assert.equal(verifyMessage({ ...base, verify: v("fixed") }, "watching", APP, NOW).headline, "Fix verified");
  assert.equal(verifyMessage({ ...base, verify: v("still") }, "fixed", APP, NOW).headline, "The problem came back");
  assert.equal(verifyMessage({ ...base, verify: v("still") }, "watching", APP, NOW).headline, "Still happening after the fix");
});

test("payload: webhook URLs must be https, or http on this machine", () => {
  assert.equal(checkUrl("https://hooks.slack.com/services/T/B/X"), null);
  assert.equal(checkUrl("https://example.com/hook?key=1"), null);
  assert.equal(checkUrl("http://127.0.0.1:5678/hook"), null);
  assert.match(checkUrl("http://example.com/hook")!, /https/);
  assert.match(checkUrl("ftp://x")!, /https/);
  assert.match(checkUrl("not a url")!, /URL/);
  assert.match(checkUrl("https://u:p@example.com")!, /credentials/);
  assert.match(checkUrl("https://hooks.slack.com/oops")!, /Slack/);
});

// ---------- Rate limiting ----------

test("rate limit: one message per key per 30 minutes, and it survives a restart", () => {
  const l = new RateLimiter();
  assert.equal(l.take("incident:sentry:9001", NOW), true);
  assert.equal(l.take("incident:sentry:9001", NOW + 29 * 60_000), false);
  assert.equal(l.take("incident:stripe:failed", NOW + 60_000), true);
  assert.equal(l.take("incident:sentry:9001", NOW + 30 * 60_000), true);
  const restored = new RateLimiter(undefined, l.toJSON());
  assert.equal(restored.take("incident:sentry:9001", NOW + 31 * 60_000), false);
  restored.prune(NOW + 2 * 3_600_000);
  assert.deepEqual(restored.toJSON(), {});
});

test("rate limit: a flapping problem is sent once, and the first look sends nothing", () => {
  const l = new RateLimiter();
  const first = newRed(undefined, [item()], l, NOW);
  assert.deepEqual(first.send, []);
  assert.deepEqual(first.seen, ["sentry:9001"]);
  // It clears, then comes back twice within half an hour.
  const gone = newRed(first.seen, [], l, NOW + 60_000);
  const back = newRed(gone.seen, [item()], l, NOW + 120_000);
  assert.equal(back.send.length, 1);
  const gone2 = newRed(back.seen, [], l, NOW + 180_000);
  const back2 = newRed(gone2.seen, [item()], l, NOW + 240_000);
  assert.equal(back2.send.length, 0);
  // Warnings aren't red.
  assert.deepEqual(newRed([], [item({ tone: "warn", signal: "w" })], l, NOW).send, []);
});

// ---------- Settings ----------

test("settings: the URL is stored like a token and only ever shown masked", () => {
  const mem = new Map<string, string>();
  setSecretStoreForTests({ label: "Test store", get: (k) => mem.get(k), set: (k, v) => void mem.set(k, v), delete: (k) => void mem.delete(k) });
  try {
    clearNotifyCacheForTests();
    const url = "https://hooks.slack.com/services/T000/B000/abcdWXYZ";
    saveSettings({ url, events: { finished: true } });
    assert.equal(mem.get("notify.webhook"), url);
    clearNotifyCacheForTests();
    assert.equal(webhookUrl(), url);
    const v = settingsView();
    assert.equal(v.url, "••••WXYZ");
    assert.equal(v.kind, "slack");
    assert.equal(v.events.finished, true);
    assert.ok(!JSON.stringify(v).includes("hooks.slack.com"));
    saveSettings({ url: null });
    assert.equal(mem.has("notify.webhook"), false);
    assert.equal(settingsView().configured, false);
  } finally {
    setSecretStoreForTests(null);
    clearNotifyCacheForTests();
  }
});
