import assert from "node:assert/strict";
import { test } from "node:test";
import { betterstack } from "./connectors/betterstack";
import { datadog, ddSite } from "./connectors/datadog";
import { pagerduty } from "./connectors/pagerduty";
import { runConnector } from "./service";
import type { Connector, Http, Metric, Reading } from "./types";
import { DAY, MINUTE } from "./util";

const NOW = Date.parse("2026-12-01T15:00:00Z");

/** Runs a connector against its own demo data, recording every URL it asks for. */
async function run(c: Connector, http?: Http, cfg = c.demo!.config) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const s = await runConnector(
    c,
    cfg,
    async (url, init) => {
      urls.push(url);
      headers.push(init?.headers ?? {});
      return http ? http(url, init) : c.demo!.http(url, NOW);
    },
    NOW,
  );
  assert.equal(s.ok, true, s.error);
  return { ...s, urls, headers };
}
const metric = (s: { metrics: Metric[] }, id: string) => s.metrics.find((m) => m.id === id)!;
const reading = (s: { readings?: Record<string, Reading> }, signal: string) => s.readings?.[signal];

// ---------------------------------------------------------------- Datadog

test("Datadog: the checkout monitor alerting is a bad item; the Postgres warning is a warn item", async () => {
  const s = await run(datadog);
  assert.equal(s.urls.length, 1, "one search covers a small org");
  assert.match(s.urls[0], /^https:\/\/api\.datadoghq\.com\/api\/v1\/monitor\/search\?per_page=100&page=0$/);
  assert.equal(s.headers[0]["DD-API-KEY"], "demo");
  assert.equal(s.headers[0]["DD-APPLICATION-KEY"], "demo");
  assert.ok(!s.urls[0].includes("demo"), "keys stay out of the URL");

  assert.equal(metric(s, "alert").value, "1");
  assert.equal(metric(s, "alert").tone, "bad");
  assert.equal(metric(s, "alert").sub, "Checkout 5xx rate above 5%");
  assert.equal(metric(s, "warn").value, "1");
  assert.equal(metric(s, "warn").sub, "1 warn · 0 no data");
  assert.equal(metric(s, "ok").value, "10");
  assert.equal(metric(s, "ok").sub, "Of 12 monitors · 3 fired in 7 days");

  assert.deepEqual(
    s.items.map((i) => [i.title, i.tone, i.kind, i.signal]),
    [
      ["Alert: Checkout 5xx rate above 5%", "bad", "datadog.monitor-alert", "datadog:monitor:81524017"],
      ["Warn: Postgres connections above 80%", "warn", "datadog.monitor-warn", "datadog:monitor:81524033"],
    ],
  );
  const alert = s.items[0];
  assert.equal(alert.at, Math.floor((NOW - 110 * MINUTE) / 1000) * 1000);
  assert.equal(alert.href, "https://app.datadoghq.com/monitors/81524017");
  assert.match(alert.detail!, /service:acme-web · env:production · triggered 1h ago/);
  assert.deepEqual(alert.impact, { score: 400, reason: "Production" });
  assert.equal(s.href, "https://app.datadoghq.com/monitors/manage");

  assert.deepEqual(reading(s, "datadog:monitor:81524017"), { type: "issue", lastSeen: alert.at });
  const recovered = reading(s, "datadog:monitor:81523990");
  assert.equal(recovered?.type, "issue");
  assert.equal(recovered?.type === "issue" && recovered.resolved, true, "OK again after firing 3 days ago");
  assert.equal(reading(s, "datadog:monitor:81523871"), undefined, "last fired 19 days ago");
  assert.equal(reading(s, "datadog:monitor:81523874"), undefined, "never fired");
});

