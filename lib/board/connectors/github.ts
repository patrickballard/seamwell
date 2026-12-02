/* eslint-disable @typescript-eslint/no-explicit-any */
import { githubApp } from "../../oauth/github";
import { WEIGHT, ciImpact } from "../impact";
import { arr, expectShape, obj, opt } from "../shape";
import type { Connector, FetchResult, Reading } from "../types";
import { DAY, dailyBuckets, fmtInt, plural, seg } from "../util";

/** api.github.com, unless SEAMWELL_GITHUB_API points elsewhere (GitHub Enterprise Server, or a fake in tests). */
const API = () => githubApp().api;
/** The most runs GitHub reports in total_count for a list filtered by date. */
const RUN_COUNT_CAP = 2500;

const REPO = obj({ default_branch: "string", html_url: "string" });
const PULLS = arr(obj({ number: "number", title: "string", created_at: "date", html_url: "string", draft: opt("boolean") }));
const RUNS = obj({
  total_count: opt("number"),
  workflow_runs: arr(
    obj({
      id: "number",
      // Both can be null, per GitHub's API description.
      name: opt("string"),
      head_branch: opt("string"),
      status: opt("string"),
      conclusion: opt("string"),
      created_at: "date",
      html_url: "string",
    }),
  ),
});

export const ciSignal = (branch: string, workflow: string) => `github:ci:${branch}:${workflow}`;

