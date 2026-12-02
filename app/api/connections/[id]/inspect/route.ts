import { readFileSync } from "node:fs";
import path from "node:path";
import { configFor, connector, lastRun, refreshOne } from "@/lib/board/service";
import type { RunRecord } from "@/lib/board/types";
import { error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

let version = "";
function seamwellVersion() {
  if (!version) {
    try {
      version = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version ?? "unknown";
    } catch {
      version = "unknown";
    }
  }
  return version;
}

function reply(run: RunRecord | undefined, configured: boolean) {
  return json({ run: run ?? null, configured, version: seamwellVersion() });
}

/** The connector's latest run: each request, its status, timing, rate limit and response structure. */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  return reply(lastRun(c.id), !!configFor(c.id));
}

/** Runs the connector again now and returns the new run. */
export async function POST(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  if (!configFor(c.id)) return error(400, `${c.label} isn't connected.`);
  await refreshOne(c);
  return reply(lastRun(c.id), true);
}
