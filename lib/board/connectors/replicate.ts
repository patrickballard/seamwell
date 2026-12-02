/* eslint-disable @typescript-eslint/no-explicit-any */
import { arr, expectShape, obj, opt } from "../shape";
import type { Connector, FetchResult, Impact, Reading, Tone } from "../types";
import { DAY, HOUR, MINUTE, dailyBuckets, dayIndex, fmtInt, plural, seg } from "../util";

const API = "https://api.replicate.com/v1";
const WEB = "https://replicate.com";
/** Predictions come 100 to a page, newest first. Past this many pages the oldest days are left out. */
const MAX_PAGES = 10;
/** How far back predictions are read: the last 24 hours, against the days before. */
const WINDOW = 7 * DAY;
/** Below this many earlier predictions, a model has no usable baseline failure rate. */
const MIN_BASELINE = 20;
/** Each failed prediction is roughly one user request that got an error. */
const PER_FAILURE = 2;

/** The fields of a prediction Seamwell reads. `deployment` is in the SDKs' types but not the HTTP reference. */
const PREDICTION = obj({
  id: "string",
  status: "string",
  created_at: "date",
  completed_at: opt("date"),
  model: opt("string"),
  version: opt("string"),
  deployment: opt("string"),
  error: opt("any"),
  metrics: opt(obj({ predict_time: opt("number") })),
  urls: opt(obj({ web: opt("string") })),
});
const PREDICTIONS = obj({ results: arr(PREDICTION), next: opt("string") });
const DEPLOYMENT = obj({
  owner: "string",
  name: "string",
  current_release: opt(
    obj({
      model: opt("string"),
      version: opt("string"),
      configuration: opt(obj({ hardware: opt("string"), min_instances: opt("number"), max_instances: opt("number") })),
    }),
  ),
});
const DEPLOYMENTS = obj({ results: arr(DEPLOYMENT), next: opt("string") });

/** The failure rate that counts as a spike, given the usual rate (null when there isn't enough history). */
export function spikeRate(usual: number | null): number {
  return usual === null ? 0.2 : Math.max(0.05, usual * 2, usual + 0.05);
}
/** At least three failures, at a rate well above the usual one. Shared with RunPod. */
export function isFailureSpike(failed: number, total: number, usual: number | null): boolean {
  return failed >= 3 && total > 0 && failed / total >= spikeRate(usual);
}
/** A quarter or more failing is an outage of that feature, not a blip. */
export const failureTone = (rate: number): Tone => (rate >= 0.25 ? "bad" : "warn");
export const failureImpact = (failed: number, what: string): Impact => ({
  score: Math.min(failed, 200) * PER_FAILURE,
  reason: plural(failed, what),
});

/** "4.2%", "0%", "12%". */
export const pct = (r: number) => `${r === 0 ? 0 : r < 0.1 ? (r * 100).toFixed(1).replace(/\.0$/, "") : Math.round(r * 100)}%`;
/** "0.8s", "12s", "2m 5s". */
export function secs(s: number) {
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return r ? `${m}m ${r}s` : `${m}m`;
}
/** Nearest-rank percentile of an unsorted list. */
export function percentile(xs: number[], p: number): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}

/** The first line of an error, with numbers blanked so "9214 tokens" and "9876 tokens" count as one error. */
function errorText(e: unknown): string | undefined {
  if (e === null || e === undefined || e === "") return undefined;
  const s = typeof e === "string" ? e : JSON.stringify(e);
  return s.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 140);
}
const errorKey = (s: string) => s.replace(/\d+(\.\d+)?/g, "N");

/** "acme/invoice-summariser" from "acme/invoice-summariser" or "invoice-summariser" plus the owner. */
const fullName = (d: string, owner?: string) => (d.includes("/") || !owner ? d : `${owner}/${d}`);

const time = (s: unknown): number | undefined => (typeof s === "string" && s ? Date.parse(s) : undefined);