test("Datadog: nothing triggered means no items and a calm board", async () => {
  const calm: Http = async (url) => {
    const r = datadog.demo!.http(url, NOW) as { monitors: { status: string }[]; counts: { status: { name: string; count: number }[] } };
    const monitors = r.monitors.map((m) => ({ ...m, status: "OK" }));
    return { ...r, monitors, counts: { ...r.counts, status: [{ name: "OK", count: monitors.length }] } };
  };
  const s = await run(datadog, calm);
  assert.equal(s.items.length, 0);
  assert.equal(metric(s, "alert").value, "0");
  assert.equal(metric(s, "alert").tone, "ok");
  assert.equal(metric(s, "alert").sub, "None");
  assert.equal(metric(s, "warn").tone, "ok");
  assert.equal(metric(s, "ok").value, "12");
  assert.equal(metric(s, "ok").tone, "ok");
  const r = reading(s, "datadog:monitor:81524017");
  assert.deepEqual(r, { type: "issue", lastSeen: Math.floor((NOW - 110 * MINUTE) / 1000) * 1000, resolved: true }, "a fix on the checkout alert can be confirmed");
});

test("Datadog: more monitors than one page also searches the triggered ones", async () => {
  const many: Http = async (url) => {
    const r = datadog.demo!.http(url, NOW) as { metadata: Record<string, number>; monitors: { status: string }[] };
    if (new URL(url).searchParams.get("query")) return r;
    // Page one of three holds only OK monitors.
    return { ...r, metadata: { ...r.metadata, page_count: 3, total_count: 250 }, monitors: r.monitors.filter((m) => m.status === "OK") };
  };
  const s = await run(datadog, many);
  assert.equal(s.urls.length, 2);
  assert.equal(new URL(s.urls[1]).searchParams.get("query"), 'status:(Alert OR Warn OR "No Data")');
  assert.deepEqual(s.items.map((i) => i.kind), ["datadog.monitor-alert", "datadog.monitor-warn"]);
  assert.match(metric(s, "ok").sub!, /Of 250 monitors/);
});

