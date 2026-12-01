/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Connector, FetchResult, Tone } from "../types";
import { DAY, ago, dailyBuckets, fmtInt } from "../util";

const API = "https://api.vercel.com";

const STATE: Record<string, { label: string; tone: Tone }> = {
  READY: { label: "Ready", tone: "ok" },
  ERROR: { label: "Failed", tone: "bad" },
  BUILDING: { label: "Building", tone: "info" },
  INITIALIZING: { label: "Starting", tone: "info" },
  QUEUED: { label: "Queued", tone: "info" },
  CANCELED: { label: "Canceled", tone: "neutral" },
};

const state = (d: any): string => d.state ?? d.readyState ?? "UNKNOWN";
const ref = (d: any): string => d.meta?.githubCommitRef ?? d.meta?.gitlabCommitRef ?? d.meta?.bitbucketCommitRef ?? "unknown branch";
const message = (d: any): string =>
  (d.meta?.githubCommitMessage ?? d.meta?.gitlabCommitMessage ?? d.meta?.bitbucketCommitMessage ?? "").split("\n")[0];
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
    const res = await http(`${API}/v6/deployments?${q}`, { headers: { Authorization: `Bearer ${cfg.token}` } });
    const deps: any[] = (res.deployments ?? []).sort((a: any, b: any) => b.created - a.created);

    const prod = deps.find((d) => d.target === "production");
    const prodState = prod ? STATE[state(prod)] ?? { label: state(prod), tone: "neutral" as Tone } : null;
    const failed = deps.filter((d) => state(d) === "ERROR");

    // A branch is broken when its most recent deployment failed.
    const latestPerRef = new Map<string, any>();
    for (const d of deps) if (!latestPerRef.has(ref(d))) latestPerRef.set(ref(d), d);
    const broken = [...latestPerRef.values()].filter((d) => state(d) === "ERROR" && now - d.created < 3 * DAY);

    const items: FetchResult["items"] = broken.map((d) => ({
      id: `vc-${d.uid}`,
      tone: d.target === "production" ? "bad" : "warn",
      title: `${d.target === "production" ? "Production deploy" : "Preview build"} failed on ${ref(d)}`,
      detail: message(d) || d.url,
      at: d.created,
      href: d.inspectorUrl ?? `https://${d.url}`,
      refs: { sha: sha(d), branch: ref(d) },
    }));
    if (prod && state(prod) === "READY" && now - prod.created < DAY) {
      items.push({
        id: `vc-${prod.uid}`,
        tone: "info",
        title: "Production deploy is live",
        detail: `${message(prod) || prod.url}${sha(prod) ? ` · ${sha(prod)!.slice(0, 7)}` : ""}`,
        at: prod.created,
        href: prod.inspectorUrl ?? `https://${prod.url}`,
        refs: { sha: sha(prod), branch: ref(prod) },
      });
    }

    return {
      href: deps[0]?.inspectorUrl?.split("/").slice(0, 5).join("/"),
      metrics: [
        {
          id: "prod",
          label: "Production",
          value: prodState?.label ?? "No deploys",
          sub: prod ? `${ago(prod.created, now)} · ${message(prod) || prod.url}` : "None in the last 7 days",
          tone: prodState?.tone ?? "neutral",
          href: prod ? `https://${prod.url}` : undefined,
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