export const replicate: Connector = {
  id: "replicate",
  label: "Replicate",
  setup:
    "Create an API token under Account → API tokens. Replicate tokens can't be limited to read-only: a token can also run models and spend credit, so give Seamwell its own and revoke it when you stop using it. Seamwell only sends GET requests.",
  docsUrl: "https://replicate.com/docs/reference/http",
  fields: [
    { key: "token", label: "API token", secret: true, placeholder: "r8_…" },
    {
      key: "deployments",
      label: "Deployments",
      optional: true,
      placeholder: "acme/invoice-summariser",
      help: "Only watch these deployments, as owner/name, comma-separated. Leave empty for every prediction on the account.",
    },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.token}` };
    const only = (cfg.deployments ?? "")
      .split(",")
      .map((s) => s.trim().replace(/^https?:\/\/replicate\.com\/deployments\//, ""))
      .filter(Boolean);

    // Deployments: the ones named, or the first page of the account's.
    const deploymentsP: Promise<any[]> = only.length
      ? Promise.all(
          only.map(async (d) => {
            const [owner, name] = d.split("/");
            if (!owner || !name) throw new Error(`"${d}" isn't a deployment. Use owner/name, e.g. acme/invoice-summariser.`);
            return expectShape("Replicate", "deployment", await http(`${API}/deployments/${seg(owner)}/${seg(name)}`, { headers }), DEPLOYMENT);
          }),
        )
      : http(`${API}/deployments`, { headers }).then((r: unknown) => expectShape<any>("Replicate", "deployments list", r, DEPLOYMENTS).results);
    // Awaited after the predictions; until then a failure mustn't count as unhandled.
    deploymentsP.catch(() => {});

    // Predictions from the last week, newest first, following the cursor.
    const since = now - WINDOW;
    const predictions: any[] = [];
    let url: string | undefined = `${API}/predictions?${new URLSearchParams({ created_after: new Date(since).toISOString() })}`;
    let truncated = false;
    for (let page = 0; url; page++) {
      if (page === MAX_PAGES) {
        truncated = true;
        break;
      }
      const res: any = expectShape("Replicate", "predictions list", await http(url, { headers }), PREDICTIONS);
      predictions.push(...res.results);
      const oldest = time(res.results[res.results.length - 1]?.created_at);
      if (!res.results.length || (oldest !== undefined && oldest < since)) break;
      url = nextPage(res.next);
    }
    const deployments = await deploymentsP;

    // When pages ran out, only the span we actually saw counts, so the baseline isn't diluted.
    const all = predictions.filter((p) => Date.parse(p.created_at) >= since);
    const seenFrom = truncated && all.length ? Date.parse(all[all.length - 1].created_at) : since;

    // Which predictions to look at, and what to group them by: the deployment when there is one, else the model.
    const wanted = new Set(only);
    const modelOf = new Map<string, string>();
    for (const d of deployments) if (d.current_release?.model) modelOf.set(d.current_release.model, `${d.owner}/${d.name}`);
    const groupOf = (p: any): { key: string; deployment?: string } | undefined => {
      if (p.deployment) {
        const d = fullName(p.deployment, deployments[0]?.owner);
        if (only.length && !wanted.has(d) && !only.some((w) => w.endsWith(`/${p.deployment}`))) return undefined;
        return { key: `deployment:${d}`, deployment: d };
      }
      // Without a deployment field, a filtered deployment is matched by the model it serves.
      if (only.length) {
        const d = p.model ? modelOf.get(p.model) : undefined;
        return d && wanted.has(d) ? { key: `deployment:${d}`, deployment: d } : undefined;
      }
      return { key: `model:${p.model ?? p.version?.slice(0, 12) ?? "unknown"}` };
    };

    type Group = { key: string; name: string; deployment?: string; preds: any[] };
    const groups = new Map<string, Group>();
    const mine: any[] = [];
    for (const p of all) {
      const g = groupOf(p);
      if (!g) continue;
      mine.push(p);
      const name = g.key.slice(g.key.indexOf(":") + 1);
      if (!groups.has(g.key)) groups.set(g.key, { key: g.key, name, deployment: g.deployment, preds: [] });
      groups.get(g.key)!.preds.push(p);
    }

    const at = (p: any) => time(p.completed_at) ?? Date.parse(p.created_at);
    // "aborted": stopped before it ran (a deadline passed, say). It produced nothing, so it counts as failed.
    const terminal = (p: any) => p.status === "succeeded" || p.status === "failed" || p.status === "aborted";
    const failed = (p: any) => p.status === "failed" || p.status === "aborted";
    const recent = (p: any) => now - Date.parse(p.created_at) < DAY;
    /** Failed and finished counts, last 24 hours and before. Canceled predictions count as neither. */
    function rates(preds: any[]) {
      const done = preds.filter(terminal);
      const cur = done.filter(recent);
      const prev = done.filter((p) => !recent(p));
      const curFailed = cur.filter(failed).length;
      const prevFailed = prev.filter(failed).length;
      return {
        cur: cur.length,
        curFailed,
        rate: cur.length ? curFailed / cur.length : 0,
        usual: prev.length >= MIN_BASELINE ? prevFailed / prev.length : null,
      };
    }

    // Items: one per deployment or model whose failure rate spiked.
    const items: FetchResult["items"] = [];
    const readings: Record<string, Reading> = {};
    for (const g of groups.values()) {
      const r = rates(g.preds);
      const signal = `replicate:${g.key}`;
      readings[signal] = { type: "runs", runs: hourlyRuns(g.preds, now, r.usual), label: `${RUN_SIZE} predictions on ${g.name}` };
      if (!isFailureSpike(r.curFailed, r.cur, r.usual)) continue;

      const fails = g.preds.filter((p) => failed(p) && recent(p));
      const byError = new Map<string, { n: number; text: string }>();
      for (const p of fails) {
        const text = errorText(p.error);
        if (!text) continue;
        const k = errorKey(text);
        const e = byError.get(k);
        // Newest first, so the first one seen is the latest example.
        if (e) e.n++;
        else byError.set(k, { n: 1, text });
      }
      const top = [...byError.values()].sort((a, b) => b.n - a.n)[0];
      const latest = fails[0];
      items.push({
        id: `rep-${g.key}`,
        tone: failureTone(r.rate),
        title: `${g.name}: ${pct(r.rate)} of predictions failing`,
        detail: [
          `${fmtInt(r.curFailed)} of ${fmtInt(r.cur)} failed in 24h`,
          r.usual === null ? "no earlier baseline" : `usually ${pct(r.usual)}`,
          top && `most common: ${top.text}${top.n > 1 && byError.size > 1 ? ` (${top.n}×)` : ""}`,
        ]
          .filter(Boolean)
          .join(" · "),
        at: at(latest),
        href: g.deployment ? `${WEB}/deployments/${g.deployment.split("/").map(seg).join("/")}` : latest.urls?.web ?? `${WEB}/${g.name.split("/").map(seg).join("/")}`,
        kind: "replicate.failures",
        signal,
        impact: failureImpact(r.curFailed, "failed prediction"),
      });
    }
    items.sort((a, b) => (b.impact?.score ?? 0) - (a.impact?.score ?? 0));

    // Metrics.
    const day = mine.filter(recent);
    const hourly = new Array(24).fill(0);
    for (const p of day) {
      const i = 23 - Math.floor((now - Date.parse(p.created_at)) / HOUR);
      if (i >= 0 && i < 24) hourly[i]++;
    }
    const total = rates(mine);
    const inFlight = mine.filter((p) => p.status === "starting" || p.status === "processing").length;
    const times = day.filter((p) => p.status === "succeeded" && typeof p.metrics?.predict_time === "number").map((p) => p.metrics.predict_time as number);
    const p50 = percentile(times, 0.5);
    const p95 = percentile(times, 0.95);
    // Daily failure rate for the days we saw in full, as a percentage.
    const days = 7;
    const doneAt = mine.filter(terminal).map((p) => Date.parse(p.created_at));
    const failedAt = mine.filter(failed).map((p) => Date.parse(p.created_at));
    const perDay = dailyBuckets(doneAt, now, days);
    const failedPerDay = dailyBuckets(failedAt, now, days);
    const firstDay = Math.max(0, dayIndex(seenFrom, now, days) + (truncated ? 1 : 0));
    const rateSeries = perDay.map((n, i) => (n ? Math.round((1000 * failedPerDay[i]) / n) / 10 : 0)).slice(firstDay);

    const worst: Tone = items.some((i) => i.tone === "bad") ? "bad" : items.length ? "warn" : "ok";
    const minSum = deployments.reduce((a, d) => a + (d.current_release?.configuration?.min_instances ?? 0), 0);
    const maxSum = deployments.reduce((a, d) => a + (d.current_release?.configuration?.max_instances ?? 0), 0);
    const covered = truncated && now - seenFrom < DAY;

    return {
      readings,
      href: deployments.length ? `${WEB}/deployments` : `${WEB}/predictions`,
      metrics: [
        {
          id: "predictions",
          label: "Predictions, 24 hours",
          value: `${fmtInt(day.length)}${covered ? "+" : ""}`,
          sub: `${plural(groups.size, only.length ? "deployment" : "model")}${inFlight ? ` · ${fmtInt(inFlight)} running now` : ""}`,
          series: hourly,
          tone: mine.length ? "ok" : "neutral",
        },
        {
          id: "failure-rate",
          label: "Failure rate, 24 hours",
          value: total.cur ? pct(total.rate) : "—",
          sub: total.cur ? (total.usual === null ? `${fmtInt(total.curFailed)} failed · no earlier data` : `${fmtInt(total.curFailed)} failed · usually ${pct(total.usual)}`) : "No finished predictions",
          tone: total.cur ? worst : "neutral",
          series: rateSeries.length > 1 ? rateSeries : undefined,
        },
        {
          id: "predict-time",
          label: "Predict time, 24 hours",
          value: p50 === undefined ? "—" : `${secs(p50)} p50`,
          sub: p95 === undefined ? "No successful predictions" : `${secs(p95)} p95 · ${plural(times.length, "prediction")}`,
          tone: "neutral",
        },
        {
          id: "deployments",
          label: "Deployments",
          value: deployments.length ? fmtInt(deployments.length) : "None",
          sub: deployments.length ? `${fmtInt(minSum)} min · ${fmtInt(maxSum)} max instances` : "Predictions run on shared models",
          tone: "neutral",
        },
      ],
      items: items.slice(0, 10),
    };
  },

  demo: {
    config: { token: "demo" },
    http(url, now) {
      const u = new URL(url);
      if (u.host !== "api.replicate.com") throw new Error(`No Replicate demo data for ${u.host}`);
      const iso = (t: number) => new Date(t).toISOString();
      const release = (number: number, model: string, version: string, hardware: string, min: number, max: number, created: number) => ({
        number,
        model,
        version,
        created_at: iso(created),
        created_by: { type: "organization", username: "acme", name: "Acme", avatar_url: null, github_url: "https://github.com/acme" },
        configuration: { hardware, min_instances: min, max_instances: max },
      });
      const SUMMARISER_V = "7f3e5b2c91d84a06b5e1c0d9a8f7e6d5c4b3a2918f7e6d5c4b3a291807f6e5d4";
      const deployments = [
        {
          owner: "acme",
          name: "invoice-summariser",
          current_release: release(14, "acme/invoice-summariser-llm", SUMMARISER_V, "gpu-l40s", 1, 4, now - 2 * DAY - 5 * HOUR),
        },
      ];

      if (u.pathname === "/v1/deployments") return { next: null, previous: null, results: deployments };
      const one = u.pathname.match(/^\/v1\/deployments\/([^/]+)\/([^/]+)$/);
      if (one) {
        const d = deployments.find((x) => x.owner === one[1] && x.name === one[2]);
        if (!d) throw new Error(`No Replicate demo deployment ${one[1]}/${one[2]}`);
        return d;
      }
      if (u.pathname !== "/v1/predictions") throw new Error(`No Replicate demo data for ${u.pathname}`);

      // A steady week of traffic. The summariser deployment started failing more in the last day: longer invoices
      // now overflow the model's context window.
      const all = demoPredictions(now, SUMMARISER_V);
      const after = Date.parse(u.searchParams.get("created_after") ?? "1970-01-01");
      const list = all.filter((p) => Date.parse(p.created_at) >= after);
      const start = Number(u.searchParams.get("cursor") ?? 0);
      const page = list.slice(start, start + 100);
      const next = start + 100 < list.length ? `${API}/predictions?${new URLSearchParams({ created_after: iso(after), cursor: String(start + 100) })}` : null;
      return { next, previous: start ? `${API}/predictions?cursor=${Math.max(0, start - 100)}` : null, results: page };
    },
  },
};

