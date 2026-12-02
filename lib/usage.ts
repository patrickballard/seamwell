// Shared with the browser, so no Node imports here. Reading the logs lives in usage-store.ts.

/** Tokens one agent turn used, as the agent reported them. */
export interface Tokens {
  /** Everything sent to the model, cached input included. */
  input: number;
  output: number;
  /** The part of `input` read from the prompt cache. */
  cached?: number;
}

/** One finished agent turn, read from a thread's event log. */
export interface Turn {
  threadId: string;
  ts: number;
  agent: string;
  model?: string;
  /** API-equivalent cost in USD, when the agent reports it (Claude Code does, Codex doesn't). */
  costUsd?: number;
  tokens?: Tokens;
}

export interface UsageThread {
  id: string;
  title: string;
  agent: string;
  archived?: boolean;
}

export interface Bucket {
  costUsd: number;
  tokens: number;
  turns: number;
  /** Turns whose agent reported no cost. */
  unpriced: number;
}

export interface UsageReport {
  /** Oldest first, one per local calendar day, including today. */
  days: (Bucket & { date: string })[];
  /** The window shown, in days. */
  window: number;
  totals: Bucket;
  allTime: Bucket;
  byModel: (Bucket & { agent: string; model: string })[];
  byThread: (Bucket & { id: string; title: string; agent: string; archived?: boolean })[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Claude Code's `result.usage`. Input includes cache writes and reads, which Claude bills separately. */
export function claudeTokens(u: any): Tokens | undefined {
  if (!u || typeof u !== "object") return undefined;
  const cached = n(u.cache_read_input_tokens);
  const input = n(u.input_tokens) + n(u.cache_creation_input_tokens) + cached;
  const output = n(u.output_tokens);
  return input || output ? { input, output, ...(cached ? { cached } : {}) } : undefined;
}

/** The model that did most of a Claude Code turn, from `result.modelUsage` (keyed by model id). */
export function claudeModel(mu: any): string | undefined {
  if (!mu || typeof mu !== "object") return undefined;
  let best: string | undefined;
  let top = -1;
  for (const [id, v] of Object.entries(mu)) {
    const w = n((v as any)?.costUSD) || n((v as any)?.outputTokens);
    if (w > top) {
      top = w;
      best = id;
    }
  }
  return best;
}

/** Codex's `turn.completed.usage`. OpenAI counts cached input inside input_tokens. */
export function codexTokens(u: any): Tokens | undefined {
  if (!u || typeof u !== "object") return undefined;
  const input = n(u.input_tokens);
  const output = n(u.output_tokens);
  const cached = n(u.cached_input_tokens);
  return input || output ? { input, output, ...(cached ? { cached } : {}) } : undefined;
}

/** "Claude Code started · claude-sonnet-4-5": the model named when a session starts. */
export function modelFromStatus(text: string | undefined): string | undefined {
  const m = /\bstarted · (\S+)\s*$/.exec(text ?? "");
  return m?.[1];
}

export const totalTokens = (t?: Tokens) => (t ? t.input + t.output : 0);

const empty = (): Bucket => ({ costUsd: 0, tokens: 0, turns: 0, unpriced: 0 });

function add(b: Bucket, t: Turn) {
  b.turns++;
  b.tokens += totalTokens(t.tokens);
  if (typeof t.costUsd === "number") b.costUsd += t.costUsd;
  else b.unpriced++;
}

/** Local calendar day, YYYY-MM-DD. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Totals by day, by agent and model, and the threads that cost the most, over the last `window` days. */
export function aggregate(turns: Turn[], threads: UsageThread[], now = Date.now(), window = 30): UsageReport {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (window - 1));
  const from = start.getTime();

  const days = new Map<string, Bucket & { date: string }>();
  for (let i = 0; i < window; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i);
    const date = dayKey(d.getTime());
    days.set(date, { date, ...empty() });
  }

  const totals = empty();
  const allTime = empty();
  const models = new Map<string, Bucket & { agent: string; model: string }>();
  const byThread = new Map<string, Bucket>();
  for (const t of turns) {
    add(allTime, t);
    if (t.ts < from || t.ts > now) continue;
    add(totals, t);
    const day = days.get(dayKey(t.ts));
    if (day) add(day, t);
    const model = t.model ?? "";
    const mk = `${t.agent}\u0000${model}`;
    if (!models.has(mk)) models.set(mk, { agent: t.agent, model, ...empty() });
    add(models.get(mk)!, t);
    if (!byThread.has(t.threadId)) byThread.set(t.threadId, empty());
    add(byThread.get(t.threadId)!, t);
  }

  const info = new Map(threads.map((t) => [t.id, t]));
  const weight = (b: Bucket) => b.costUsd * 1e9 + b.tokens;
  return {
    days: [...days.values()],
    window,
    totals,
    allTime,
    byModel: [...models.values()].sort((a, b) => weight(b) - weight(a)),
    byThread: [...byThread.entries()]
      .map(([id, b]) => ({ id, title: info.get(id)?.title ?? id, agent: info.get(id)?.agent ?? "", archived: info.get(id)?.archived, ...b }))
      .sort((a, b) => weight(b) - weight(a))
      .slice(0, 10),
  };
}