export const github: Connector = {
  id: "github",
  label: "GitHub",
  setup:
    "Create a fine-grained personal access token for this one repository with read-only access to Metadata, Pull requests and Actions.",
  docsUrl: "https://github.com/settings/personal-access-tokens/new",
  fields: [
    { key: "repo", label: "Repository", placeholder: "owner/name" },
    {
      key: "token",
      label: "Access token",
      secret: true,
      optional: true,
      placeholder: "github_pat_…",
      help: "Leave empty for a public repository. GitHub then allows 60 requests an hour, so the board refreshes less often.",
    },
    // Filled by Sign in with GitHub (lib/oauth/github.ts), never typed.
    { key: "refreshToken", label: "Refresh token", secret: true, optional: true, hidden: true },
    { key: "tokenExpires", label: "Token expires", optional: true, hidden: true },
    { key: "account", label: "Signed in as", optional: true, hidden: true },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const [owner, name] = cfg.repo.split("/");
    if (!owner || !name) throw new Error('Repository should look like "owner/name".');
    const base = `${API()}/repos/${seg(owner)}/${seg(name)}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;

    const [repo, pulls, runsRes] = await Promise.all([
      http(base, { headers }).then((r) => expectShape("GitHub", "repository", r, REPO)),
      http(`${base}/pulls?state=open&per_page=100`, { headers }).then((r) => expectShape("GitHub", "pull requests list", r, PULLS)),
      http(`${base}/actions/runs?per_page=100&created=>=${new Date(now - 7 * DAY).toISOString().slice(0, 10)}`, { headers }).then((r) =>
        expectShape("GitHub", "workflow runs list", r, RUNS),
      ),
    ]);
    // A run's name can be null; fall back to its workflow file.
    const named = (r: any) => ({ ...r, name: r.name ?? r.path?.split("/").pop() ?? "Workflow" });
    const page: any[] = (runsRes.workflow_runs ?? []).map(named);
    // Busy repos have more runs than one page holds; the API still reports the true total.
    const runTotal: number = typeof runsRes.total_count === "number" ? runsRes.total_count : page.length;
    const runsTruncated = runTotal > page.length;
    const prsTruncated = pulls.length >= 100;
    const openBranches = new Set<string>(pulls.map((p: any) => p.head?.ref).filter(Boolean));
    const defaultBranch: string = repo.default_branch;

    // Busy repos need a second look, in parallel. The latest 100 runs can cover only a few hours, so a
    // workflow that last ran on the default branch days ago would be missed: fetch that branch's runs.
    // And the pull requests list starts with the newest, so fetch the oldest ones for the waiting list.
    const since = new Date(now - 7 * DAY).toISOString().slice(0, 10);
    const [onDefault, oldest] = await Promise.all([
      runsTruncated && defaultBranch
        ? http(`${base}/actions/runs?branch=${encodeURIComponent(defaultBranch)}&status=completed&per_page=100&created=>=${since}`, { headers }).then((r) =>
            expectShape("GitHub", "workflow runs list", r, RUNS),
          )
        : null,
      prsTruncated
        ? http(`${base}/pulls?state=open&sort=created&direction=asc&per_page=30`, { headers }).then((r) => expectShape("GitHub", "pull requests list", r, PULLS))
        : null,
    ]);
    let runs = page;
    if (onDefault) {
      const seen = new Set(page.map((r) => r.id));
      runs = [...page, ...(onDefault.workflow_runs ?? []).filter((r: any) => !seen.has(r.id)).map(named)];
    }
    const seenPr = new Set(pulls.map((p: any) => p.number));
    const known = [...pulls, ...(oldest ?? []).filter((p: any) => !seenPr.has(p.number))];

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
    // Only branches someone is shipping from: the default branch, or one with an open pull request.
    const failing = [...latestPerBranch.values()]
      .filter((r) => r.conclusion === "failure" && now - Date.parse(r.created_at) < 3 * DAY)
      .filter((r) => r.head_branch === defaultBranch || openBranches.has(r.head_branch))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 6);

    const drafts = pulls.filter((p: any) => p.draft).length;
    const awaiting = pulls.filter((p: any) => !p.draft && (p.requested_reviewers?.length ?? 0) > 0).length;
    const stale = known
      .filter((p: any) => !p.draft && now - Date.parse(p.created_at) > 5 * DAY)
      .sort((a: any, b: any) => Date.parse(a.created_at) - Date.parse(b.created_at));

    // Every workflow's run history per branch, so a fix can be confirmed by the next green run.
    const readings: Record<string, Reading> = {};
    for (const r of [...runs].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
      if (r.status !== "completed" || !["success", "failure"].includes(r.conclusion)) continue;
      const key = ciSignal(r.head_branch, r.name);
      const reading = (readings[key] ??= { type: "runs", runs: [] }) as Extract<Reading, { type: "runs" }>;
      reading.runs.push({ ok: r.conclusion === "success", at: Date.parse(r.created_at) });
    }

    const ciTone = latestOnDefault.size === 0 ? "neutral" : failingOnDefault.length ? "bad" : "ok";
    const ciValue =
      latestOnDefault.size === 0 ? "No runs" : failingOnDefault.length ? `${failingOnDefault.length} failing` : "Passing";

    return {
      href: repo.html_url,
      readings,
      metrics: [
        {
          id: "prs",
          label: "Open pull requests",
          value: `${fmtInt(pulls.length)}${prsTruncated ? "+" : ""}`,
          sub: `${prsTruncated ? "Newest 100: " : ""}${fmtInt(awaiting)} awaiting review${drafts ? ` · ${plural(drafts, "draft")}` : ""}`,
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
          // GitHub stops counting date-filtered runs at 2,500.
          value: `${fmtInt(runTotal)}${runTotal >= RUN_COUNT_CAP ? "+" : ""}`,
          sub: runsTruncated
            ? `${page.filter((r) => r.conclusion === "failure").length} failed in the latest ${page.length}`
            : `${page.filter((r) => r.conclusion === "failure").length} failed`,
          // A partial page would draw a false trend, so only chart when we have every run.
          series: runsTruncated ? undefined : dailyBuckets(page.map((r) => Date.parse(r.created_at)), now, 7),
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
          kind: "github.ci-failed" as const,
          signal: ciSignal(r.head_branch, r.name),
          impact: ciImpact(r.head_branch === defaultBranch, r.head_branch),
        })),
        // One item for all waiting pull requests, so a busy repo can't flood the inbox.
        ...(stale.length === 1
          ? [
              {
                id: `gh-pr-${stale[0].number}`,
                tone: "info" as const,
                title: `PR #${stale[0].number} open for ${Math.floor((now - Date.parse(stale[0].created_at)) / DAY)} days`,
                detail: `${stale[0].title} · ${stale[0].user?.login ?? "unknown"}`,
                at: Date.parse(stale[0].updated_at ?? stale[0].created_at),
                href: stale[0].html_url,
                refs: { sha: stale[0].head?.sha, branch: stale[0].head?.ref },
                kind: "github.stale-prs" as const,
                impact: { score: WEIGHT.stalePr, reason: "1 PR waiting" },
              },
            ]
          : stale.length > 1
            ? [
                {
                  id: "gh-prs-stale",
                  tone: "info" as const,
                  title: `${stale.length}${prsTruncated ? "+" : ""} pull requests open over 5 days`,
                  detail: `Oldest: ${stale
                    .slice(0, 3)
                    .map((p: any) => `#${p.number} ${p.title}`)
                    .join(" · ")}`,
                  at: Math.max(...stale.map((p: any) => Date.parse(p.updated_at ?? p.created_at))),
                  href: `${repo.html_url}/pulls?q=is%3Apr+is%3Aopen+sort%3Acreated-asc`,
                  kind: "github.stale-prs" as const,
                  impact: { score: stale.length * WEIGHT.stalePr, reason: `${stale.length} PRs waiting` },
                },
              ]
            : []),
      ],
    };
  },
};
