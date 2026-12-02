/* eslint-disable @typescript-eslint/no-explicit-any */
import { deployImpact } from "../impact";
import { arr, expectShape, obj, opt } from "../shape";
import type { Connector, DeployRecord, FetchResult, Reading, Tone } from "../types";
import { DAY, ago, dailyBuckets, fmtInt } from "../util";

const API = "https://api.vercel.com";

const DEPLOYMENTS = obj({
  deployments: arr(obj({ uid: "string", created: "number", url: opt("string"), target: opt("string"), state: opt("string"), readyState: opt("string") })),
});

const STATE: Record<string, { label: string; tone: Tone }> = {
  READY: { label: "Ready", tone: "ok" },
  ERROR: { label: "Failed", tone: "bad" },
  BUILDING: { label: "Building", tone: "info" },
  INITIALIZING: { label: "Starting", tone: "info" },
  QUEUED: { label: "Queued", tone: "info" },
  CANCELED: { label: "Canceled", tone: "neutral" },
  BLOCKED: { label: "Blocked", tone: "warn" },
  DELETED: { label: "Deleted", tone: "neutral" },
};

/** The deployment's address. Vercel leaves `url` empty while a deployment is still uploading. */
const link = (d: any): string => d.inspectorUrl ?? (d.url ? `https://${d.url}` : "https://vercel.com/dashboard");

const state = (d: any): string => d.state ?? d.readyState ?? "UNKNOWN";
const ref = (d: any): string => d.meta?.githubCommitRef ?? d.meta?.gitlabCommitRef ?? d.meta?.bitbucketCommitRef ?? "unknown branch";
const message = (d: any): string =>
  (d.meta?.githubCommitMessage ?? d.meta?.gitlabCommitMessage ?? d.meta?.bitbucketCommitMessage ?? "").split("\n")[0];
/** Production is one signal whatever the branch; previews are per branch. */
export const deploySignal = (production: boolean, branch: string) => (production ? "vercel:production" : `vercel:branch:${branch}`);

const sha = (d: any): string | undefined => d.meta?.githubCommitSha ?? d.meta?.gitlabCommitSha ?? d.meta?.bitbucketCommitSha;

