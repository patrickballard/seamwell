/* eslint-disable @typescript-eslint/no-explicit-any */
import { WEIGHT, ciImpact } from "../impact";
import type { Connector, FetchResult, Reading } from "../types";
import { DAY, HOUR, MINUTE, ago, baseUrl, dailyBuckets, fmtInt, plural } from "../util";

/** Merge request pipelines run on refs like "refs/merge-requests/214/head", not the branch name. */
const MR_REF = /^refs\/merge-requests\/(\d+)\/(?:head|merge|train)$/;

/** One signal per branch: a later green pipeline on the same branch clears it. */
export const pipelineSignal = (branch: string) => `gitlab:pipeline:${branch}`;

const at = (p: any) => Date.parse(p.created_at);

export const gitlab: Connector = {
  id: "gitlab",
  label: "GitLab",
  setup:
    "Create a personal access token under User settings → Access tokens with only the read_api scope. A project access token with the Reporter role and read_api also works.",
  docsUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
  fields: [
    { key: "project", label: "Project", placeholder: "group/project", help: "The path from the project's URL, or its numeric ID." },
    { key: "token", label: "Access token", secret: true, placeholder: "glpat-…" },
    { key: "host", label: "GitLab URL", optional: true, default: "https://gitlab.com", help: "Only for self-managed GitLab." },
  ],

  async fetch(cfg, http, now): Promise<FetchResult> {
    const project = (cfg.project ?? "").trim().replace(/^\/+|\/+$/g, "");
    if (!project) throw new Error('Project should be a path like "group/project" or a numeric ID.');
    const api = `${baseUrl(cfg.host, "https://gitlab.com")}/api/v4/projects/${encodeURIComponent(project)}`;
    const headers = { "PRIVATE-TOKEN": cfg.token };
    const since = new Date(now - 7 * DAY).toISOString();

    const [repo, mrs, raw] = (await Promise.all([
      http(api, { headers }),
      http(`${api}/merge_requests?state=opened&per_page=100`, { headers }),
      // Newest first by default. One page of 100 covers most projects' week.
      http(`${api}/pipelines?updated_after=${encodeURIComponent(since)}&per_page=100`, { headers }),
    ])) as [any, any[], any[]];
    const defaultBranch: string = repo.default_branch ?? "main";
    const web: string = repo.web_url;
    const mrsTruncated = mrs.length >= 100;
    const pipesTruncated = raw.length >= 100;

    // Name merge request pipelines after the branch they test, so one branch is one signal.
    const mrByIid = new Map<string, any>(mrs.map((m) => [String(m.iid), m]));
    const openBranches = new Map<string, any>(mrs.map((m) => [m.source_branch, m]));
    const branchOf = (p: any): string => {
      const m = MR_REF.exec(p.ref ?? "");
      return (m && mrByIid.get(m[1])?.source_branch) || p.ref;
    };
    const pipes = raw.filter((p) => now - at(p) < 7 * DAY).sort((a, b) => at(b) - at(a));
    const finished = pipes.filter((p) => p.status === "success" || p.status === "failed");

    // Pipeline health: the latest finished pipeline on each branch (a later green one clears a failure).
    const latestPerBranch = new Map<string, any>();
    for (const p of finished) if (!latestPerBranch.has(branchOf(p))) latestPerBranch.set(branchOf(p), p);
    const onDefault = latestPerBranch.get(defaultBranch);
    // Only branches someone is shipping from: the default branch, or one with an open merge request.
    const failing = [...latestPerBranch.values()]
      .filter((p) => p.status === "failed" && now - at(p) < 3 * DAY)
      .filter((p) => branchOf(p) === defaultBranch || openBranches.has(branchOf(p)))
      .slice(0, 6);

    // Every branch's pipeline history, oldest first, so a fix can be confirmed by the next green one.
    const readings: Record<string, Reading> = {};
    for (const p of [...finished].reverse()) {
      const branch = branchOf(p);
      const reading = (readings[pipelineSignal(branch)] ??= { type: "runs", runs: [], label: `pipeline on ${branch}` }) as Extract<
        Reading,
        { type: "runs" }
      >;
      reading.runs.push({ ok: p.status === "success", at: at(p) });
    }

    const isDraft = (m: any) => !!(m.draft ?? m.work_in_progress);
    const drafts = mrs.filter(isDraft).length;
    const awaiting = mrs.filter((m) => !isDraft(m) && (m.reviewers?.length ?? 0) > 0).length;
    const stale = mrs
      .filter((m) => !isDraft(m) && now - Date.parse(m.created_at) > 5 * DAY)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const failedCount = pipes.filter((p) => p.status === "failed").length;

    const items: FetchResult["items"] = failing.map((p) => {
      const branch = branchOf(p);
      const onMain = branch === defaultBranch;
      const mr = openBranches.get(branch);
      return {
        id: `gl-pipeline-${p.id}`,
        tone: onMain ? "bad" : "warn",
        title: `Pipeline failing on ${branch}`,
        detail: mr && !onMain ? `Pipeline #${p.iid ?? p.id} · !${mr.iid} ${mr.title}` : `Pipeline #${p.iid ?? p.id} · ${String(p.sha ?? "").slice(0, 8)}`,
        at: at(p),
        href: p.web_url,
        refs: { sha: p.sha, branch },
        kind: "gitlab.pipeline-failed",
        signal: pipelineSignal(branch),
        impact: onMain ? ciImpact(true, branch) : { ...ciImpact(false, branch), reason: "MR branch" },
      };
    });
    // One item for all waiting merge requests, so a busy project can't flood the inbox. No signal:
    // there's no run to confirm a fix by, same as GitHub's stale pull requests.
    if (stale.length === 1) {
      const m = stale[0];
      items.push({
        id: `gl-mr-${m.iid}`,
        tone: "info",
        title: `MR !${m.iid} open for ${Math.floor((now - Date.parse(m.created_at)) / DAY)} days`,
        detail: `${m.title} · ${m.author?.username ?? "unknown"}`,
        at: Date.parse(m.updated_at ?? m.created_at),
        href: m.web_url,
        refs: { sha: m.sha, branch: m.source_branch },
        kind: "gitlab.stale-mrs",
        impact: { score: WEIGHT.stalePr, reason: "1 MR waiting" },
      });
    } else if (stale.length > 1) {
      items.push({
        id: "gl-mrs-stale",
        tone: "info",
        title: `${stale.length}${mrsTruncated ? "+" : ""} merge requests open over 5 days`,
        detail: `Oldest: ${stale
          .slice(0, 3)
          .map((m) => `!${m.iid} ${m.title}`)
          .join(" · ")}`,
        at: Math.max(...stale.map((m) => Date.parse(m.updated_at ?? m.created_at))),
        href: `${web}/-/merge_requests?sort=created_asc`,
        kind: "gitlab.stale-mrs",
        impact: { score: stale.length * WEIGHT.stalePr, reason: `${stale.length} MRs waiting` },
      });
    }

    return {
      href: web,
      readings,
      metrics: [
        {
          id: "mrs",
          label: "Open merge requests",
          value: `${fmtInt(mrs.length)}${mrsTruncated ? "+" : ""}`,
          sub: `${fmtInt(awaiting)} awaiting review${drafts ? ` · ${plural(drafts, "draft")}` : ""}`,
          href: `${web}/-/merge_requests`,
        },
        {
          id: "pipeline",
          label: `Pipeline on ${defaultBranch}`,
          value: !onDefault ? "No runs" : onDefault.status === "failed" ? "Failing" : "Passing",
          sub: onDefault ? `${ago(at(onDefault), now)} · #${onDefault.iid ?? onDefault.id}` : "Nothing ran in 7 days",
          tone: !onDefault ? "neutral" : onDefault.status === "failed" ? "bad" : "ok",
          href: onDefault?.web_url ?? `${web}/-/pipelines`,
        },
        {
          id: "pipelines",
          label: "Pipelines, 7 days",
          value: `${fmtInt(pipes.length)}${pipesTruncated ? "+" : ""}`,
          sub: pipesTruncated ? `${failedCount} failed in the latest ${pipes.length}` : `${failedCount} failed`,
          // A partial page would draw a false trend, so only chart when we have every pipeline.
          series: pipesTruncated ? undefined : dailyBuckets(pipes.map(at), now, 7),
          href: `${web}/-/pipelines`,
        },
      ],
      items,
    };
  },

  demo: {
    config: { project: "acme/mobile-api", token: "demo" },
    http: (url, now) => demoHttp(url, now),
  },
};

