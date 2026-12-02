/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT, deployImpact } from "../impact";
import type { Connector, DeployRecord, FetchResult, Reading, Tone } from "../types";
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt, plural, seg } from "../util";

const API = "https://api.render.com/v1";
/** Deploys are one request per service, so only the most recently updated ones are read. */
const MAX_SERVICES = 10;
const DEPLOYS_PER_SERVICE = 20;

const TYPE: Record<string, string> = {
  web_service: "web service",
  private_service: "private service",
  background_worker: "background worker",
  cron_job: "cron job",
  static_site: "static site",
};

const STATUS: Record<string, { label: string; tone: Tone }> = {
  live: { label: "Live", tone: "ok" },
  deactivated: { label: "Replaced", tone: "ok" },
  build_failed: { label: "Build failed", tone: "bad" },
  update_failed: { label: "Update failed", tone: "bad" },
  pre_deploy_failed: { label: "Pre-deploy command failed", tone: "bad" },
  canceled: { label: "Canceled", tone: "neutral" },
  created: { label: "Queued", tone: "info" },
  queued: { label: "Queued", tone: "info" },
  build_in_progress: { label: "Building", tone: "info" },
  update_in_progress: { label: "Updating", tone: "info" },
  pre_deploy_in_progress: { label: "Running pre-deploy", tone: "info" },
};

const FAILED = new Set(["build_failed", "update_failed", "pre_deploy_failed"]);
/** A deploy that finished: it either went live (and may since have been replaced) or failed. */
const finished = (d: any) => d.status === "live" || d.status === "deactivated" || FAILED.has(d.status);
const created = (d: any) => Date.parse(d.createdAt);
const message = (d: any): string => (d.commit?.message ?? "").split("\n")[0];
const typeName = (s: any) => TYPE[s.type] ?? String(s.type).replace(/_/g, " ");
const suspended = (s: any) => s.suspended === "suspended";
/** Suspended by someone on the team is deliberate. Billing, Render admins or a crash loop are not. */
const suspendedByUs = (s: any) => (s.suspenders ?? []).every((x: string) => x === "user");

export const deploySignal = (serviceId: string) => `render:deploy:${serviceId}`;
export const suspendedSignal = (serviceId: string) => `render:suspended:${serviceId}`;

const SUSPENDER: Record<string, string> = {
  billing: "a billing problem",
  admin: "Render",
  stuck_crashlooping: "a crash loop",
  parent_service: "its parent service",
  hipaa_enablement: "HIPAA enablement",
};

