import fs from "node:fs";
import { scanLines } from "./jsonl";
import { allThreads, eventsFile } from "./store";
import type { Thread, ThreadEvent } from "./types";
import { aggregate, modelFromStatus, type Turn, type UsageReport } from "./usage";

/**
 * Turns read from each thread's event log. Logs only grow, so each one is read once and then only
 * from where the last read stopped. Only result lines and session-start lines are decoded.
 */
interface Entry {
  end: number;
  turns: Turn[];
  /** The model the session last said it was using, for turns that don't name one. */
  model?: string;
}

const g = globalThis as unknown as { __swUsage?: Map<string, Entry> };
const cache = (g.__swUsage ??= new Map());

const PREFIXES = ['{"kind":"result"', '{"kind":"status"'];

export function turnsFor(t: Pick<Thread, "id" | "agent">, file = eventsFile(t.id)): Turn[] {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    cache.delete(file);
    return [];
  }
  let entry = cache.get(file);
  // A log that shrank was replaced: start over.
  if (!entry || size < entry.end) entry = { end: 0, turns: [] };
  if (size > entry.end) {
    const e = entry;
    const { end } = scanLines(
      file,
      (line) => {
        let ev: ThreadEvent;
        try {
          ev = JSON.parse(line) as ThreadEvent;
        } catch {
          return;
        }
        if (ev.kind === "status") {
          e.model = modelFromStatus(ev.text) ?? e.model;
          return;
        }
        if (ev.kind !== "result") return;
        e.turns.push({
          threadId: t.id,
          ts: ev.ts,
          agent: t.agent,
          model: ev.model ?? e.model,
          costUsd: typeof ev.costUsd === "number" ? ev.costUsd : undefined,
          tokens: ev.tokens,
        });
      },
      { start: e.end, prefixes: PREFIXES },
    );
    e.end = end;
    entry = e;
  }
  cache.set(file, entry);
  return entry.turns;
}

export function usageReport(now = Date.now(), window = 30): UsageReport {
  const threads = allThreads();
  const turns = threads.flatMap((t) => turnsFor(t));
  return aggregate(
    turns,
    threads.map((t) => ({ id: t.id, title: t.title, agent: t.agent, archived: t.archived })),
    now,
    window,
  );
}

/** Tests: forget what was read. */
export function clearUsageCacheForTests() {
  cache.clear();
}
