import { triagedBoard } from "@/lib/triage";
import { guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?refresh=1` skips the one-minute cache. Each call also re-checks drafts and fix verification. */
export async function GET(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const force = new URL(req.url).searchParams.get("refresh") === "1";
  return json(await triagedBoard(force));
}