export const render: Connector = {
  id: "render",
  label: "Render",
  setup:
    "Create an API key under Account Settings → API Keys, pick the workspace that owns your services, and choose Read only.",
  docsUrl: "https://dashboard.render.com/u/settings#api-keys",
  fields: [{ key: "token", label: "API key", secret: true, placeholder: "rnd_…" }],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const headers = { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" };
    const q = new URLSearchParams({ limit: "50", includePreviews: "false" });
    const list: any[] = await http(`${API}/services?${q}`, { headers });
    const services = list
      .map((x) => x.service)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_SERVICES);

    // Newest first, as Render returns them.
    const deploysOf = await Promise.all(
      services.map(async (s) => {
        const res: any[] = await http(`${API}/services/${seg(s.id)}/deploys?limit=${DEPLOYS_PER_SERVICE}`, { headers });
        return res.map((x) => x.deploy).filter(Boolean).sort((a, b) => created(b) - created(a));
      }),
    );

    const readings: Record<string, Reading> = {};
    const items: FetchResult["items"] = [];
    const recent: { s: any; d: any }[] = [];
    const broken: string[] = [];
    let flaggedSuspended = 0;

    services.forEach((s, i) => {
      const deps = deploysOf[i];
      for (const d of deps) if (now - created(d) < 7 * DAY) recent.push({ s, d });

      // Finished deploys, oldest first, so a fix is confirmed by the next deploy that goes live.
      const done = deps.filter(finished);
      readings[deploySignal(s.id)] = {
        type: "runs",
        runs: [...done].reverse().map((d) => ({ ok: !FAILED.has(d.status), at: created(d) })),
        label: `deploy of ${s.name}`,
      };

      // A service is broken when its most recent finished deploy failed. Render keeps the previous
      // deploy running, so it's still serving, but nothing new ships until it's fixed.
      const last = done[0];
      if (last && FAILED.has(last.status) && now - created(last) < 7 * DAY) {
        broken.push(s.name);
        items.push({
          id: `rd-${last.id}`,
          tone: "bad",
          title: `${STATUS[last.status].label} on ${s.name}`,
          detail: [message(last), last.commit?.id ? last.commit.id.slice(0, 7) : "", "the previous deploy is still running"]
            .filter(Boolean)
            .join(" · "),
          at: created(last),
          href: `${s.dashboardUrl}/deploys/${last.id}`,
          refs: { sha: last.commit?.id, branch: s.branch },
          kind: "render.deploy-failed",
          signal: deploySignal(s.id),
          impact: deployImpact(true),
        });
      }

      const isSuspended = suspended(s);
      readings[suspendedSignal(s.id)] = {
        type: "issue",
        lastSeen: isSuspended ? Date.parse(s.updatedAt) : 0,
        resolved: !isSuspended,
      };
      if (isSuspended && !suspendedByUs(s)) {
        flaggedSuspended++;
        const why = (s.suspenders ?? []).filter((x: string) => x !== "user").map((x: string) => SUSPENDER[x] ?? x.replace(/_/g, " "));
        items.push({
          id: `rd-suspended-${s.id}`,
          tone: "bad",
          title: `${s.name} is suspended`,
          detail: `${typeName(s)}, suspended by ${why.join(" and ") || "Render"}. It isn't running.`,
          at: Date.parse(s.updatedAt),
          href: s.dashboardUrl,
          refs: { branch: s.branch },
          kind: "render.suspended",
          signal: suspendedSignal(s.id),
          impact: { score: WEIGHT.backendDown, reason: "Not running" },
        });
      }
    });

    const failed = recent.filter(({ d }) => FAILED.has(d.status));
    const newest = [...recent].sort((a, b) => created(b.d) - created(a.d))[0];
    // Counted per type, in a fixed order (web services first) so the line doesn't reshuffle on each deploy.
    const byType = new Map<string, number>();
    const order = Object.keys(TYPE);
    const rank = (s: any) => (order.includes(s.type) ? order.indexOf(s.type) : order.length);
    for (const s of [...services].sort((a, b) => rank(a) - rank(b))) byType.set(typeName(s), (byType.get(typeName(s)) ?? 0) + 1);
    const pausedByUs = services.filter((s) => suspended(s) && suspendedByUs(s)).length;

    // Finished deploys per service, newest first, for incident timelines and rollback suggestions.
    const deploys: DeployRecord[] = services
      .flatMap((s, i) =>
        deploysOf[i].filter(finished).map((d: any) => ({
          id: d.id,
          at: created(d),
          ok: !FAILED.has(d.status),
          sha: d.commit?.id ?? undefined,
          message: message(d) || undefined,
          href: s.dashboardUrl ? `${s.dashboardUrl}/deploys/${seg(d.id)}` : undefined,
          project: { id: s.id, name: s.name, href: s.dashboardUrl },
        })),
      )
      .sort((a, b) => b.at - a.at);

    return {
      readings,
      deploys,
      href: "https://dashboard.render.com",
      metrics: [
        {
          id: "services",
          label: "Services",
          value: broken.length
            ? `${fmtInt(broken.length)} failing`
            : flaggedSuspended
              ? `${fmtInt(flaggedSuspended)} suspended`
              : services.length
                ? "All live"
                : "None",
          sub: services.length
            ? [...byType].map(([t, n]) => plural(n, t)).join(" · ") + (pausedByUs ? ` · ${pausedByUs} paused by you` : "")
            : "No services in this workspace",
          tone: broken.length || flaggedSuspended ? "bad" : services.length ? "ok" : "neutral",
        },
        {
          id: "deploys",
          label: "Deploys, 7 days",
          value: fmtInt(recent.length),
          sub: newest ? `Latest ${ago(created(newest.d), now)} · ${newest.s.name}` : "None in the last 7 days",
          series: dailyBuckets(recent.map(({ d }) => created(d)), now, 7),
        },
        {
          id: "failed",
          label: "Failed deploys, 7 days",
          value: fmtInt(failed.length),
          sub: broken.length ? `${plural(broken.length, "service")} still failing` : failed.length ? "All services recovered" : "None failed",
          tone: broken.length ? "bad" : failed.length ? "neutral" : "ok",
        },
      ],
      items,
    };
  },

  demo: {
    config: { token: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---------------------------------------------------------------------------------------------
// Demo: the backend services behind the main app. Both are healthy: the worker had a failed build
// earlier in the week that the next deploy fixed, so there's nothing in the inbox.

const iso = (t: number) => new Date(t).toISOString();
const OWNER = "tea-cr8jq1qf0us73a1b0a0";
const REPO = "https://github.com/acme/backend";

const DEMO_SERVICES = [
  {
    id: "srv-cr8k2m4qf0us73a1b2c0",
    name: "acme-worker",
    type: "background_worker",
    slug: "acme-worker",
    dashboardUrl: "https://dashboard.render.com/worker/srv-cr8k2m4qf0us73a1b2c0",
    createdAgo: 210 * DAY,
    details: {
      env: "node",
      runtime: "node",
      plan: "starter",
      region: "virginia",
      numInstances: 1,
      buildPlan: "starter",
      pullRequestPreviewsEnabled: "no",
      envSpecificDetails: { buildCommand: "npm ci && npm run build", startCommand: "node dist/worker.js" },
    },
    deploys: [
      { id: "dep-ct1p8vqf0us73a1c9k0", ago: 27 * HOUR, status: "live", sha: "5e0b2d4a91c7f3e8b6a2d0f1c4e7a9b3d5f8e2c1", msg: "Retry webhook deliveries with backoff" },
      { id: "dep-csvq2kqf0us73a1c7m0", ago: 3 * DAY + 2 * HOUR, status: "deactivated", sha: "c71e9a0f3b5d2e8a4c6f1b9d7e0a2c4f6b8d1e3a", msg: "Check RESEND_API_KEY before sending receipts" },
      { id: "dep-csvpt3qf0us73a1c6r0", ago: 3 * DAY + 2 * HOUR + 40 * MINUTE, status: "build_failed", sha: "9b4f6e2a8d0c1e3f5a7b9c2d4e6f8a0b1c3d5e7f", msg: "Send receipt emails through Resend" },
      { id: "dep-cst8m1qf0us73a1c4d0", ago: 5 * DAY + 6 * HOUR, status: "deactivated", sha: "2d8a6c4e0f1b3d5a7c9e1f2a4b6c8d0e2f4a6b8c", msg: "Log webhook response codes" },
      { id: "dep-csn1r9qf0us73a1c1h0", ago: 11 * DAY, status: "deactivated", sha: "e4c2a0b8d6f4e2c0a8b6d4f2e0c8a6b4d2f0e8c6", msg: "Bump stripe to 17.4" },
    ],
  },
  {
    id: "crn-cr8k3a1qf0us73a1b2d0",
    name: "acme-cron",
    type: "cron_job",
    slug: "acme-cron",
    dashboardUrl: "https://dashboard.render.com/cron/crn-cr8k3a1qf0us73a1b2d0",
    createdAgo: 180 * DAY,
    details: {
      env: "node",
      runtime: "node",
      plan: "starter",
      region: "virginia",
      schedule: "0 3 * * *",
      buildPlan: "starter",
      envSpecificDetails: { buildCommand: "npm ci && npm run build", startCommand: "node dist/nightly.js" },
    },
    deploys: [
      { id: "dep-ct0n4hqf0us73a1c8s0", ago: 20 * HOUR, status: "live", sha: "7a1c3e5f9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a", msg: "Roll up daily usage before pruning sessions" },
      { id: "dep-csu2b6qf0us73a1c5f0", ago: 4 * DAY + 3 * HOUR, status: "deactivated", sha: "f3b5d7e9a1c2e4f6b8d0a2c4e6f8b1d3a5c7e9f2", msg: "Prune expired sessions nightly" },
      { id: "dep-csk7c2qf0us73a1c0b0", ago: 12 * DAY, status: "deactivated", sha: "1f3e5d7c9b0a2f4e6d8c1b3a5f7e9d0c2b4a6f8e", msg: "Move nightly jobs to Render cron" },
    ],
  },
];

function demoHttp(url: string, now: number): unknown {
  const path = url.startsWith(API) ? url.slice(API.length).split("?")[0] : "";
  if (path === "/services") {
    return DEMO_SERVICES.map((s) => ({
      cursor: s.id,
      service: {
        id: s.id,
        name: s.name,
        ownerId: OWNER,
        type: s.type,
        repo: REPO,
        branch: "main",
        autoDeploy: "yes",
        autoDeployTrigger: "commit",
        notifyOnFail: "default",
        rootDir: "",
        slug: s.slug,
        suspended: "not_suspended",
        suspenders: [],
        createdAt: iso(now - s.createdAgo),
        updatedAt: iso(now - s.deploys[0].ago),
        dashboardUrl: s.dashboardUrl,
        serviceDetails: s.details,
      },
    }));
  }
  const m = path.match(/^\/services\/([^/]+)\/deploys$/);
  const s = m && DEMO_SERVICES.find((x) => x.id === decodeURIComponent(m[1]));
  if (s) {
    return s.deploys.map((d) => {
      const createdAt = now - d.ago;
      const end = createdAt + (d.status === "build_failed" ? 2 : 4) * MINUTE;
      return {
        cursor: d.id,
        deploy: {
          id: d.id,
          commit: { id: d.sha, message: d.msg, createdAt: iso(createdAt - 3 * MINUTE) },
          status: d.status,
          trigger: "new_commit",
          startedAt: iso(createdAt + 5_000),
          finishedAt: iso(end),
          createdAt: iso(createdAt),
          updatedAt: iso(end),
        },
      };
    });
  }
  throw new Error(`No Render demo data for ${url}`);
}
