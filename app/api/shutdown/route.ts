import { guard, json } from "@/lib/http";
import { shutdownServer } from "@/lib/shutdown";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stops every agent, then the server. Needs the launch token like every other route (see lib/shutdown.ts). */
export async function POST(req: Request) {
  return guard(req) ?? json({ ok: true, ...(await shutdownServer()) }, 202);
}