/** Only follows a next-page link on Replicate's own API, over https, so the token can't go anywhere else. */
function nextPage(next: string | null | undefined): string | undefined {
  if (!next) return undefined;
  const u = new URL(next, API);
  if (u.host !== "api.replicate.com") return undefined;
  u.protocol = "https:";
  return u.toString();
}

/** Finished predictions or jobs a verification run needs, so one unlucky request can't decide a fix. */
export const RUN_SIZE = 30;

/**
 * Fix verification runs from complete hours, oldest first: consecutive hours are joined until they
 * hold RUN_SIZE finished requests, and each such window is one run, failing when it's a spike (see
 * isFailureSpike). Per-request runs would flip on every unlucky request, and a single hour of a quiet
 * model is too few to tell a spike from bad luck. A busy endpoint still gets a run every hour.
 */
export function windowRuns(hours: { end: number; n: number; failed: number }[], usual: number | null) {
  const runs: { ok: boolean; at: number }[] = [];
  let n = 0;
  let failed = 0;
  for (const h of [...hours].sort((a, b) => a.end - b.end)) {
    n += h.n;
    failed += h.failed;
    if (n < RUN_SIZE) continue;
    runs.push({ ok: !isFailureSpike(failed, n, usual), at: h.end });
    n = 0;
    failed = 0;
  }
  return runs;
}

