export type ServiceId = "github" | "vercel" | "sentry" | "stripe" | "posthog";

/** Semantic state, shown as a stripe or dot. Separate from the accent colour. */
export type Tone = "ok" | "warn" | "bad" | "info" | "neutral";

export interface Metric {
  id: string;
  label: string;
  value: string;
  sub?: string;
  tone?: Tone;
  /** Oldest first. Drawn as a sparkline. */
  series?: number[];
  href?: string;
}

/** What sort of problem an inbox item is. Drives drafting and fix verification. */
export type ItemKind =
  | "github.ci-failed"
  | "github.stale-prs"
  | "vercel.prod-failed"
  | "vercel.preview-failed"
  | "vercel.live"
  | "sentry.regressed"
  | "sentry.escalating"
  | "sentry.new"
  | "sentry.fatal"
  | "stripe.failed-payments"
  | "posthog.key-drop"
  | "posthog.views-drop";

/** How much an item matters, on one scale across services (see lib/board/impact.ts). */
export interface Impact {
  score: number;
  /** Shown on the row, e.g. "38 users" or "$348 at risk". */
  reason: string;
}

export type FixState = "open" | "watching" | "fixed" | "still";

/** Something that may need attention. Phase 3 turns these into agent threads. */
export interface InboxItem {
  id: string;
  service: ServiceId;
  tone: Tone;
  title: string;
  detail?: string;
  at: number;
  href?: string;
  /** Join keys for correlating across services later. */
  refs?: { sha?: string; branch?: string };
  kind?: ItemKind;
  /**
   * The same underlying problem across refreshes, e.g. "sentry:9001" or "vercel:production",
   * even when the item id changes. Fix threads are matched and verified by it.
   */
  signal?: string;
  impact?: Impact;
  /** Added by triage: a context pack is being built, or is ready, for this item. */
  draft?: "drafting" | "ready" | "failed";
  /** Added by triage: the latest fix thread for this signal and where it stands. */
  fix?: { threadId: string; title: string; state: FixState; reason?: string };
}

/**
 * Raw readings the fix verifier compares across refreshes, keyed by signal. Connectors report one
 * for everything they can see, healthy or not, so a fix can be confirmed after its item is gone.
 */
export type Reading =
  /** Sentry: when the issue last had an event. Absent from the map once it's resolved. */
  | { type: "issue"; lastSeen: number }
  /** CI runs or deploys, oldest first. */
  | { type: "runs"; runs: { ok: boolean; at: number }[] }
  /** Stripe: when each failure in the last 24 hours happened, and the usual failures per day. */
  | { type: "failures"; times: number[]; usualPerDay: number }
  /** PostHog: complete days, oldest first, the daily baseline before the latest day, and today so far. */
  | { type: "daily"; days: { start: number; count: number }[]; baseline: number; today: number; dayFraction: number };

export interface ServiceSnapshot {
  service: ServiceId;
  label: string;
  ok: boolean;
  error?: string;
  fetchedAt: number;
  /** e.g. "test mode" for a Stripe test key. */
  badge?: string;
  href?: string;
  metrics: Metric[];
  items: InboxItem[];
  readings?: Record<string, Reading>;
}

export interface FieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  help?: string;
  default?: string;
}

export interface FetchResult {
  badge?: string;
  href?: string;
  metrics: Metric[];
  items: Omit<InboxItem, "service">[];
  readings?: Record<string, Reading>;
}

export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Connector {
  id: ServiceId;
  label: string;
  /** What token to create and which read-only scopes it needs. */
  setup: string;
  docsUrl: string;
  fields: FieldSpec[];
  fetch(cfg: Record<string, string>, http: Http, now: number): Promise<FetchResult>;
}

/** What the browser sees for a connection. Secrets are masked and never sent back. */
export interface ConnectionView {
  id: ServiceId;
  label: string;
  setup: string;
  docsUrl: string;
  fields: FieldSpec[];
  configured: boolean;
  values: Record<string, string>;
}

/** A fix thread whose result Seamwell is checking. */
export interface WatchRow {
  threadId: string;
  title: string;
  service: ServiceId;
  state: Exclude<FixState, "open">;
  reason: string;
  changedAt: number;
}

export interface BoardData {
  demo: boolean;
  snapshots: ServiceSnapshot[];
  inbox: InboxItem[];
  /** Fix threads being verified, most recent change first. Added by triage. */
  watching?: WatchRow[];
}
