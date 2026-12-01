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
}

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

export interface BoardData {
  demo: boolean;
  snapshots: ServiceSnapshot[];
  inbox: InboxItem[];
}
