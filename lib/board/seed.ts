/**
 * Plants known problems in test accounts so the live checks can confirm Seamwell finds them
 * (docs/live-checks.md). Each seeder needs a write credential for a test account only, separate from
 * the read-only token the live check itself uses. Stripe refuses anything but a test-mode key.
 */
import { randomBytes } from "node:crypto";

export interface SeedRequest {
  what: string;
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body?: string;
  /** Statuses that mean it worked. A declined Stripe payment answers 402, which is the point. */
  okStatus?: number[];
}

export interface Seeder {
  id: "github" | "vercel" | "sentry" | "stripe" | "posthog";
  /** The environment variable holding its settings. */
  env: string;
  requests(raw: string, now: number): SeedRequest[];
}

/** Settings are JSON, except where a single value (a DSN, a hook URL) is all that's needed. */
function json<T>(raw: string, name: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`${name} should be JSON.`);
  }
}

export function parseDsn(dsn: string) {
  const u = new URL(dsn);
  const project = u.pathname.replace(/^\/+|\/+$/g, "");
  if (!u.username || !project) throw new Error("That doesn't look like a Sentry DSN (https://key@o1.ingest.sentry.io/123).");
  return { key: u.username, origin: `${u.protocol}//${u.host}`, project };
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const SEEDERS: Seeder[] = [
  {
    id: "github",
    env: "SEAMWELL_SEED_GITHUB",
    // { "repo": "owner/seamwell-canary", "token": "…", "workflow": "fail.yml", "ref": "main" }
    requests(raw) {
      const c = json<{ repo: string; token: string; workflow?: string; ref?: string }>(raw, "SEAMWELL_SEED_GITHUB");
      return [
        {
          what: "Run the canary repository's failing workflow",
          method: "POST",
          url: `https://api.github.com/repos/${c.repo}/actions/workflows/${encodeURIComponent(c.workflow ?? "fail.yml")}/dispatches`,
          headers: { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
          body: JSON.stringify({ ref: c.ref ?? "main" }),
          okStatus: [204],
        },
      ];
    },
  },
  {
    id: "vercel",
    env: "SEAMWELL_SEED_VERCEL_HOOK",
    // A deploy hook URL for the canary project, whose build always fails.
    requests(raw) {
      const u = new URL(raw.trim());
      if (u.host !== "api.vercel.com") throw new Error("SEAMWELL_SEED_VERCEL_HOOK should be a Vercel deploy hook URL.");
      return [{ what: "Start a build of the canary project, which fails on purpose", method: "POST", url: u.toString(), headers: {} }];
    },
  },
  {
    id: "sentry",
    env: "SEAMWELL_SEED_SENTRY_DSN",
    requests(raw, now) {
      const d = parseDsn(raw.trim());
      const id = randomBytes(16).toString("hex");
      const at = new Date(now).toISOString();
      // Fatal, with a fixed message, so every run lands on the same issue and it stays in the inbox.
      const event = {
        event_id: id,
        timestamp: now / 1000,
        platform: "javascript",
        level: "fatal",
        logger: "seamwell-live-check",
        environment: "live-check",
        exception: { values: [{ type: "TypeError", value: "Seamwell live check: Cannot read properties of undefined (reading 'priceId')" }] },
        tags: { seamwell: "live-check" },
      };
      return [
        {
          what: "Send a fatal error event",
          method: "POST",
          url: `${d.origin}/api/${d.project}/envelope/`,
          headers: {
            "Content-Type": "application/x-sentry-envelope",
            "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${d.key}, sentry_client=seamwell-live-check/1.0`,
          },
          body: [JSON.stringify({ event_id: id, sent_at: at }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n"),
        },
      ];
    },
  },
  {
    id: "stripe",
    env: "SEAMWELL_SEED_STRIPE_KEY",
    // A test-mode secret key. Three declined card payments: Stripe's test card that always declines.
    requests(raw) {
      const key = raw.trim();
      if (!/^(sk|rk)_test_/.test(key)) throw new Error("SEAMWELL_SEED_STRIPE_KEY must be a test-mode key (sk_test_…). Live keys are refused.");
      return [1, 2, 3].map((n) => ({
        what: `Declined test payment ${n} of 3`,
        method: "POST" as const,
        url: "https://api.stripe.com/v1/payment_intents",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: form({
          amount: String(1900 + n * 100),
          currency: "usd",
          confirm: "true",
          payment_method: "pm_card_chargeDeclined",
          "payment_method_types[0]": "card",
          description: "Seamwell live check",
        }),
        okStatus: [200, 402],
      }));
    },
  },
  {
    id: "posthog",
    env: "SEAMWELL_SEED_POSTHOG",
    // { "key": "phc_…", "host": "https://us.i.posthog.com", "keyEvent": "signed_up" }
    requests(raw, now) {
      const c = json<{ key: string; host?: string; keyEvent?: string }>(raw, "SEAMWELL_SEED_POSTHOG");
      if (!c.key?.startsWith("phc_")) throw new Error("SEAMWELL_SEED_POSTHOG key should be the project API key (phc_…).");
      const at = new Date(now).toISOString();
      const ev = (event: string, i: number) => ({ event, distinct_id: `seamwell-live-check-${i}`, timestamp: at, properties: { $current_url: "https://live-check.invalid/", seamwell: "live-check" } });
      const batch = [ev("$pageview", 1), ev("$pageview", 2), ...(c.keyEvent ? [ev(c.keyEvent, 1)] : [])];
      return [
        {
          what: `Send ${batch.length} events`,
          method: "POST",
          url: `${(c.host ?? "https://us.i.posthog.com").replace(/\/+$/, "")}/batch/`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ api_key: c.key, batch }),
        },
      ];
    },
  },
];
