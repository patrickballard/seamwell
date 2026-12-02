import type { IncidentView } from "../triage/incident";

export type ServiceId =
  | "github"
  | "gitlab"
  | "vercel"
  | "netlify"
  | "cloudflare"
  | "render"
  | "supabase"
  | "sentry"
  | "datadog"
  | "betterstack"
  | "pagerduty"
  | "linear"
  | "stripe"
  | "lemonsqueezy"
  | "posthog"
  | "plausible"
  | "clerk"
  | "replicate"
  | "runpod"
  | "huggingface"
  | "baseten";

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
  | "posthog.views-drop"
  | "gitlab.pipeline-failed"
  | "gitlab.stale-mrs"
  | "netlify.prod-failed"
  | "netlify.preview-failed"
  | "cloudflare.prod-failed"
  | "cloudflare.preview-failed"
  | "render.deploy-failed"
  | "render.suspended"
  | "supabase.unhealthy"
  | "datadog.monitor-alert"
  | "datadog.monitor-warn"
  | "betterstack.monitor-down"
  | "betterstack.incident"
  | "pagerduty.incident"
  | "linear.urgent-issue"
  | "lemonsqueezy.past-due"
  | "lemonsqueezy.failed-payments"
  | "plausible.visitors-drop"
  | "clerk.signups-drop"
  | "replicate.failures"
  | "runpod.failures"
  | "runpod.backlog"
  | "runpod.unhealthy"
  | "runpod.low-balance"
  | "huggingface.endpoint-failed"
  | "huggingface.endpoint-stuck"
  | "huggingface.error-rate"
  | "baseten.deployment-failed"
  | "baseten.deployment-stuck"
  | "baseten.error-rate";

/** How much an item matters, on one scale across services (see lib/board/impact.ts). */
export interface Impact {
  score: number;
  /** Shown on the row, e.g. "38 users" or "$348 at risk". */
  reason: string;
  /** The raw numbers behind the score, where the service gives them. Used by postmortems. */
  users?: number;
  events?: number;
  /** Failed payments, and what they were for, formatted in their own currency (e.g. "$348"). */
  failures?: number;
  money?: string;
}

/**
 * Where in the code a problem points, so a new problem can be matched with one fixed before.
 * Sentry gives the culprit and the top in-app frame; CI gives the workflow.
 */
export interface CodeRef {
  culprit?: string;
  file?: string;
  fn?: string;
  workflow?: string;
}

/** How likely an item is to be fixable in code, 0–100, like Sentry Seer's actionability score. */
export interface Fixability {
  score: number;
  label: "likely" | "look" | "not-code";
  /** Each thing that moved the score, biggest first. */
  reasons: { text: string; delta: number }[];
}

/** A past fix thread for the same or a similar problem. */
export interface SeenBefore {
  threadId: string;
  title: string;
  /** When it was confirmed fixed, or when the thread started if it never was. */
  at: number;
  fixed: boolean;
  pr?: { number: number; url: string };
  /** How many times a similar problem has shown up since that fix, this one included. */
  comebacks: number;
  /** Why it matched, e.g. "Same top stack frame (lib/checkout.ts)". */
  why: string;
}

/** A production deploy, for incident timelines and rollback suggestions. */
export interface DeployRecord {
  id: string;
  at: number;
  /** It finished and went live. */
  ok: boolean;
  sha?: string;
  message?: string;
  /** The deploy's own URL, e.g. https://acme-web-8fk2.vercel.app. */
  url?: string;
  /** The deploy's page in the provider's dashboard. */
  href?: string;
  /** The project, site or service it belongs to. */
  project?: { id: string; name?: string; href?: string; account?: string };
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
  /** When the problem started (its first bad reading), when that's earlier than `at`. */
  since?: number;
  /** Where in the code it points, for matching similar problems. */
  where?: CodeRef;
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
  /** Added by triage: how likely this is to be fixable in code. Bad and warning items only. */
  fixability?: Fixability;
  /** Added by triage: a past fix thread for the same or a similar problem. */
  seen?: SeenBefore;
}

