/**
 * Live checks: run connectors against real accounts and say whether they still work. Used by
 * scripts/live-check.ts nightly in CI (docs/live-checks.md). Everything here is pure so it can be
 * unit tested; the script does the I/O.
 */
import type { ItemKind, RunRecord, ServiceId, ServiceSnapshot } from "./types";

export type CheckStatus = "pass" | "fail" | "skip";

export interface CheckResult {
  service: ServiceId;
  name: string;
  status: CheckStatus;
  /** One line per problem, or why it was skipped. */
  problems: string[];
  /** Not failures, but worth knowing: rate limits running low, new fields in a response. */
  notes: string[];
  ms?: number;
  calls?: number;
}

/**
 * What the seeded test accounts should show (scripts/live-seed.ts plants these problems). Only
 * checked when the run was seeded; otherwise a tool passes by working and returning numbers.
 */
export const SEEDED: Partial<Record<ServiceId, { kinds: ItemKind[]; describe: string }>> = {
  github: { kinds: ["github.ci-failed"], describe: "the canary repository's failing workflow" },
  vercel: { kinds: ["vercel.prod-failed", "vercel.preview-failed"], describe: "the canary project's failing build" },
  sentry: { kinds: ["sentry.fatal", "sentry.new", "sentry.regressed", "sentry.escalating"], describe: "the seeded fatal error" },
  stripe: { kinds: ["stripe.failed-payments"], describe: "the seeded declined payments" },
};

/** Field paths in `before` that are missing or a different type in `after`, and paths that are new. */
export function compareOutlines(before: unknown, after: unknown, path = ""): { removed: string[]; added: string[] } {
  const out = { removed: [] as string[], added: [] as string[] };
  const at = (k: string) => (path ? `${path}.${k}` : k);
  if (Array.isArray(before) && Array.isArray(after)) {
    // ["N ×", itemOutline]: compare the items. An empty list today says nothing about its items.
    if (before.length === 2 && after.length === 2) {
      const r = compareOutlines(before[1], after[1], `${path}[]`);
      out.removed.push(...r.removed);
      out.added.push(...r.added);
    }
    return out;
  }
  if (isObj(before) && isObj(after)) {
    for (const k of Object.keys(before)) {
      if (k === "…") continue;
      if (!(k in after)) out.removed.push(at(k));
      else {
        const r = compareOutlines(before[k], after[k], at(k));
        out.removed.push(...r.removed);
        out.added.push(...r.added);
      }
    }
    for (const k of Object.keys(after)) if (k !== "…" && !(k in before)) out.added.push(at(k));
    return out;
  }
  // A field that's sometimes null isn't a change; an empty list isn't either.
  if (before === "null" || after === "null" || (Array.isArray(after) && !after.length) || (Array.isArray(before) && !before.length)) return out;
  if (typeof before === "string" && typeof after === "string" && before !== after && !(isDateish(before) && isDateish(after))) {
    out.removed.push(`${path || "response"} (was ${before}, now ${after})`);
  } else if (isObj(before) !== isObj(after) || Array.isArray(before) !== Array.isArray(after)) {
    out.removed.push(`${path || "response"} (changed kind)`);
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// A date-like string field reads as "date" or "string" depending on its value.
const isDateish = (s: string) => s === "date" || s === "string";

/** The request's path with ids and names swapped for placeholders, so baselines survive new runs. */
export function endpointKey(method: string, url: string) {
  try {
    const u = new URL(url);
    const p = u.pathname
      .split("/")
      .map((s) => (/^\d{3,}$/.test(s) || /^[0-9a-f-]{16,}$/i.test(s) ? ":id" : s))
      .join("/");
    return `${method} ${u.host}${p}`;
  } catch {
    return `${method} ${url}`;
  }
}

/** Judges one tool's live run. `baseline` maps endpointKey to the response outline last recorded. */
export function judge(
  name: string,
  snap: ServiceSnapshot,
  run: RunRecord,
  opts: { seeded: boolean; baseline?: Record<string, unknown> },
): CheckResult {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!snap.ok) problems.push(`${snap.errorKind === "drift" ? "Response changed: " : ""}${snap.error}`);
  if (snap.ok && !snap.metrics.length) problems.push("Worked but returned no numbers.");
  for (const c of run.calls) {
    if (!c.ok) continue;
    if (c.rate?.limit && c.rate.remaining / c.rate.limit < 0.1) notes.push(`${c.rate.remaining} of ${c.rate.limit} requests left on ${endpointKey(c.method, c.url)}.`);
    const before = opts.baseline?.[endpointKey(c.method, c.url)];
    if (before !== undefined && c.outline !== undefined) {
      const d = compareOutlines(before, c.outline);
      if (d.removed.length) problems.push(`${endpointKey(c.method, c.url)} no longer has: ${d.removed.slice(0, 6).join(", ")}${d.removed.length > 6 ? "…" : ""}`);
      if (d.added.length) notes.push(`${endpointKey(c.method, c.url)} has new fields: ${d.added.slice(0, 6).join(", ")}${d.added.length > 6 ? "…" : ""}`);
    }
  }
  const seed = SEEDED[snap.service];
  if (opts.seeded && seed && snap.ok && !snap.items.some((i) => i.kind && seed.kinds.includes(i.kind))) {
    problems.push(`Didn't find ${seed.describe} in the inbox.`);
  }
  return { service: snap.service, name, status: problems.length ? "fail" : "pass", problems, notes, ms: run.ms, calls: run.calls.length };
}

/** Outlines from a run, keyed by endpoint, for saving as the next baseline. */
export function outlinesOf(run: RunRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of run.calls) if (c.ok && c.outline !== undefined) out[endpointKey(c.method, c.url)] = c.outline;
  return out;
}

export function summary(results: CheckResult[], seeded: boolean) {
  const icon = { pass: "✅", fail: "❌", skip: "➖" };
  const ran = results.filter((r) => r.status !== "skip");
  const failed = results.filter((r) => r.status === "fail");
  const lines = [
    `## Live checks: ${failed.length ? `${failed.length} of ${ran.length} failing` : ran.length ? `all ${ran.length} passing` : "nothing configured"}`,
    "",
    seeded ? "Seeded run: each tool must also show the problem planted in its test account." : "Unseeded run: each tool must work and return numbers.",
    "",
    "| | Tool | Requests | Time | Result |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const r of results) {
    const text = [...r.problems, ...r.notes.map((n) => `Note: ${n}`)].join("<br>").replace(/\|/g, "\\|") || (r.status === "pass" ? "Working" : "");
    lines.push(`| ${icon[r.status]} | ${r.name} | ${r.calls ?? ""} | ${r.ms !== undefined ? `${r.ms} ms` : ""} | ${text} |`);
  }
  return lines.join("\n");
}
