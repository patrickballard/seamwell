import { scanLines } from "./jsonl";
import { eventsFile } from "./store";
import type { Thread, ThreadEvent } from "./types";

/**
 * Thread search for the command palette: titles, branches and PR numbers from the thread index,
 * then the text of your messages and the agent's replies from the event logs. Logs can be large,
 * so the search is capped by results, bytes per log and bytes overall, newest threads first, and
 * only message lines are decoded.
 */
export interface SearchHit {
  threadId: string;
  title: string;
  branch: string;
  repo: string;
  archived?: boolean;
  /** What matched. */
  field: "title" | "branch" | "pr" | "message";
  /** For messages: the text around the match. */
  snippet?: string;
  /** For messages: who wrote it. */
  from?: "you" | "agent";
}

export interface SearchOptions {
  limit?: number;
  /** Most read from one log. */
  perFileBytes?: number;
  /** Most read across all logs. */
  totalBytes?: number;
  signal?: AbortSignal;
  /** Tests point this at their own files. */
  fileFor?: (id: string) => string;
}

export interface SearchResult {
  hits: SearchHit[];
  /** True when a byte cap cut the message search short, so older text may not have been searched. */
  partial: boolean;
}

export const LIMITS = { limit: 20, maxLimit: 50, perFileBytes: 2 * 1024 * 1024, totalBytes: 24 * 1024 * 1024, maxQuery: 200 };

const MESSAGE_PREFIXES = ['{"kind":"user"', '{"kind":"text"'];

export function normalise(q: string): string {
  return q.toLowerCase().replace(/\s+/g, " ").trim().slice(0, LIMITS.maxQuery);
}

/** The text around the first match, on one line. */
export function snippet(text: string, term: string, width = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(term);
  if (at < 0) return flat.slice(0, width);
  const start = Math.max(0, at - Math.floor((width - term.length) / 3));
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

const base = (t: Thread) => ({ threadId: t.id, title: t.title, branch: t.branch, repo: t.repoPath, ...(t.archived ? { archived: true } : {}) });

export function searchThreads(query: string, threads: Thread[], opts: SearchOptions = {}): SearchResult {
  const q = normalise(query);
  const limit = Math.max(1, Math.min(LIMITS.maxLimit, Math.floor(opts.limit ?? LIMITS.limit)));
  if (!q) return { hits: [], partial: false };
  const words = q.split(" ");
  const has = (s: string | undefined) => {
    const l = (s ?? "").toLowerCase();
    return words.every((w) => l.includes(w));
  };

  const ordered = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const hits: SearchHit[] = [];
  const found = new Set<string>();
  const push = (h: SearchHit) => {
    if (found.has(h.threadId) || hits.length >= limit) return;
    found.add(h.threadId);
    hits.push(h);
  };

  // The index first: cheap, and the strongest matches.
  const pr = /^(?:#|pr\s*#?)?(\d{1,7})$/.exec(q);
  for (const t of ordered) if (pr && t.pr?.number === Number(pr[1])) push({ ...base(t), field: "pr" });
  for (const t of ordered) if (has(t.title)) push({ ...base(t), field: "title" });
  for (const t of ordered) if (has(t.branch)) push({ ...base(t), field: "branch" });

  // Then message text, newest threads first, within the byte budget.
  // Raw lines are JSON, so a word with quotes or backslashes can't be pre-checked on them.
  const rawCheck = words.every((w) => !/["\\]/.test(w) && !/[^\x20-\x7e]/.test(w));
  const fileFor = opts.fileFor ?? eventsFile;
  let budget = opts.totalBytes ?? LIMITS.totalBytes;
  let partial = false;
  for (const t of ordered) {
    if (hits.length >= limit) break;
    if (found.has(t.id)) continue;
    if (opts.signal?.aborted || budget <= 0) {
      partial = true;
      break;
    }
    const r = scanLines(
      fileFor(t.id),
      (line) => {
        if (rawCheck) {
          const l = line.toLowerCase();
          if (!words.every((w) => l.includes(w))) return;
        }
        let ev: ThreadEvent;
        try {
          ev = JSON.parse(line) as ThreadEvent;
        } catch {
          return;
        }
        if (!ev.text || !has(ev.text)) return;
        push({ ...base(t), field: "message", snippet: snippet(ev.text, words[0]), from: ev.kind === "user" ? "you" : "agent" });
        return false;
      },
      { prefixes: MESSAGE_PREFIXES, maxBytes: Math.min(budget, opts.perFileBytes ?? LIMITS.perFileBytes), signal: opts.signal },
    );
    budget -= r.bytes;
    // Stopped by a cap rather than by finding a match.
    if (r.stopped && !found.has(t.id)) partial = true;
  }
  return { hits, partial };
}