test("Datadog: other sites map to the right API and app hosts; anything else is refused", async () => {
  assert.equal(ddSite("https://app.datadoghq.eu/monitors/manage"), "datadoghq.eu");
  assert.equal(ddSite("us5.datadoghq.com"), "us5.datadoghq.com");
  assert.equal(ddSite(""), "datadoghq.com");
  assert.throws(() => ddSite("evil.example.com"), /isn't a Datadog site/);

  const seen: string[] = [];
  const s = await runConnector(datadog, { site: "us5.datadoghq.com", apiKey: "a", appKey: "b" }, async (url) => {
    seen.push(url);
    return datadog.demo!.http(url.replace("api.us5.datadoghq.com", "api.datadoghq.com"), NOW);
  }, NOW);
  assert.equal(s.ok, true, s.error);
  assert.ok(seen[0].startsWith("https://api.us5.datadoghq.com/api/v1/monitor/search?"));
  assert.equal(s.items[0].href, "https://us5.datadoghq.com/monitors/81524017");

  const bad = await runConnector(datadog, { site: "example.com", apiKey: "a", appKey: "b" }, async () => ({}), NOW);
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /isn't a Datadog site/);
});

// ---------------------------------------------------------------- Better Stack

test("Better Stack: the checkout check is down with one bad item, not a second one for its incident", async () => {
  const s = await run(betterstack);
  const paths = s.urls.map((u) => new URL(u).pathname);
  assert.deepEqual(paths, ["/api/v3/monitors", "/api/v6/incidents", "/api/v3/monitors/2154302/sla", "/api/v3/monitors/2154303/sla"]);
  assert.equal(new URL(s.urls[1]).searchParams.get("from"), "2026-11-01");
  assert.equal(s.headers[0].Authorization, "Bearer demo");

  assert.equal(metric(s, "monitors").value, "1 down");
  assert.equal(metric(s, "monitors").sub, "3 up · 1 paused");
  assert.equal(metric(s, "monitors").tone, "bad");
  assert.equal(metric(s, "incidents").value, "3");
  assert.equal(metric(s, "incidents").sub, "1 open");
  assert.deepEqual(metric(s, "incidents").series, [1, 0, 1, 0, 0, 0, 1]);
  assert.equal(metric(s, "availability").value, "99.61%");
  assert.equal(metric(s, "availability").sub, "Lowest: POST /api/checkout");
  assert.equal(metric(s, "availability").tone, "warn");

  assert.equal(s.items.length, 1);
  const down = s.items[0];
  assert.equal(down.title, "POST /api/checkout is down");
  assert.equal(down.tone, "bad");
  assert.equal(down.kind, "betterstack.monitor-down");
  assert.equal(down.signal, "betterstack:monitor:2154302");
  assert.equal(down.at, NOW - 105 * MINUTE);
  assert.equal(down.href, "https://uptime.betterstack.com/team/t48211/incidents/31877201");
  assert.deepEqual(down.impact, { score: 300, reason: "Down 1h 45m" });
  assert.match(down.detail!, /^Status 500 · https:\/\/acme\.app\/api\/checkout · since 1h ago$/);

  const r = reading(s, "betterstack:monitor:2154302");
  assert.ok(r?.type === "runs");
  assert.equal(r.label, "check of POST /api/checkout");
  assert.deepEqual(r.runs.map((x) => x.ok), [false, true, false, false], "4-day-old outage and recovery, today's outage, latest check");
  const health = reading(s, "betterstack:monitor:2154303");
  assert.ok(health?.type === "runs");
  assert.equal(health.runs[health.runs.length - 1].ok, true);
  assert.ok(reading(s, "betterstack:monitor:2154305")?.type === "runs", "paused monitors still have a reading");
  assert.deepEqual(reading(s, "betterstack:incident:31876944"), { type: "issue", lastSeen: NOW - 4 * DAY - 3 * 3_600_000, resolved: true });
  assert.equal(reading(s, "betterstack:incident:31870012"), undefined, "resolved 18 days ago");
});

test("Better Stack: after the fix the check passes and nothing is open", async () => {
  const fixedAt = NOW - 5 * MINUTE;
  const fixed: Http = async (url) => {
    const r = betterstack.demo!.http(url, NOW) as { data: { attributes: Record<string, unknown> } | { attributes: Record<string, unknown> }[] };
    if (!Array.isArray(r.data)) return r;
    const data = r.data.map((d) => {
      const a = d.attributes;
      if (a.status === "down") return { ...d, attributes: { ...a, status: "up" } };
      if (a.resolved_at === null) return { ...d, attributes: { ...a, status: "Resolved", resolved_at: new Date(fixedAt).toISOString() } };
      return d;
    });
    return { ...r, data };
  };
  const s = await run(betterstack, fixed);
  assert.equal(s.items.length, 0);
  assert.equal(metric(s, "monitors").value, "All up");
  assert.equal(metric(s, "monitors").tone, "ok");
  assert.equal(metric(s, "incidents").sub, "None open");
  const r = reading(s, "betterstack:monitor:2154302");
  assert.ok(r?.type === "runs");
  assert.deepEqual(r.runs.slice(-2), [{ ok: true, at: fixedAt }, { ok: true, at: NOW - 40_000 }]);
  assert.deepEqual(reading(s, "betterstack:incident:31877201"), { type: "issue", lastSeen: NOW - 105 * MINUTE, resolved: true });
});

test("Better Stack: an open incident without a monitor (a heartbeat) is its own item; no incidents means 100%", async () => {
  const heartbeat: Http = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/api/v6/incidents") {
      return {
        data: [
          {
            id: "40001",
            type: "incident",
            attributes: { name: "Nightly billing sync", cause: "Missed heartbeat", status: "Started", started_at: new Date(NOW - 30 * MINUTE).toISOString(), acknowledged_at: null, resolved_at: null, team_id: "t48211" },
            relationships: { heartbeat: { data: { id: "77", type: "heartbeat" } } },
          },
        ],
        pagination: { next: null },
      };
    }
    const r = betterstack.demo!.http(url, NOW) as { data: { attributes: Record<string, unknown> }[] };
    return { ...r, data: r.data.map((d) => ({ ...d, attributes: { ...d.attributes, status: d.attributes.status === "down" ? "up" : d.attributes.status } })) };
  };
  const s = await run(betterstack, heartbeat);
  assert.equal(s.urls.length, 2, "no SLA lookups without incidents on monitors");
  assert.equal(metric(s, "availability").value, "100%");
  assert.equal(metric(s, "availability").sub, "Every monitor");
  assert.deepEqual(
    s.items.map((i) => [i.title, i.tone, i.kind, i.signal]),
    [["Incident: Nightly billing sync", "bad", "betterstack.incident", "betterstack:incident:40001"]],
  );
  assert.equal(s.items[0].href, "https://uptime.betterstack.com/team/t48211/incidents/40001");
  assert.deepEqual(reading(s, "betterstack:incident:40001"), { type: "issue", lastSeen: NOW - 30 * MINUTE, resolved: false });
});