// ---- Demo data: the mobile API repo, healthy apart from two merge requests waiting on review. ----

const WEB = "https://gitlab.com/acme/mobile-api";
const iso = (t: number) => new Date(t).toISOString();
const sha = (n: number) => (n * 2654435761).toString(16).padStart(8, "0").repeat(5).slice(0, 40);

function demoMrs(now: number) {
  const mr = (iid: number, title: string, author: string, branch: string, created: number, updated: number, reviewers: string[], draft = false) => ({
    id: 900_000 + iid,
    iid,
    project_id: 4821,
    title,
    state: "opened",
    draft,
    work_in_progress: draft,
    author: { id: iid, username: author, name: author },
    reviewers: reviewers.map((u, i) => ({ id: 100 + i, username: u, name: u })),
    source_branch: branch,
    target_branch: "main",
    sha: sha(iid),
    created_at: iso(created),
    updated_at: iso(updated),
    detailed_merge_status: draft ? "draft_status" : "mergeable",
    web_url: `${WEB}/-/merge_requests/${iid}`,
  });
  return [
    mr(217, "Draft: Paginate /v2/orders", "dana", "feat/orders-pagination", now - 26 * HOUR, now - 4 * HOUR, [], true),
    mr(214, "Store APNs push tokens per device", "ren", "feature/push-tokens", now - 2 * DAY, now - 21 * HOUR, ["sam"]),
    mr(211, "Upgrade to Go 1.23", "marco", "chore/go-1.23", now - 6 * DAY - 3 * HOUR, now - 2 * DAY, []),
    mr(209, "Rate-limit device registration", "priya", "feat/device-rate-limit", now - 9 * DAY, now - 3 * DAY, ["you"]),
  ];
}

