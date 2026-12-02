import type { Fixability, InboxItem, ItemKind } from "../board/types";
import { DAY, HOUR } from "../board/util";
import { correlate, suspectCommit } from "../fix/context";
import { normFile } from "./similar";

/**
 * Fixability: how likely a bad or warning item is to be fixed by a code change, 0–100, with the
 * reasons. Like Sentry Seer's actionability score, but built only from what the board already knows.
 *
 * Starts at BASE, then:
 * - up when there's a suspect commit, the stack trace's in-app frames map to files in the repo,
 *   CI reproduces it, it started recently, or it's a regression after a deploy
 * - down when it's an infrastructure or quota problem (GPU balance, rate limits, a third-party
 *   outage), there are no stack frames to start from, or only analytics show it
 *
 * Evidence borrowed from other problems that started at the same time (a related error's stack
 * trace, a commit another alert points at) counts for about half, and not at all for problems that
 * already look like infrastructure: a queue backing up during an outage isn't fixed by its commit.
 *
 * It sorts ties within a tone, and drafting only prepares items that score DRAFT_MIN or more.
 */

export const BASE = 40;
export const DRAFT_MIN = 50;

export const WEIGHTS = {
  /** The item names its own commit. */
  suspect: 15,
  /** Problems that started with it point at a commit. */
  relatedSuspect: 8,
  framesInRepo: 20,
  /** In-app frames, but no repo to check them against. */
  frames: 10,
  /** In-app frames that don't exist in the repo: probably a dependency or another service. */
  framesElsewhere: -5,
  /** A related error's frames. */
  relatedFramesInRepo: 8,
  relatedFrames: 4,
  ci: 15,
  /** CI is failing on a commit that was only linked by timing. */
  relatedCi: 5,
  recent: 5,
  old: -5,
  regression: 10,
  quota: -35,
  infra: -25,
  outage: -20,
  capacity: -15,
  /** Failures inside a GPU or model provider: often the model or the provider, not your code. */
  model: -15,
  noFrames: -10,
  analyticsOnly: -25,
} as const;

/** Kinds that are a failing build or test run: the failure reproduces every time it runs. */
const BUILDS: ReadonlySet<ItemKind> = new Set<ItemKind>([
  "github.ci-failed",
  "gitlab.pipeline-failed",
  "vercel.prod-failed",
  "vercel.preview-failed",
  "netlify.prod-failed",
  "netlify.preview-failed",
  "cloudflare.prod-failed",
  "cloudflare.preview-failed",
  "render.deploy-failed",
  "baseten.deployment-failed",
]);

/** Money or capacity running out: a billing page fixes these, not a commit. */
const QUOTA: ReadonlySet<ItemKind> = new Set<ItemKind>(["runpod.low-balance"]);

/** Hosts and machines in a bad state. Sometimes code, usually not. */
const INFRA: ReadonlySet<ItemKind> = new Set<ItemKind>([
  "runpod.backlog",
  "runpod.unhealthy",
  "huggingface.endpoint-stuck",
  "huggingface.endpoint-failed",
  "baseten.deployment-stuck",
  "supabase.unhealthy",
  "render.suspended",
]);

const MODEL: ReadonlySet<ItemKind> = new Set<ItemKind>(["replicate.failures", "runpod.failures", "huggingface.error-rate", "baseten.error-rate"]);

const ANALYTICS: ReadonlySet<string> = new Set(["posthog", "plausible", "clerk"]);

/** Rate limits, quotas and other people's outages, as they read in titles and error messages. */
const OUTAGE = /rate.?limit|too many requests|\b429\b|quota|insufficient (funds|balance|credit)|out of credits|\boutage\b|service unavailable|\b503\b|bad gateway|\b502\b|status page/i;
/** Resources running hot. */
const CAPACITY = /\b(cpu|memory|disk|connections|capacity|queued|backlog|saturat\w*)\b/i;

const isCi = (i: InboxItem) => !!i.kind && BUILDS.has(i.kind);
const urgent = (i: InboxItem) => i.tone === "bad" || i.tone === "warn";

export interface FixabilityInput {
  item: InboxItem;
  /** Other inbox items, for related signals and the suspect commit. */
  inbox: InboxItem[];
  now: number;
  /** Whether a file exists in the repo the fix would run in; undefined when there's no repo to check. */
  inRepo?: (file: string) => boolean | undefined;
}

