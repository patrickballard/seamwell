import type { ServiceId } from "./types";

/**
 * Every tool Seamwell can connect to, for the UI and anywhere a name is needed. Safe to import in
 * the browser: no credentials or API code. Brand colours come from each brand's own guidelines via
 * Simple Icons (CC0); the logos are trademarks of their owners and only identify the integration.
 */
export type Category = "code" | "deploys" | "errors" | "incidents" | "issues" | "backend" | "payments" | "analytics";

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "code", label: "Code & CI" },
  { id: "deploys", label: "Hosting & deploys" },
  { id: "errors", label: "Errors & monitoring" },
  { id: "incidents", label: "Uptime & incidents" },
  { id: "issues", label: "Issues" },
  { id: "backend", label: "Database & auth" },
  { id: "payments", label: "Payments" },
  { id: "analytics", label: "Product analytics" },
];

export interface ToolInfo {
  id: ServiceId;
  name: string;
  category: Category;
  /** One line on what Seamwell reads from it. */
  blurb: string;
  /** The brand colour, used for the logo and a faint card tint. */
  color: string;
  /** Brands whose colour is black or near-black flip to white on dark backgrounds. */
  mono?: boolean;
}

/** In catalogue order: the order the board uses until someone picks their own. */
export const TOOLS: ToolInfo[] = [
  { id: "github", name: "GitHub", category: "code", blurb: "Pull requests and Actions runs", color: "#181717", mono: true },
  { id: "gitlab", name: "GitLab", category: "code", blurb: "Merge requests and pipelines", color: "#FC6D26" },
  { id: "vercel", name: "Vercel", category: "deploys", blurb: "Production and preview deploys", color: "#000000", mono: true },
  { id: "netlify", name: "Netlify", category: "deploys", blurb: "Site deploys and failed builds", color: "#00C7B7" },
  { id: "cloudflare", name: "Cloudflare", category: "deploys", blurb: "Pages deployments", color: "#F38020" },
  { id: "render", name: "Render", category: "deploys", blurb: "Service deploys and health", color: "#000000", mono: true },
  { id: "sentry", name: "Sentry", category: "errors", blurb: "Regressions, new and escalating issues", color: "#362D59", mono: true },
  { id: "datadog", name: "Datadog", category: "errors", blurb: "Monitors that are alerting", color: "#632CA6" },
  { id: "betterstack", name: "Better Stack", category: "incidents", blurb: "Uptime monitors and incidents", color: "#000000", mono: true },
  { id: "pagerduty", name: "PagerDuty", category: "incidents", blurb: "Open incidents and who's on call", color: "#06AC38" },
  { id: "linear", name: "Linear", category: "issues", blurb: "Urgent bugs and what's in progress", color: "#5E6AD2" },
  { id: "supabase", name: "Supabase", category: "backend", blurb: "Project health and services", color: "#3FCF8E" },
  { id: "clerk", name: "Clerk", category: "backend", blurb: "Sign-ups and total users", color: "#6C47FF" },
  { id: "stripe", name: "Stripe", category: "payments", blurb: "MRR, revenue and failed payments", color: "#635BFF" },
  { id: "lemonsqueezy", name: "Lemon Squeezy", category: "payments", blurb: "Revenue, subscriptions and past-due", color: "#FFC233" },
  { id: "posthog", name: "PostHog", category: "analytics", blurb: "Active users and a key event", color: "#F54E00" },
  { id: "plausible", name: "Plausible", category: "analytics", blurb: "Visitors, pageviews and bounce rate", color: "#5850EC" },
];

export const TOOL = Object.fromEntries(TOOLS.map((t) => [t.id, t])) as Record<ServiceId, ToolInfo>;

export const toolName = (id: ServiceId) => TOOL[id]?.name ?? id;
