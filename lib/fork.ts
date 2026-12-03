import { caps } from "./agent-info";
import type { Thread, ThreadEvent } from "./types";

/**
 * Forking a thread: a new thread that starts from the parent's current files, on its own branch
 * and worktree. Claude Code carries the conversation over with `--resume <session> --fork-session`.
 * Other agents start fresh, so the first message carries the parent's task and last summary.
 */

/** sw/<first four words of the title>-<id>, like new threads. */
export function forkBranch(title: string, id: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .join("-")
      .slice(0, 40) || "fork";
  return `sw/${slug}-${id}`;
}

/** True when the fork can continue the parent's own conversation. */
export function canResume(parent: Pick<Thread, "agent" | "sessionId">): boolean {
  return caps(parent.agent).forkSession && !!parent.sessionId;
}

/** The fork's first message: yours as is when the session carries over, else with the parent's task and last summary ahead of it. */
export function forkPrompt(parent: Pick<Thread, "agent" | "sessionId" | "title">, events: ThreadEvent[], prompt: string): string {
  if (canResume(parent)) return prompt;
  const summary = [...events].reverse().find((e) => e.kind === "text" && e.text?.trim())?.text?.trim();
  const task = events.find((e) => e.kind === "user")?.text?.trim();
  const quote = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s).split("\n").map((l) => `> ${l}`).join("\n");
  const parts = [`This continues another thread, "${parent.title}". This worktree already has that thread's changes.`];
  if (task) parts.push("", "Its task was:", quote(task, 4000));
  if (summary) parts.push("", "Its agent's last message was:", quote(summary, 6000));
  parts.push("", "## What to do now", prompt);
  return parts.join("\n");
}