export function label(score: number): Fixability["label"] {
  return score >= 65 ? "likely" : score >= 40 ? "look" : "not-code";
}

export function scoreFixability({ item, inbox, now, inRepo }: FixabilityInput): Fixability {
  const reasons: Fixability["reasons"] = [];
  const add = (delta: number, text: string) => reasons.push({ delta, text });
  const related = correlate(item, inbox);
  const relatedUrgent = related.filter(urgent);
  const text = `${item.title} ${item.detail ?? ""}`;

  // What kind of problem it is, first: infrastructure doesn't borrow evidence from its neighbours.
  let notCode = true;
  if (item.kind && QUOTA.has(item.kind)) add(WEIGHTS.quota, "It's a balance or quota problem");
  else if (item.kind && INFRA.has(item.kind)) add(WEIGHTS.infra, "It looks like an infrastructure problem");
  else if (OUTAGE.test(text)) add(WEIGHTS.outage, "It reads like a rate limit, quota or outage");
  else if (CAPACITY.test(text) && !isCi(item)) add(WEIGHTS.capacity, "It looks like a capacity problem");
  else if (item.kind && MODEL.has(item.kind)) add(WEIGHTS.model, "Model and GPU failures are often outside your code");
  else notCode = false;
  const borrow = !notCode;

  // The suspect commit: the item's own, or one a related failure points at.
  const suspect = suspectCommit(item, related);
  const ownSha = !!item.refs?.sha && suspect?.sha === item.refs.sha;
  if (suspect && ownSha) add(WEIGHTS.suspect, `There's a suspect commit (${suspect.sha.slice(0, 7)})`);
  else if (suspect && borrow) add(WEIGHTS.relatedSuspect, `Problems that started with it point at commit ${suspect.sha.slice(0, 7)}`);

  // Stack frames: the item's own, else a related Sentry error's (the context pack pulls that in too).
  const own = normFile(item.where?.file);
  const other = own || !borrow ? undefined : relatedUrgent.find((r) => r.service === "sentry" && normFile(r.where?.file));
  if (own) {
    const found = inRepo?.(own);
    if (found === true) add(WEIGHTS.framesInRepo, `The stack trace points at ${own}, which is in your repo`);
    else if (found === false) add(WEIGHTS.framesElsewhere, `The stack trace points at ${own}, which isn't in your repo`);
    else add(WEIGHTS.frames, `The stack trace points at ${own}`);
  } else if (other) {
    const file = normFile(other.where?.file)!;
    const found = inRepo?.(file);
    if (found === true) add(WEIGHTS.relatedFramesInRepo, `A related error's stack trace points at ${file}, in your repo`);
    else if (found !== false) add(WEIGHTS.relatedFrames, `A related error's stack trace points at ${file}`);
  } else if (!isCi(item)) {
    add(WEIGHTS.noFrames, "No stack frames to start from");
  }

  // CI: the item is a failing build, or CI fails on the same commit.
  if (isCi(item)) add(WEIGHTS.ci, item.kind!.startsWith("github") || item.kind!.startsWith("gitlab") ? "CI reproduces it" : "The build fails the same way each time");
  else if (suspect && related.some((r) => isCi(r) && r.refs?.sha === suspect.sha)) {
    if (ownSha) add(WEIGHTS.ci, "CI fails on the same commit");
    else if (borrow) add(WEIGHTS.relatedCi, "CI is failing on that commit too");
  }

  const started = item.since ?? item.at;
  if (now - started <= 6 * HOUR) add(WEIGHTS.recent, "It started in the last 6 hours");
  else if (now - started > 3 * DAY) add(WEIGHTS.old, "It's been going on for days");

  // A production deploy went out in the day before it started.
  const deployBefore = inbox.find((r) => r.kind?.endsWith(".live") && r.at <= started && started - r.at <= DAY);
  if (item.kind === "sentry.regressed") add(WEIGHTS.regression, "It's a regression");
  else if (deployBefore && !notCode) add(WEIGHTS.regression, "It started after a production deploy");

  if (ANALYTICS.has(item.service) && !relatedUrgent.some((r) => !ANALYTICS.has(r.service) && !r.kind?.endsWith(".live"))) {
    add(WEIGHTS.analyticsOnly, "Only analytics show it");
  }

  const raw = BASE + reasons.reduce((s, r) => s + r.delta, 0);
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  reasons.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { score, label: label(score), reasons };
}
