/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Connector, FetchResult } from "../types";
import { DAY, dailyBuckets, fmtInt, plural, seg } from "../util";

const API = "https://api.github.com";

export const github: Connector = {
  id: "github",
  label: "GitHub",
  setup:
    "Create a fine-grained personal access token for this one repository with read-only access to Metadata, Pull requests and Actions.",
  docsUrl: "https://github.com/settings/personal-access-tokens/new",
  fields: [
    { key: "repo", label: "Repository", placeholder: "owner/name" },
    { key: "token", label: "Access token", secret: true, placeholder: "github_pat_…" },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const [owner, name] = cfg.repo.split("/");
    if (!owner || !name) throw new Error('Repository should look like "owner/name".');
    const base = `${API}/repos/${seg(owner)}/${seg(name)}`;
    const headers = {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };

    const [repo, pulls, runsRes] = await Promise.all([
      http(base, { headers }),
      http(`${base}/pulls?state=open&per_page=100`, { headers }),
      http(`${base}/actions/runs?per_page=100&created=>=${new Date(now - 7 * DAY).toISOString().slice(0, 10)}`, { headers }),
    ]);
    const runs: any[] = runsRes.workflow_runs ?? [];
    const defaultBranch: string = repo.default_branch;

    // CI health: the latest completed run of each workflow on the default branch.
    const latestOnDefault = new Map<string, any>();
    for (const r of runs) {
      if (r.head_branch !== defaultBranch || r.status !== "completed") continue;
      const prev = latestOnDefault.get(r.name);
      if (!prev || Date.parse(r.created_at) > Date.parse(prev.created_at)) latestOnDefault.set(r.name, r);
    }
    const failingOnDefault = [...latestOnDefault.values()].filter((r) => r.conclusion === "failure");

    // Any branch: a workflow whose most recent run failed (a later green run clears it).
    const latestPerBranch = new Map<string, any>();
    for (const r of runs) {
      if (r.status !== "completed") continue;
      const key = `${r.name}@${r.head_branch}`;
      const prev = latestPerBranch.get(key);
      if (!prev || Date.parse(r.created_at) > Date.parse(prev.created_at)) latestPerBranch.set(key, r);
    }
    const failing = [...latestPerBranch.values()]
      .filter((r) => r.conclusion === "failure" && now - Date.parse(r.created_at) < 3 * DAY)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

    const drafts = pulls.filter((p: any) => p.draft).length;
    const awaiting = pulls.filter((p: any) => !p.draft && (p.requested_reviewers?.length ?? 0) > 0).length;
    const stale = pulls.filter((p: any) => !p.draft && now - Date.parse(p.created_at) > 5 * DAY);

    const ciTone = latestOnDefault.size === 0 ? "neutral" : failingOnDefault.length ? "bad" : "ok";
    const ciValue =
      latestOnDefault.size === 0 ? "No runs" : failingOnDefault.length ? `${failingOnDefault.length} failing` : "Passing";

    return {
      href: repo.html_url,
      metrics: [
        {
          id: "prs",
          label: "Open pull requests",
          value: fmtInt(pulls.length),
          sub: `${fmtInt(awaiting)} awaiting review${drafts ? ` · ${plural(drafts, "draft")}` : ""}`,
          href: `${repo.html_url}/pulls`,
        },
        {
          id: "ci",
          label: `CI on ${defaultBranch}`,
          value: ciValue,
          sub: latestOnDefault.size ? plural(latestOnDefault.size, "workflow") : "Nothing ran in 7 days",
          tone: ciTone,
          href: `${repo.html_url}/actions`,
        },
        {
          id: "runs",
          label: "Workflow runs, 7 days",
          value: fmtInt(runs.length),
          sub: `${runs.filter((r) => r.conclusion === "failure").length} failed`,
          series: dailyBuckets(runs.map((r) => Date.parse(r.created_at)), now, 7),
        },
      ],
      items: [
        ...failing.map((r) => ({
          id: `gh-run-${r.id}`,
          tone: (r.head_branch === defaultBranch ? "bad" : "warn") as "bad" | "warn",
          title: `${r.name} failing on ${r.head_branch}`,
          detail: `Run #${r.run_number} · ${(r.head_commit?.message ?? "").split("\n")[0]}`.trim(),
          at: Date.parse(r.created_at),
          href: r.html_url,
          refs: { sha: r.head_sha, branch: r.head_branch },
        })),
        ...stale.map((p: any) => ({
          id: `gh-pr-${p.number}`,
          tone: "info" as const,
          title: `PR #${p.number} open for ${Math.floor((now - Date.parse(p.created_at)) / DAY)} days`,
          detail: `${p.title} · ${p.user?.login ?? "unknown"}`,
          at: Date.parse(p.updated_at ?? p.created_at),
          href: p.html_url,
          refs: { sha: p.head?.sha, branch: p.head?.ref },
        })),
      ],
    };
  },
};
