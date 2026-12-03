import { agentLabel } from "./agent-info";
import type { AgentId, ThreadEvent } from "./types";

/**
 * Agents working together on one task. You start every step yourself; nothing passes from one agent
 * to another without a click:
 * - Hand off: another agent carries on in the same thread and worktree, with a summary of the work so far.
 * - Second opinion: another agent reviews the thread's changes in a read-only copy, and you choose
 *   whether to send its review back.
 * - Race: another agent does the same task from the same starting point, in its own worktree, so you
 *   can compare and keep the better one.
 * - Plan with one, build with another: approving a plan can hand the build to a different agent.
 */

export type TeamAction = "handoff" | "review" | "race";

const quote = (s: string, max: number) =>
  (s.length > max ? `${s.slice(0, max)}…` : s)
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** The thread's task (its first message), what you asked for since, and the agent's last message. */
export function threadSummary(events: ThreadEvent[]) {
  const users = events.filter((e) => e.kind === "user" && e.text?.trim()).map((e) => e.text!.trim());
  const last = [...events].reverse().find((e) => e.kind === "text" && e.text?.trim())?.text?.trim();
  return { task: users[0], asks: users.slice(1).slice(-3), last };
}

/** The first message for an agent taking over a thread part-way through. */
export function handoffPrompt(o: { from: AgentId; to: AgentId; baseRef: string; events: ThreadEvent[]; prompt?: string }): string {
  const { task, asks, last } = threadSummary(o.events);
  const parts = [
    `You're taking over this task from ${agentLabel(o.from)}, another coding agent, part-way through. This worktree already has its changes: see \`git status\` and \`git diff ${o.baseRef.slice(0, 12)}\`.`,
  ];
  if (task) parts.push("", "The task:", quote(task, 6000));
  if (asks.length) parts.push("", "What the user asked for since:", ...asks.map((a) => quote(a, 1500)));
  if (last) parts.push("", `${agentLabel(o.from)}'s last message:`, quote(last, 6000));
  parts.push("", "## What to do now", o.prompt?.trim() || "Check what's already done, then finish the task. Run the tests before you stop, and say what you changed.");
  return parts.join("\n");
}

/** The first message for an agent reviewing another's work, in a read-only copy of its worktree. */
export function reviewPrompt(o: { author: AgentId; baseRef: string; events: ThreadEvent[]; focus?: string }): string {
  const { task, last } = threadSummary(o.events);
  const parts = [
    `Review the changes on this branch. ${agentLabel(o.author)}, another coding agent, made them for the task below. See them with \`git diff ${o.baseRef.slice(0, 12)}\` (uncommitted work is included as the latest commit).`,
    "",
    "Don't edit any files: this is a review. You can read code and run read-only commands, such as the tests.",
    "",
    "Report, most serious first:",
    "- Bugs and wrong behaviour, including cases the change misses",
    "- Risks: security, data loss, performance",
    "- Missing or weak tests",
    "- Simpler ways to do the same thing",
    "",
    "For each point, say where (file and line) and what to change. If it all looks right, say so plainly. End with a one-line verdict: ship it, fix first, or rethink.",
  ];
  if (o.focus?.trim()) parts.push("", "The user wants you to look closely at:", quote(o.focus.trim(), 2000));
  if (task) parts.push("", "The task:", quote(task, 6000));
  if (last) parts.push("", `${agentLabel(o.author)}'s summary of its work:`, quote(last, 6000));
  return parts.join("\n");
}

/** What goes back to the original thread when you send it a review. */
export function reviewReply(o: { reviewer: AgentId; review: string }): string {
  return [
    `${agentLabel(o.reviewer)} reviewed your changes. Check each point against the code. Fix the ones that are right, and say which you disagree with and why.`,
    "",
    quote(o.review, 12000),
  ].join("\n");
}

/**
 * The reviewer's last turn: everything it wrote since the last message it was sent. A plan-mode
 * agent may put the review in its plan and follow it with a one-line note, so the last line alone
 * isn't enough.
 */
export function lastReview(events: ThreadEvent[]): string | undefined {
  const from = events.findLastIndex((e) => e.kind === "user");
  const text = events
    .slice(from + 1)
    .filter((e) => e.kind === "text" && e.text?.trim())
    .map((e) => e.text!.trim())
    .join("\n\n");
  return text || undefined;
}