export const vercel: Connector = {
  id: "vercel",
  label: "Vercel",
  setup: "Create an access token under Account Settings → Tokens, scoped to the team that owns the project.",
  docsUrl: "https://vercel.com/account/settings/tokens",
  fields: [
    { key: "project", label: "Project ID or name", placeholder: "prj_… or my-app" },
    { key: "team", label: "Team ID", optional: true, placeholder: "team_…", help: "Needed when the project belongs to a team." },
    { key: "token", label: "Access token", secret: true },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const q = new URLSearchParams({ projectId: cfg.project, limit: "100", since: String(now - 7 * DAY) });
    if (cfg.team) q.set("teamId", cfg.team);
    const res = expectShape(
      "Vercel",
      "deployments list",
      await http(`${API}/v7/deployments?${q}`, { headers: { Authorization: `Bearer ${cfg.token}` } }),
      DEPLOYMENTS,
    );
    const deps: any[] = (res.deployments ?? []).sort((a: any, b: any) => b.created - a.created);

    const prod = deps.find((d) => d.target === "production");
    const prodState = prod ? STATE[state(prod)] ?? { label: state(prod), tone: "neutral" as Tone } : null;
    // A failed production deploy leaves the last good one serving: the site isn't down, say so.
    const serving = prod && state(prod) !== "READY" ? deps.find((d) => d.target === "production" && state(d) === "READY") : undefined;
    const failed = deps.filter((d) => state(d) === "ERROR");

    // A branch is broken when its most recent deployment failed.
    const latestPerRef = new Map<string, any>();
    for (const d of deps) if (!latestPerRef.has(ref(d))) latestPerRef.set(ref(d), d);
    const broken = [...latestPerRef.values()].filter((d) => state(d) === "ERROR" && now - d.created < 3 * DAY);

    // Finished deploys per production / branch, oldest first, so a fix can be confirmed by the next good one.
    const readings: Record<string, Reading> = {};
    for (const d of [...deps].reverse()) {
      const st = state(d);
      if (st !== "READY" && st !== "ERROR") continue;
      const key = deploySignal(d.target === "production", ref(d));
      const reading = (readings[key] ??= { type: "runs", runs: [] }) as Extract<Reading, { type: "runs" }>;
      reading.runs.push({ ok: st === "READY", at: d.created, ...(typeof d.ready === "number" ? { live: d.ready } : {}) });
    }

    const items: FetchResult["items"] = broken.map((d) => {
      const production = d.target === "production";
      return {
        id: `vc-${d.uid}`,
        tone: production ? "bad" : "warn",
        title: `${production ? "Production deploy" : "Preview build"} failed on ${ref(d)}`,
        detail: message(d) || d.url || d.uid,
        at: d.created,
        href: link(d),
        refs: { sha: sha(d), branch: ref(d) },
        kind: production ? "vercel.prod-failed" : "vercel.preview-failed",
        signal: deploySignal(production, ref(d)),
        impact: deployImpact(production),
      };
    });
    if (prod && state(prod) === "READY" && now - prod.created < DAY) {
      items.push({
        id: `vc-${prod.uid}`,
        tone: "info",
        title: "Production deploy is live",
        detail: `${message(prod) || prod.url || prod.uid}${sha(prod) ? ` · ${sha(prod)!.slice(0, 7)}` : ""}`,
        at: prod.created,
        href: link(prod),
        refs: { sha: sha(prod), branch: ref(prod) },
        kind: "vercel.live",
      });
    }

    // Production deploys for incident timelines and rollback suggestions.
    const deploys: DeployRecord[] = deps
      .filter((d) => d.target === "production" && (state(d) === "READY" || state(d) === "ERROR"))
      .map((d) => {
        const inspector: string | undefined = d.inspectorUrl;
        // https://vercel.com/<team>/<project>/<id>: the team and project come from the path.
        const [team, name] = /^https:\/\/vercel\.com\//.test(inspector ?? "") ? inspector!.slice(19).split(/[/?#]/).filter(Boolean) : [];
        return {
          id: d.uid,
          at: d.created,
          ok: state(d) === "READY",
          sha: sha(d),
          message: message(d) || undefined,
          url: d.url ? `https://${d.url}` : link(d),
          href: inspector,
          project: { id: cfg.project, name: name ?? d.name, account: team, href: team && name ? `https://vercel.com/${team}/${name}` : undefined },
        };
      });

    return {
      readings,
      deploys,
      href: deps[0]?.inspectorUrl?.split("/").slice(0, 5).join("/"),
      metrics: [
        {
          id: "prod",
          label: "Production",
          value: serving && state(prod) === "ERROR" ? "Last deploy failed" : (prodState?.label ?? "No deploys"),
          sub: serving
            ? `Still serving the deploy from ${ago(serving.created, now)} · ${message(serving) || serving.url || serving.uid}`
            : prod
              ? `${ago(prod.created, now)} · ${message(prod) || prod.url || prod.uid}`
              : "None in the last 7 days",
          tone: prodState?.tone ?? "neutral",
          href: prod ? (prod.url ? `https://${prod.url}` : link(prod)) : undefined,
        },
        {
          id: "deploys",
          label: "Deploys, 7 days",
          value: fmtInt(deps.length),
          sub: `${deps.filter((d) => d.target === "production").length} to production`,
          series: dailyBuckets(deps.map((d) => d.created), now, 7),
        },
        {
          id: "failed",
          label: "Failed builds, 7 days",
          value: fmtInt(failed.length),
          sub: broken.length ? `${broken.length} branch${broken.length === 1 ? "" : "es"} still broken` : "All branches recovered",
          tone: broken.length ? "warn" : failed.length ? "neutral" : "ok",
        },
      ],
      items,
    };
  },
};
