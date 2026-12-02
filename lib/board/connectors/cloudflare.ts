/* eslint-disable @typescript-eslint/no-explicit-any */
import { deployImpact } from "../impact";
import type { Connector, DeployRecord, FetchResult, Reading, Tone } from "../types";
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt, seg } from "../util";

const API = "https://api.cloudflare.com/client/v4";
/** The deployments list rejects per_page above 25. */
const PER_PAGE = 25;

const at = (d: any) => Date.parse(d.created_on);
const meta = (d: any) => d.deployment_trigger?.metadata ?? {};
const branch = (d: any): string => meta(d).branch || "unknown branch";
const message = (d: any): string => (meta(d).commit_message ?? "").split("\n")[0];
const production = (d: any) => d.environment === "production";
/** Success means the last stage, deploy, finished. A failure at any stage ends the deployment there. */
const succeeded = (d: any) => d.latest_stage?.name === "deploy" && d.latest_stage?.status === "success";
const failed = (d: any) => d.latest_stage?.status === "failure";

function stateOf(d: any): { label: string; tone: Tone } {
  if (succeeded(d)) return { label: "Ready", tone: "ok" };
  if (failed(d)) return { label: "Failed", tone: "bad" };
  if (d.latest_stage?.status === "canceled") return { label: "Canceled", tone: "neutral" };
  return { label: d.latest_stage?.name === "queued" ? "Queued" : "Building", tone: "info" };
}

/** Production is one signal whatever the branch; previews are per branch. */
export const deploySignal = (prod: boolean, b: string) => (prod ? "cloudflare:production" : `cloudflare:branch:${b}`);