/**
 * Raw readings the fix verifier compares across refreshes, keyed by signal. Connectors report one
 * for everything they can see, healthy or not, so a fix can be confirmed after its item is gone.
 */
export type Reading =
  /**
   * An issue, alert or incident: when it last fired. Sentry drops resolved issues from the map; other
   * services keep recently resolved ones with `resolved: true` so a fix can be confirmed.
   */
  | { type: "issue"; lastSeen: number; resolved?: boolean }
  /**
   * CI runs, deploys or health checks, oldest first. `label` names one run for fix verification,
   * e.g. "production deploy" or "pipeline on main"; GitHub and Vercel derive theirs from the signal.
   * `live`: when a deploy started serving traffic, when the service says (Vercel's `ready`).
   */
  | { type: "runs"; runs: { ok: boolean; at: number; live?: number }[]; label?: string }
  /** Stripe: when each failure in the last 24 hours happened, and the usual failures per day. */
  | { type: "failures"; times: number[]; usualPerDay: number }
  /** PostHog: complete days, oldest first, the daily baseline before the latest day, and today so far. */
  | { type: "daily"; days: { start: number; count: number }[]; baseline: number; today: number; dayFraction: number };

export type ErrorKind = "drift" | "auth" | "rate" | "network" | "other";

/** One API request from a connector's latest run, for Inspect. Never holds request headers. */
export interface CallRecord {
  method: string;
  /** With any token-like query parameters replaced. */
  url: string;
  status?: number;
  ms: number;
  ok: boolean;
  error?: string;
  /** From the response's rate-limit headers, when it sends them. */
  rate?: { remaining: number; limit?: number; reset?: number };
  bytes?: number;
  /** The response's structure with every value removed (see lib/board/shape.ts). */
  outline?: unknown;
  /** The start of the raw response. Kept in memory only, and left out of copied reports. */
  preview?: string;
}

/** A connector's latest run, for Inspect. */
export interface RunRecord {
  service: ServiceId;
  at: number;
  ms: number;
  ok: boolean;
  error?: string;
  errorKind?: ErrorKind;
  demo: boolean;
  calls: CallRecord[];
}

export interface ServiceSnapshot {
  service: ServiceId;
  label: string;
  ok: boolean;
  error?: string;
  /** What kind of failure: a changed API response, a rejected token, a rate limit, or anything else. */
  errorKind?: ErrorKind;
  fetchedAt: number;
  /** e.g. "test mode" for a Stripe test key. */
  badge?: string;
  href?: string;
  metrics: Metric[];
  items: InboxItem[];
  readings?: Record<string, Reading>;
  /** Recent production deploys, newest first. Hosting connectors only. */
  deploys?: DeployRecord[];
  /** Set when the latest fetch was rate-limited and this is the last good data: why, and when it's from. */
  stale?: { reason: string; since: number };
}

export interface FieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  help?: string;
  default?: string;
  /** Set by Seamwell (signing in fills these), never typed or shown in the form. */
  hidden?: boolean;
}

export interface FetchResult {
  badge?: string;
  href?: string;
  metrics: Metric[];
  items: Omit<InboxItem, "service">[];
  readings?: Record<string, Reading>;
  /** Recent production deploys, newest first. Hosting connectors only. */
  deploys?: DeployRecord[];
}

export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Connector {
  id: ServiceId;
  label: string;
  /**
   * Sample data for demo mode and tests, shaped like the real API's responses. `http` answers the
   * same URLs `fetch` requests. The first five services keep theirs in fixtures.ts.
   */
  demo?: { config: Record<string, string>; http: (url: string, now: number) => unknown };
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
  /** Demo mode's sample repo, where Fix with agent can run for real. */
  demoRepo?: string;
  /** The tools chosen for the board, in order. Some may not be connected yet. */
  stack?: ServiceId[];
  /** Tools with working or failing credentials, chosen or not. */
  connected?: ServiceId[];
  snapshots: ServiceSnapshot[];
  inbox: InboxItem[];
  /** Fix threads being verified, most recent change first. Added by triage. */
  watching?: WatchRow[];
  /** Problems in several tools that started together, told as one story. Added by triage. */
  incident?: IncidentView;
}
