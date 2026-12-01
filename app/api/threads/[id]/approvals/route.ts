import { respond, type Answer } from "@/lib/approvals";
import { body, error, guard, json } from "@/lib/http";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ANSWERS = new Set<Answer>(["allow", "allow_always", "deny"]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");
  const b = await body<{ id: string; answer: Answer; message: string }>(req);
  if (typeof b.id !== "string" || !b.answer || !ANSWERS.has(b.answer)) return error(400, "Send an approval id and an answer.");
  if (!respond(t.id, b.id, b.answer, typeof b.message === "string" ? b.message : undefined)) {
    return error(409, "That request was already answered or cancelled.");
  }
  return json({ ok: true });
}
