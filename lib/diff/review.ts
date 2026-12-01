// Draft review comments on a thread's diff, and the follow-up message they become.

import type { Anchor } from "./patch";

export interface ReviewComment extends Anchor {
  path: string;
  /** The diff line commented on, without its +/-/space prefix. */
  quote: string;
  body: string;
}

/** Stable id for a comment's position. The path goes last so it can contain any character. */
export function commentKey(c: Anchor & { path: string }): string {
  return `${c.side}:${c.line}:${c.path}`;
}

/** "path:line" for added and context lines; deleted lines are numbered in the old file and say so. */
export function locationLabel(c: Anchor & { path: string }): string {
  return c.side === "old" ? `${c.path}:${c.line} (deleted line; old-file line number)` : `${c.path}:${c.line}`;
}

export function sortComments(comments: ReviewComment[]): ReviewComment[] {
  return [...comments].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || (a.side === "old" ? -1 : 1)));
}

/** One follow-up message carrying every comment: location, the quoted line, then the comment. */
export function composeReview(comments: ReviewComment[]): string {
  const list = sortComments(comments.filter((c) => c.body.trim()));
  if (!list.length) return "";
  const n = list.length;
  const parts = list.map((c, i) => {
    const body = c.body
      .trim()
      .split("\n")
      .map((l) => (l ? `   ${l}` : ""))
      .join("\n");
    return `${i + 1}. ${locationLabel(c)}\n   > ${c.quote.trimEnd() || "(blank line)"}\n${body}`;
  });
  return `I reviewed your changes and left ${n} comment${n === 1 ? "" : "s"}. Please address ${n === 1 ? "it" : "each one"}:\n\n${parts.join("\n\n")}`;
}
