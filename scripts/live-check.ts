// Runs every connector that has live settings against its real API and reports whether it still
// works. Nightly in CI (.github/workflows/live.yml); see docs/live-checks.md.
//
//   SEAMWELL_LIVE_SENTRY='{"org":"…","project":"…","token":"…"}' npm run live:check
//
// Flags: --seeded (also expect the planted problems), --update-baselines (save today's response
// structures as the baseline), --report <file> (write JSON results).
import fs from "node:fs";
import path from "node:path";
import { TOOL } from "../lib/board/catalog";
import { resolveValues } from "../lib/board/config";
import { judge, outlinesOf, summary, type CheckResult } from "../lib/board/live";
import { SEEDERS } from "../lib/board/seed";
import { CONNECTORS, lastRun, runRecorded } from "../lib/board/service";

const args = process.argv.slice(2);
const seeded = args.includes("--seeded") || process.env.SEAMWELL_LIVE_SEEDED === "1";
const update = args.includes("--update-baselines");
const reportFile = args.includes("--report") ? args[args.indexOf("--report") + 1] : undefined;
const only = process.env.SEAMWELL_LIVE_ONLY?.split(",").map((s) => s.trim());
const BASELINES = path.join("scripts", "live", "baselines");

async function main() {
  const results: CheckResult[] = [];
  for (const c of CONNECTORS) {
    if (only && !only.includes(c.id)) continue;
    const name = TOOL[c.id].name;
    const raw = process.env[`SEAMWELL_LIVE_${c.id.toUpperCase()}`];
    if (!raw) {
      results.push({ service: c.id, name, status: "skip", problems: [], notes: ["Not configured"] });
      continue;
    }
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(raw);
    } catch {
      results.push({ service: c.id, name, status: "fail", problems: [`SEAMWELL_LIVE_${c.id.toUpperCase()} isn't valid JSON.`], notes: [] });
      continue;
    }
    const { values, error } = resolveValues(c, input);
    if (!values) {
      results.push({ service: c.id, name, status: "fail", problems: [error ?? "Missing settings."], notes: [] });
      continue;
    }
    const snap = await runRecorded(c, values);
    const run = lastRun(c.id)!;
    const file = path.join(BASELINES, `${c.id}.json`);
    const baseline = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
    // Only expect a planted problem where this run's seed step had settings for that tool.
    const wasSeeded = seeded && SEEDERS.some((x) => x.id === c.id && !!process.env[x.env]);
    const r = judge(name, snap, run, { seeded: wasSeeded, baseline });
    if (!baseline && snap.ok) r.notes.push("No baseline yet. Run with --update-baselines to save one.");
    results.push(r);
    if (update && snap.ok) {
      fs.mkdirSync(BASELINES, { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(outlinesOf(run), null, 2)}\n`);
    }
    console.log(`${r.status === "pass" ? "✔" : "✖"} ${name}${r.problems.length ? `: ${r.problems.join(" / ")}` : ""}`);
    for (const n of r.notes) console.log(`  · ${n}`);
  }

  const md = summary(results, seeded);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  if (reportFile) fs.writeFileSync(reportFile, JSON.stringify({ at: new Date().toISOString(), seeded, results }, null, 2));
  const ran = results.filter((r) => r.status !== "skip");
  const failed = results.filter((r) => r.status === "fail");
  console.log(`\n${ran.length} checked, ${failed.length} failing, ${results.length - ran.length} not configured.`);
  if (!ran.length) console.log("Set SEAMWELL_LIVE_<TOOL> to a tool's settings as JSON. See docs/live-checks.md.");
  process.exit(failed.length ? 1 : 0);
}

main();