// ---------------------------------------------------------------- PagerDuty

test("PagerDuty: the triggered high-urgency checkout incident is a bad item, assigned to who's on call", async () => {
  const s = await run(pagerduty);
  assert.equal(s.urls.length, 3);
  const [open, resolved, oncalls] = s.urls.map((u) => new URL(u));
  assert.deepEqual(open.searchParams.getAll("statuses[]"), ["triggered", "acknowledged"]);
  assert.equal(open.searchParams.get("date_range"), "all");
  assert.deepEqual(resolved.searchParams.getAll("statuses[]"), ["resolved"]);
  assert.equal(resolved.searchParams.get("since"), new Date(NOW - 7 * DAY).toISOString());
  assert.equal(oncalls.pathname, "/oncalls");
  assert.equal(s.headers[0].Authorization, "Token token=demo");
  assert.equal(s.headers[0].Accept, "application/vnd.pagerduty+json;version=2");

  assert.equal(metric(s, "open").value, "1");
  assert.equal(metric(s, "open").sub, "1 triggered · 0 acknowledged");
  assert.equal(metric(s, "open").tone, "bad");
  assert.equal(metric(s, "oncall").value, "Priya Shah");
  assert.equal(metric(s, "oncall").sub, "acme-web on-call");
  assert.equal(metric(s, "week").value, "4");
  assert.equal(metric(s, "week").sub, "3 resolved");
  assert.deepEqual(metric(s, "week").series, [1, 0, 1, 1, 0, 0, 1]);

  assert.equal(s.items.length, 1);
  const i = s.items[0];
  assert.equal(i.title, "[Datadog] Checkout 5xx rate above 5% on acme-web");
  assert.equal(i.tone, "bad");
  assert.equal(i.kind, "pagerduty.incident");
  assert.equal(i.signal, "pagerduty:incident:Q2X8K4M1ZP7R3A");
  assert.equal(i.at, NOW - 108 * MINUTE);
  assert.equal(i.href, "https://acme.pagerduty.com/incidents/Q2X8K4M1ZP7R3A");
  assert.equal(i.detail, "#1471 · Triggered 1h ago · acme-web · assigned to Priya Shah");
  assert.deepEqual(i.impact, { score: 400, reason: "High urgency" });
  assert.equal(s.href, "https://acme.pagerduty.com/incidents");

  assert.deepEqual(reading(s, "pagerduty:incident:Q2X8K4M1ZP7R3A"), { type: "issue", lastSeen: NOW - 108 * MINUTE });
  assert.deepEqual(reading(s, "pagerduty:incident:Q3B6YF1LQ8EV5N"), { type: "issue", lastSeen: NOW - 6 * DAY - 9 * 3_600_000, resolved: true });
});

