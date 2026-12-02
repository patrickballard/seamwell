import type { InboxItem } from "../board/types";
import type { DiffFile, Verification } from "../types";
import { duration, stamp } from "./display";
import type { TimelineEntry } from "./timeline";

/**
 * A postmortem draft in Markdown, built only from local data: the items, the timeline, and the fix
 * thread's summary, pull request, changed files and verification. The same input always gives the
 * same text, so it can be tested and diffed. Seamwell writes the facts; people write the lessons.
 */

export interface PostmortemInput {
  title: string;
  items: InboxItem[];
  timeline: TimelineEntry[];
  sha?: string;
  commitMessage?: string;
  thread?: {
    id: string;
    title: string;
    /** The agent's final summary. */
    summary?: string;
    pr?: { number: number; url: string; state: string };
    branch?: string;
    files?: DiffFile[];
    verify?: Verification;
  };
  now: number;
}

const LABEL: Record<string, string> = {
  github: "GitHub", gitlab: "GitLab", vercel: "Vercel", netlify: "Netlify", cloudflare: "Cloudflare Pages", render: "Render",
  supabase: "Supabase", sentry: "Sentry", datadog: "Datadog", betterstack: "Better Stack", pagerduty: "PagerDuty", linear: "Linear",
  stripe: "Stripe", lemonsqueezy: "Lemon Squeezy", posthog: "PostHog", plausible: "Plausible", clerk: "Clerk", replicate: "Replicate",
  runpod: "RunPod", huggingface: "Hugging Face", baseten: "Baseten",
};

/** Keeps service text from breaking the Markdown: no headings, fences or HTML from outside. */
function inline(s: string) {
  return s.replace(/[\r\n]+/g, " ").replace(/`/g, "'").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();
}

function quote(s: string) {
  return s
    .trim()
    .split("\n")
    .map((l) => `> ${l.replace(/</g, "&lt;")}`.trimEnd())
    .join("\n");
}

const problemsOf = (items: InboxItem[]) => items.filter((i) => (i.tone === "bad" || i.tone === "warn") && !i.kind?.endsWith(".live"));

export function postmortemMarkdown({ title, items, timeline, sha, commitMessage, thread, now }: PostmortemInput): string {
  const problems = problemsOf(items);
  const start = Math.min(...problems.map((i) => i.since ?? i.at), ...timeline.filter((e) => e.kind === "signal").map((e) => e.at), now);
  const v = thread?.verify;
  const end = v?.state === "fixed" ? v.changedAt : undefined;
  const tools = [...new Set(problems.map((i) => LABEL[i.service] ?? i.service))];

  const out: string[] = [`# Postmortem: ${inline(title)}`, "", `_Draft written by Seamwell on ${stamp(now)} from local data. Check it before sharing._`, ""];

  // Summary
  out.push("## Summary", "");
  const what = problems.length
    ? `${problems.length === 1 ? "One problem" : `${problems.length} problems`} in ${tools.join(", ")} started ${stamp(start)}.`
    : `The problem started ${stamp(start)}.`;
  const cause = sha ? ` The suspect is commit \`${sha.slice(0, 7)}\`${commitMessage ? ` (${inline(commitMessage)})` : ""}.` : "";
  const status = end
    ? ` It was confirmed fixed ${stamp(end)}, ${duration(end - start)} after it started.`
    : v?.state === "still"
      ? " A fix shipped, but the problem is still happening."
      : thread
        ? " A fix is in progress and hasn't been confirmed yet."
        : " It isn't fixed yet.";
  out.push(`${what}${cause}${status}`, "");

  // Impact
  out.push("## Impact", "");
  const users = problems.reduce((s, i) => s + (i.impact?.users ?? 0), 0);
  const failures = problems.reduce((s, i) => s + (i.impact?.failures ?? 0), 0);
  const money = problems.flatMap((i) => (i.impact?.money ? [i.impact.money] : []));
  const facts = [
    users ? `- **Users affected:** ${users.toLocaleString("en-US")}` : "",
    money.length ? `- **Money at risk:** ${money.join(" + ")}` : "",
    failures ? `- **Failed payments:** ${failures.toLocaleString("en-US")}` : "",
    `- **Duration:** ${end ? duration(end - start) : `${duration(now - start)} so far`}`,
  ].filter(Boolean);
  out.push(...facts);
  for (const i of problems) {
    out.push(`- ${LABEL[i.service] ?? i.service}: ${inline(i.title)}${i.impact?.reason ? ` (${inline(i.impact.reason)})` : ""}${i.detail ? `. ${inline(i.detail)}` : ""}`);
  }
  out.push("");

  // Timeline
  out.push("## Timeline", "", "| Time (UTC) | What happened |", "| --- | --- |");
  for (const e of timeline) {
    const what = `${inline(e.title)}${e.detail ? ` — ${inline(e.detail)}` : ""}`.replace(/\|/g, "\\|");
    out.push(`| ${stamp(e.at).replace(" UTC", "")} | ${what} |`);
  }
  if (!timeline.length) out.push("| | Nothing recorded. |");
  out.push("");

  // Root cause
  out.push("## Root cause", "");
  if (thread?.summary?.trim()) out.push("The agent's final summary:", "", quote(thread.summary), "");
  else out.push("_No agent summary yet. Describe the cause here._", "");

  // Fix
  out.push("## Fix", "");
  if (!thread) out.push("_No fix thread yet._", "");
  else {
    out.push(`- **Thread:** ${inline(thread.title)}`);
    if (thread.pr) out.push(`- **Pull request:** [#${thread.pr.number}](${thread.pr.url}) (${thread.pr.state})`);
    else if (thread.branch) out.push(`- **Branch:** \`${thread.branch}\``);
    if (thread.files?.length) {
      out.push("- **Files changed:**");
      for (const f of thread.files) out.push(`  - \`${f.path}\` (+${f.added} −${f.removed})`);
    } else out.push("- **Files changed:** not available (the branch is gone or has no changes).");
    out.push("");
  }

  // Verification
  out.push("## Verification", "");
  if (!v) out.push("_Not checked yet. Seamwell starts checking once the fix thread is archived or its branch is merged._", "");
  else {
    const how = v.trigger === "merged" ? "the branch was merged" : "the thread was archived";
    const state = v.state === "fixed" ? `Confirmed fixed ${stamp(v.changedAt)}` : v.state === "still" ? `Still happening as of ${stamp(v.changedAt)}` : "Still being checked";
    out.push(`${state}. ${inline(v.reason)}`, "", `Seamwell started watching the signal when ${how} (${stamp(v.since)}) and re-checked it against the services on every board refresh.`, "");
  }

  // Follow-ups
  out.push("## Follow-ups", "", "- [ ] ", "- [ ] ", "- [ ] ", "");
  return out.join("\n");
}

/** A filename for the download, e.g. "postmortem-2026-12-01-checkout.md". */
export function postmortemFilename(title: string, at: number) {
  const slug = title
    .toLowerCase()
    .replace(/^(fix:\s*)?(regressed|new|escalating|fatal):\s*/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
  return `postmortem-${new Date(at).toISOString().slice(0, 10)}${slug ? `-${slug}` : ""}.md`;
}