export const cloudflare: Connector = {
  id: "cloudflare",
  label: "Cloudflare Pages",
  setup:
    "Create an API token under My Profile → API Tokens with one permission, Account → Cloudflare Pages → Read, limited to the account that owns the project.",
  docsUrl: "https://dash.cloudflare.com/profile/api-tokens",
  fields: [
    { key: "account", label: "Account ID", placeholder: "32 hex characters", help: "Shown on the account's overview page in the Cloudflare dashboard." },
    { key: "project", label: "Pages project name", placeholder: "my-site" },
    { key: "token", label: "API token", secret: true },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const account = (cfg.account ?? "").trim();
    const project = (cfg.project ?? "").trim();
    if (!account || !project) throw new Error("Account ID and project name are both required.");
    const base = `${API}/accounts/${seg(account)}/pages/projects/${seg(project)}/deployments`;
    const headers = { Authorization: `Bearer ${cfg.token}` };
    // Split by environment so a run of previews can't push the latest production deploy off the page.
    const [prodRes, previewRes] = await Promise.all([
      http(`${base}?env=production&per_page=${PER_PAGE}`, { headers }),
      http(`${base}?env=preview&per_page=${PER_PAGE}`, { headers }),
    ]);
    const dash = `https://dash.cloudflare.com/${seg(account)}/pages/view/${seg(project)}`;

    // A full page that's still inside the week means there were more deploys than we can see.
    let truncated = false;
    const recent = (res: any): any[] => {
      const list: any[] = (res.result ?? []).filter((d: any) => !d.is_skipped).sort((a: any, b: any) => at(b) - at(a));
      const inWeek = list.filter((d) => now - at(d) < 7 * DAY);
      if ((res.result?.length ?? 0) >= PER_PAGE && inWeek.length === list.length) truncated = true;
      return inWeek;
    };
    const deps = [...recent(prodRes), ...recent(previewRes)].sort((a, b) => at(b) - at(a));
    const finished = deps.filter((d) => succeeded(d) || failed(d));
    const prod = deps.find((d) => production(d) && d.latest_stage?.status !== "canceled");
    const failedDeps = deps.filter(failed);

    // Production, or one preview branch, is broken when its most recent finished deployment failed.
    const latest = new Map<string, any>();
    for (const d of finished) {
      const key = deploySignal(production(d), branch(d));
      if (!latest.has(key)) latest.set(key, d);
    }
    const broken = [...latest.values()].filter((d) => failed(d) && now - at(d) < 3 * DAY).slice(0, 6);

    // Finished deployments per production / branch, oldest first, so a fix can be confirmed by the next good one.
    const readings: Record<string, Reading> = {};
    for (const d of [...finished].reverse()) {
      const key = deploySignal(production(d), branch(d));
      const label = production(d) ? "production deploy" : `preview build on ${branch(d)}`;
      const reading = (readings[key] ??= { type: "runs", runs: [], label }) as Extract<Reading, { type: "runs" }>;
      reading.runs.push({ ok: succeeded(d), at: at(d) });
    }

    const items: FetchResult["items"] = broken.map((d) => {
      const prodDeploy = production(d);
      const stage = d.latest_stage?.name;
      return {
        id: `cf-${d.id}`,
        tone: prodDeploy ? "bad" : "warn",
        title: `${prodDeploy ? "Production deploy" : "Preview build"} failed on ${branch(d)}`,
        detail: [stage && stage !== "deploy" ? `Failed at ${stage.replace("_", " ")}` : "", message(d)].filter(Boolean).join(" · ") || d.url,
        at: at(d),
        href: `${dash}/${seg(d.id)}`,
        refs: { sha: meta(d).commit_hash || undefined, branch: branch(d) },
        kind: prodDeploy ? "cloudflare.prod-failed" : "cloudflare.preview-failed",
        signal: deploySignal(prodDeploy, branch(d)),
        impact: deployImpact(prodDeploy),
      };
    });

    const prodState = prod ? stateOf(prod) : null;
    // Production deployments for incident timelines and rollback suggestions.
    const deploys: DeployRecord[] = finished.filter(production).map((d) => ({
      id: d.id,
      at: at(d),
      ok: succeeded(d),
      sha: meta(d).commit_hash || undefined,
      message: message(d) || undefined,
      url: d.url ?? undefined,
      href: `${dash}/${seg(d.id)}`,
      project: { id: project, name: project, href: dash, account },
    }));
    return {
      readings,
      deploys,
      href: dash,
      metrics: [
        {
          id: "prod",
          label: "Production",
          value: prodState?.label ?? "No deploys",
          sub: prod ? `${ago(at(prod), now)} · ${message(prod) || branch(prod)}` : "None in the last 7 days",
          tone: prodState?.tone ?? "neutral",
          href: prod ? prod.aliases?.[0] ?? prod.url : undefined,
        },
        {
          id: "deploys",
          label: "Deploys, 7 days",
          value: `${fmtInt(deps.length)}${truncated ? "+" : ""}`,
          sub: `${deps.filter(production).length} to production`,
          // A partial page would draw a false trend, so only chart when we have every deployment.
          series: truncated ? undefined : dailyBuckets(deps.map(at), now, 7),
          href: dash,
        },
        {
          id: "failed",
          label: "Failed builds, 7 days",
          value: fmtInt(failedDeps.length),
          sub: broken.length ? `${broken.length} still broken` : "All recovered",
          tone: broken.some(production) ? "bad" : broken.length ? "warn" : failedDeps.length ? "neutral" : "ok",
        },
      ],
      items,
    };
  },

  demo: {
    config: { account: "8f3a2c1d9e7b4a6f5c0d1e2f3a4b5c6d", project: "acme-docs", token: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---- Demo data: the docs site, all healthy. ----

const ACCOUNT = "8f3a2c1d9e7b4a6f5c0d1e2f3a4b5c6d";
const iso = (t: number) => new Date(t).toISOString();
const hex = (n: number, len: number) => (n * 2654435761).toString(16).padStart(8, "0").repeat(6).slice(0, len);

function deployment(i: number, t: number, env: "production" | "preview", b: string, msg: string) {
  const id = `${hex(i + 7, 8)}-${hex(i + 8, 4)}-4${hex(i + 9, 3)}-a${hex(i + 10, 3)}-${hex(i + 11, 12)}`;
  const short = id.slice(0, 8);
  const stage = (name: string, start: number, end: number) => ({ name, status: "success", started_on: iso(t + start), ended_on: iso(t + end) });
  const stages = [stage("queued", 0, 2_000), stage("initialize", 2_000, 9_000), stage("clone_repo", 9_000, 14_000), stage("build", 14_000, 78_000), stage("deploy", 78_000, 91_000)];
  return {
    id,
    short_id: short,
    project_id: "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
    project_name: "acme-docs",
    environment: env,
    url: `https://${short}.acme-docs.pages.dev`,
    aliases: env === "production" ? ["https://docs.acme.com"] : [`https://${b.replace(/[^a-z0-9]+/g, "-")}.acme-docs.pages.dev`],
    is_skipped: false,
    created_on: iso(t),
    modified_on: iso(t + 91_000),
    latest_stage: stages[stages.length - 1],
    stages,
    deployment_trigger: { type: "github:push", metadata: { branch: b, commit_hash: hex(i + 300, 40), commit_message: msg, commit_dirty: false } },
    source: { type: "github", config: { owner: "acme", repo_name: "docs", production_branch: "main" } },
  };
}

function demoDeployments(now: number, env: string) {
  const prod = ["Document webhook retries", "Fix typo in auth guide", "Add Go SDK quickstart", "Update rate limit table", "Changelog: v2.14", "Clarify pagination params", "Add orders API reference", "Fix broken anchor links"];
  const preview: [string, string][] = [
    ["orders-pagination-docs", "Document cursor pagination"],
    ["go-sdk-quickstart", "Go SDK quickstart draft"],
    ["webhooks-retries", "Webhook retries page"],
    ["search-tuning", "Tune docs search ranking"],
    ["orders-pagination-docs", "Address review comments"],
    ["sdk-errors", "List SDK error codes"],
  ];
  const result =
    env === "production"
      ? prod.map((msg, i) => deployment(i, now - 4 * HOUR - i * 19 * HOUR - (i % 2) * 37 * MINUTE, "production", "main", msg))
      : preview.map(([b, msg], i) => deployment(50 + i, now - 90 * MINUTE - i * 23 * HOUR, "preview", b, msg));
  const total = result.length + (env === "production" ? 212 : 431);
  return {
    success: true,
    errors: [],
    messages: [],
    result,
    result_info: { page: 1, per_page: PER_PAGE, count: result.length, total_count: total, total_pages: Math.ceil(total / PER_PAGE) },
  };
}

function demoHttp(url: string, now: number): unknown {
  const u = new URL(url);
  const env = u.searchParams.get("env");
  if (
    u.origin === "https://api.cloudflare.com" &&
    u.pathname === `/client/v4/accounts/${ACCOUNT}/pages/projects/acme-docs/deployments` &&
    (env === "production" || env === "preview")
  ) {
    return demoDeployments(now, env);
  }
  throw new Error(`No Cloudflare fixture for ${url}`);
}
