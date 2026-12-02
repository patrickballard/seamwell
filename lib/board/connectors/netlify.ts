/* eslint-disable @typescript-eslint/no-explicit-any */
import { deployImpact } from "../impact";
import type { Connector, DeployRecord, FetchResult, Reading, Tone } from "../types";
import { DAY, HOUR, MINUTE, ago, dailyBuckets, fmtInt, seg } from "../util";

const API = "https://api.netlify.com/api/v1";

const STATE: Record<string, { label: string; tone: Tone }> = {
  ready: { label: "Ready", tone: "ok" },
  error: { label: "Failed", tone: "bad" },
  building: { label: "Building", tone: "info" },
  enqueued: { label: "Queued", tone: "info" },
  new: { label: "Queued", tone: "info" },
  uploading: { label: "Uploading", tone: "info" },
  processing: { label: "Processing", tone: "info" },
};

const at = (d: any) => Date.parse(d.created_at);
const production = (d: any) => d.context === "production";
const branch = (d: any): string => d.branch || "unknown branch";
// Netlify reports a canceled build as an error with this message; it isn't a failure.
const canceled = (d: any) => d.state === "error" && /^canceled build/i.test(d.error_message ?? "");
const failed = (d: any) => d.state === "error" && !canceled(d);
const message = (d: any): string => (d.title ?? "").split("\n")[0];
const adminHref = (d: any) => (d.admin_url ? `${d.admin_url}/deploys/${d.id}` : d.deploy_ssl_url);
/** Production is one signal whatever the branch; deploy previews and branch deploys are per branch. */
export const deploySignal = (prod: boolean, b: string) => (prod ? "netlify:production" : `netlify:branch:${b}`);