function demoPipelines(now: number) {
  const out: { t: number; ref: string; status: string; source: string }[] = [];
  // Main: green, about twice a day.
  for (let i = 0; i < 14; i++) out.push({ t: now - 3 * HOUR - i * 11 * HOUR - (i % 3) * 47 * MINUTE, ref: "main", status: "success", source: "push" });
  // Merge request pipelines. Push tokens failed once, then a fix went green.
  out.push({ t: now - 26 * HOUR, ref: "refs/merge-requests/214/head", status: "failed", source: "merge_request_event" });
  out.push({ t: now - 22 * HOUR, ref: "refs/merge-requests/214/head", status: "success", source: "merge_request_event" });
  out.push({ t: now - 5 * HOUR, ref: "refs/merge-requests/217/head", status: "success", source: "merge_request_event" });
  out.push({ t: now - 2 * DAY - 2 * HOUR, ref: "chore/go-1.23", status: "success", source: "push" });
  out.push({ t: now - 3 * DAY, ref: "feat/device-rate-limit", status: "success", source: "push" });
  out.push({ t: now - 52 * HOUR, ref: "main", status: "canceled", source: "push" });
  // A scratch branch nobody opened a merge request for: not flagged.
  out.push({ t: now - 10 * HOUR, ref: "spike/grpc-gateway", status: "failed", source: "push" });
  out.sort((a, b) => a.t - b.t);
  return out
    .map((p, i) => ({
      id: 1_204_310 + i,
      iid: 1288 + i,
      project_id: 4821,
      sha: sha(1288 + i),
      ref: p.ref,
      status: p.status,
      source: p.source,
      created_at: iso(p.t),
      updated_at: iso(p.t + 6 * MINUTE),
      web_url: `${WEB}/-/pipelines/${1_204_310 + i}`,
    }))
    .reverse();
}

function demoHttp(url: string, now: number): unknown {
  const u = new URL(url);
  const base = "/api/v4/projects/acme%2Fmobile-api";
  if (u.origin !== "https://gitlab.com") throw new Error(`No GitLab fixture for ${url}`);
  if (u.pathname === base) {
    return { id: 4821, name: "mobile-api", path_with_namespace: "acme/mobile-api", default_branch: "main", web_url: WEB };
  }
  if (u.pathname === `${base}/merge_requests`) return demoMrs(now);
  if (u.pathname === `${base}/pipelines`) return demoPipelines(now);
  throw new Error(`No GitLab fixture for ${url}`);
}
