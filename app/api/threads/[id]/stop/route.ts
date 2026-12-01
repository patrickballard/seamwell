import { error, guard, json } from "@/lib/http";
import { stopTurn } from "@/lib/runtime";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  return json({ stopped: stopTurn(t.id) });
}