/** Complete hours of the last two days with finished predictions, as windowRuns wants them. */
function hourlyRuns(preds: any[], now: number, usual: number | null) {
  const end = Math.floor(now / HOUR) * HOUR;
  const buckets = new Map<number, { n: number; failed: number }>();
  for (const p of preds) {
    if (p.status !== "succeeded" && p.status !== "failed" && p.status !== "aborted") continue;
    const t = time(p.completed_at) ?? Date.parse(p.created_at);
    if (t >= end || end - t > 2 * DAY) continue;
    const h = Math.floor(t / HOUR) * HOUR;
    const b = buckets.get(h) ?? { n: 0, failed: 0 };
    b.n++;
    if (p.status === "failed" || p.status === "aborted") b.failed++;
    buckets.set(h, b);
  }
  return windowRuns([...buckets].map(([h, b]) => ({ end: h + HOUR, ...b })), usual);
}

/** Deterministic sample predictions, newest first, shaped like GET /v1/predictions results. */
function demoPredictions(now: number, summariserVersion: string) {
  const iso = (t: number) => new Date(t).toISOString();
  const ALPHA = "abcdefghijklmnopqrstuvwxyz234567";
  const id = (seed: number) => {
    let x = (seed * 2654435761) >>> 0;
    let s = "";
    for (let i = 0; i < 26; i++) {
      x = (x * 1103515245 + 12345) >>> 0;
      s += ALPHA[(x >>> 16) % 32];
    }
    return s;
  };
  /** A repeatable value in [0, 1) for the nth prediction of a stream. */
  const rand = (n: number, salt: number) => (((n + 1) * 9301 + salt * 49297) % 233280) / 233280;

  const out: any[] = [];
  const streams = [
    {
      salt: 1,
      every: 22 * MINUTE,
      model: "acme/invoice-summariser-llm",
      version: summariserVersion,
      deployment: "acme/invoice-summariser",
      time: [2.2, 6.5],
      // About 1 in 70 failed before; about 1 in 11 has failed today.
      failsAt: (n: number, recent: boolean) => (recent ? n % 11 === 3 : n % 70 === 9),
      error: (n: number) =>
        n % 4 === 0
          ? "CUDA out of memory. Tried to allocate 1.95 GiB (GPU 0; 44.39 GiB total capacity)"
          : `ValueError: Input too long: ${9000 + ((n * 37) % 900)} tokens exceeds the model's context window of 8192 tokens`,
    },
    {
      salt: 2,
      every: 47 * MINUTE,
      model: "acme/receipt-ocr",
      version: "b1a2c3d4e5f60718293a4b5c6d7e8f9001122334455667788990aabbccddeeff",
      time: [1.6, 3.8],
      failsAt: (n: number) => n % 90 === 17,
      error: () => "PIL.UnidentifiedImageError: cannot identify image file '/tmp/input.png'",
    },
    {
      salt: 3,
      every: 118 * MINUTE,
      model: "meta/meta-llama-3-8b-instruct",
      version: "5a6809ca6288247d06daf6365557e5e429063f32a21146b2a807c682652136b8",
      time: [0.4, 1.3],
      failsAt: () => false,
      error: () => "",
    },
  ];
  for (const s of streams) {
    for (let n = 0, t = now - 40_000 - s.salt * 4 * MINUTE; now - t < WINDOW; n++, t -= s.every) {
      const recent = now - t < DAY;
      const fails = s.failsAt(n, recent);
      const running = n === 0 && s.salt === 1;
      const canceled = !fails && n % 173 === 41;
      const predict = s.time[0] + rand(n, s.salt) * (s.time[1] - s.time[0]);
      const started = t + 400 + rand(n, s.salt + 7) * 1500;
      const pid = id(s.salt * 100_000 + n);
      out.push({
        id: pid,
        model: s.model,
        version: s.version,
        ...("deployment" in s ? { deployment: s.deployment } : {}),
        source: "api",
        status: running ? "processing" : fails ? "failed" : canceled ? "canceled" : "succeeded",
        error: fails ? s.error(n) : null,
        input: {},
        output: null,
        data_removed: now - t > HOUR,
        created_at: iso(t),
        started_at: iso(started),
        completed_at: running ? null : iso(started + predict * 1000),
        metrics: running ? {} : { predict_time: Number(predict.toFixed(3)), total_time: Number(((started - t) / 1000 + predict).toFixed(3)) },
        urls: {
          web: `${WEB}/p/${pid}`,
          get: `${API}/predictions/${pid}`,
          cancel: `${API}/predictions/${pid}/cancel`,
        },
      });
    }
  }
  return out.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