export const netlify: Connector = {
  id: "netlify",
  label: "Netlify",
  setup:
    "Create a personal access token under User settings → Applications → Personal access tokens. Netlify tokens can't be limited to read-only, so give it a short expiry; Seamwell only reads with it.",
  docsUrl: "https://app.netlify.com/user/applications#personal-access-tokens",
  fields: [
    { key: "site", label: "Site ID", placeholder: "5b7c1e2a-…", help: "Shown on the General page of the site's configuration, labelled Site ID or Project ID." },
    { key: "token", label: "Access token", secret: true, placeholder: "nfp_…" },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const site = (cfg.site ?? "").trim();
    if (!site) throw new Error("Site ID is required.");
    // Newest first. The API has no date filter, so the 7-day window is applied here.
    const raw: any[] = await http(`${API}/sites/${seg(site)}/deploys?per_page=100`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    const all = [...raw].sort((a, b) => at(b) - at(a));
    const deps = all.filter((d) => now - at(d) < 7 * DAY);
    // A full page that's still inside the week means there were more deploys than we can see.
    const truncated = raw.length >= 100 && deps.length === all.length;

    const finished = deps.filter((d) => d.state === "ready" || failed(d));
    const prod = deps.find((d) => production(d) && !canceled(d) && !d.skipped);
    const prodState = prod ? STATE[prod.state] ?? { label: prod.state, tone: "neutral" as Tone } : null;
    const failedDeps = deps.filter(failed);

    // A context (production, or one branch) is broken when its most recent finished deploy failed.
    const latest = new Map<string, any>();
    for (const d of finished) {
      const key = deploySignal(production(d), branch(d));
      if (!latest.has(key)) latest.set(key, d);
    }
    const broken = [...latest.values()].filter((d) => failed(d) && now - at(d) < 3 * DAY).slice(0, 6);

    // Finished deploys per production / branch, oldest first, so a fix can be confirmed by the next good one.
    const readings: Record<string, Reading> = {};
    for (const d of [...finished].reverse()) {
      const key = deploySignal(production(d), branch(d));
      const label = production(d) ? "production deploy" : `preview build on ${branch(d)}`;
      const reading = (readings[key] ??= { type: "runs", runs: [], label }) as Extract<Reading, { type: "runs" }>;
      reading.runs.push({ ok: d.state === "ready", at: at(d) });
    }

    const items: FetchResult["items"] = broken.map((d) => {
      const prodDeploy = production(d);
      const what = prodDeploy ? "Production deploy" : d.context === "branch-deploy" ? "Branch deploy" : "Preview build";
      return {
        id: `nf-${d.id}`,
        tone: prodDeploy ? "bad" : "warn",
        title: `${what} failed on ${branch(d)}`,
        detail: [d.error_message, message(d)].filter(Boolean).join(" · ") || d.deploy_ssl_url,
        at: at(d),
        href: adminHref(d),
        refs: { sha: d.commit_ref ?? undefined, branch: branch(d) },
        kind: prodDeploy ? "netlify.prod-failed" : "netlify.preview-failed",
        signal: deploySignal(prodDeploy, branch(d)),
        impact: deployImpact(prodDeploy),
      };
    });

    const siteHref: string | undefined = all[0]?.admin_url;
    // Production deploys for incident timelines and rollback suggestions. Netlify's dashboard now
    // lives under /projects/<name>; admin_url still says /sites/<name>.
    const deploys: DeployRecord[] = finished.filter(production).map((d) => {
      const name: string | undefined = d.name ?? d.admin_url?.split("/").filter(Boolean).pop();
      const project = name ? `https://app.netlify.com/projects/${seg(name)}` : undefined;
      return {
        id: d.id,
        at: at(d),
        ok: d.state === "ready",
        sha: d.commit_ref ?? undefined,
        message: message(d) || undefined,
        url: d.deploy_ssl_url ?? undefined,
        href: project ? `${project}/deploys/${seg(d.id)}` : adminHref(d),
        project: { id: d.site_id ?? site, name, href: project },
      };
    });
    return {
      readings,
      deploys,
      href: siteHref,
      metrics: [
        {
          id: "prod",
          label: "Production",
          value: prodState?.label ?? "No deploys",
          sub: prod ? `${ago(at(prod), now)} · ${message(prod) || branch(prod)}` : "None in the last 7 days",
          tone: prodState?.tone ?? "neutral",
          href: prod ? prod.ssl_url ?? prod.url : undefined,
        },
        {
          id: "deploys",
          label: "Deploys, 7 days",
          value: `${fmtInt(deps.length)}${truncated ? "+" : ""}`,
          sub: `${deps.filter(production).length} to production`,
          // A partial page would draw a false trend, so only chart when we have every deploy.
          series: truncated ? undefined : dailyBuckets(deps.map(at), now, 7),
          href: siteHref ? `${siteHref}/deploys` : undefined,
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
    config: { site: "5b7c1e2a-9d4f-4a8e-b3c6-2f1e0d9a8b7c", token: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---- Demo data: the marketing site. Production is fine; one deploy preview is broken. ----

const SITE_ID = "5b7c1e2a-9d4f-4a8e-b3c6-2f1e0d9a8b7c";
const ADMIN = "https://app.netlify.com/sites/acme-marketing";
const iso = (t: number) => new Date(t).toISOString();
const hex = (n: number, len: number) => (n * 2654435761).toString(16).padStart(8, "0").repeat(6).slice(0, len);

function deploy(i: number, t: number, o: { context: string; branch: string; state: string; title: string; review?: number; error?: string }) {
  const id = `6748${hex(i + 1, 20)}`;
  const sha = hex(i + 101, 40);
  const prod = o.context === "production";
  return {
    id,
    site_id: SITE_ID,
    build_id: `6748${hex(i + 501, 20)}`,
    state: o.state,
    name: "acme-marketing",
    url: "https://acme.com",
    ssl_url: "https://acme.com",
    admin_url: ADMIN,
    deploy_url: `http://${id}--acme-marketing.netlify.app`,
    deploy_ssl_url: `https://${id}--acme-marketing.netlify.app`,
    screenshot_url: null,
    review_id: o.review ?? null,
    review_url: o.review ? `https://github.com/acme/marketing/pull/${o.review}` : null,
    draft: false,
    error_message: o.error ?? null,
    branch: o.branch,
    commit_ref: sha,
    commit_url: `https://github.com/acme/marketing/commit/${sha}`,
    skipped: null,
    created_at: iso(t),
    updated_at: iso(t + 2 * MINUTE),
    published_at: prod && o.state === "ready" ? iso(t + 2 * MINUTE) : null,
    title: o.title,
    context: o.context,
    locked: null,
    framework: "astro",
  };
}

function demoDeploys(now: number) {
  const list: Parameters<typeof deploy>[2][] = [];
  const times: number[] = [];
  const add = (t: number, o: Parameters<typeof deploy>[2]) => (times.push(t), list.push(o));
  const prodTitles = ["Update pricing FAQ", "Fix footer links", "Add customer logos", "Tweak hero copy", "Changelog: November", "Compress hero images", "Add SOC 2 page", "Update team page", "Fix OG image on /blog"];
  prodTitles.forEach((title, i) => add(now - 7 * HOUR - i * 17 * HOUR, { context: "production", branch: "main", state: "ready", title }));
  add(now - 30 * HOUR, { context: "deploy-preview", branch: "pricing-faq", state: "ready", title: "Update pricing FAQ", review: 55 });
  add(now - 3 * DAY, { context: "deploy-preview", branch: "customer-logos", state: "ready", title: "Add customer logos", review: 54 });
  add(now - 4 * DAY - 5 * HOUR, { context: "deploy-preview", branch: "soc2-page", state: "error", title: "Add SOC 2 page", review: 52, error: "Build script returned non-zero exit code: 2" });
  add(now - 4 * DAY - 3 * HOUR, { context: "deploy-preview", branch: "soc2-page", state: "ready", title: "Fix broken import on SOC 2 page", review: 52 });
  add(now - 9 * HOUR, { context: "deploy-preview", branch: "blog/launch-post", state: "ready", title: "Draft launch post", review: 58 });
  // The one thing to look at: the launch post preview broke on its latest push.
  add(now - 5 * HOUR, {
    context: "deploy-preview",
    branch: "blog/launch-post",
    state: "error",
    title: "Add launch post images",
    review: 58,
    error: "Build script returned non-zero exit code: 2",
  });
  return list.map((o, i) => deploy(i, times[i], o)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function demoHttp(url: string, now: number): unknown {
  const u = new URL(url);
  if (u.origin === "https://api.netlify.com" && u.pathname === `/api/v1/sites/${SITE_ID}/deploys`) return demoDeploys(now);
  throw new Error(`No Netlify fixture for ${url}`);
}