test("PagerDuty: once resolved there are no items, and the incident stays in readings as resolved", async () => {
  const resolvedAt = new Date(NOW - 10 * MINUTE).toISOString();
  const quiet: Http = async (url) => {
    const u = new URL(url);
    const r = pagerduty.demo!.http(url, NOW) as { incidents?: Record<string, unknown>[] };
    if (u.pathname !== "/incidents") return r;
    if (u.searchParams.getAll("statuses[]").includes("triggered")) return { ...r, incidents: [] };
    const fixed = (pagerduty.demo!.http(url.replace("statuses%5B%5D=resolved", "statuses%5B%5D=triggered"), NOW) as { incidents: Record<string, unknown>[] }).incidents.map(
      (i) => ({ ...i, status: "resolved", resolved_at: resolvedAt, last_status_change_at: resolvedAt, assignments: [] }),
    );
    return { ...r, incidents: [...fixed, ...r.incidents!] };
  };
  const s = await run(pagerduty, quiet);
  assert.equal(s.items.length, 0);
  assert.equal(metric(s, "open").value, "0");
  assert.equal(metric(s, "open").sub, "None");
  assert.equal(metric(s, "open").tone, "ok");
  assert.equal(metric(s, "week").sub, "4 resolved");
  assert.deepEqual(reading(s, "pagerduty:incident:Q2X8K4M1ZP7R3A"), { type: "issue", lastSeen: NOW - 108 * MINUTE, resolved: true });
});

test("PagerDuty: low urgency is a warning, service IDs filter the incident queries, nobody on call is flagged", async () => {
  const urls: string[] = [];
  const http: Http = async (url) => {
    urls.push(url);
    const u = new URL(url);
    if (u.pathname === "/oncalls") return { oncalls: [], limit: 100, offset: 0, more: false, total: null };
    const r = pagerduty.demo!.http(url, NOW) as { incidents: Record<string, unknown>[] };
    return { ...r, incidents: r.incidents.map((i) => ({ ...i, urgency: "low" })) };
  };
  const s = await runConnector(pagerduty, { token: "t", services: "PWEB7X2, PAPI3M9" }, http, NOW);
  assert.equal(s.ok, true, s.error);
  assert.deepEqual(new URL(urls[0]).searchParams.getAll("service_ids[]"), ["PWEB7X2", "PAPI3M9"]);
  assert.equal(new URL(urls[2]).searchParams.getAll("service_ids[]").length, 0, "on-call isn't filtered by service");
  assert.equal(s.items[0].tone, "warn");
  assert.deepEqual(s.items[0].impact, { score: 40, reason: "Low urgency" });
  assert.equal(s.metrics.find((m) => m.id === "open")!.tone, "warn");
  assert.equal(s.metrics.find((m) => m.id === "oncall")!.value, "Nobody");
});

test("Monitoring demos: same output for the same moment, and unknown URLs throw", async () => {
  for (const c of [datadog, betterstack, pagerduty]) {
    const a = await run(c);
    const b = await run(c);
    assert.deepEqual(a.metrics, b.metrics);
    assert.deepEqual(a.items, b.items);
    assert.throws(() => c.demo!.http("https://example.com/nope", NOW));
  }
});

test("Fix verification reads these signals: a resolved incident is fixed, an open one is still watched", async () => {
  const { judge } = await import("../triage/verify");
  const s = await run(pagerduty);
  const ok = new Set([s.service]);
  const since = NOW - 30 * MINUTE;
  const open = judge({ source: { signal: "pagerduty:incident:Q2X8K4M1ZP7R3A" } as never, since, readings: s.readings!, ok, now: NOW });
  assert.equal(open?.state, "watching");
  const done = judge({ source: { signal: "pagerduty:incident:Q3B6YF1LQ8EV5N" } as never, since, readings: s.readings!, ok, now: NOW });
  assert.equal(done?.state, "fixed");

  const b = await run(betterstack);
  const check = judge({ source: { signal: "betterstack:monitor:2154302" } as never, since, readings: b.readings!, ok: new Set([b.service]), now: NOW });
  assert.deepEqual(check, { state: "still", reason: "The latest check of POST /api/checkout failed again." });
});
