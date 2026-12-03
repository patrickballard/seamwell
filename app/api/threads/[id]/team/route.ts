import { body, error, guard, json } from "@/lib/http";
import { view } from "@/lib/runtime";
import { handOff, sendReview, startHelper, TeamError } from "@/lib/team-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Agents working together, one step at a time (see lib/teamwork.ts):
 * - `handoff`: `agent` carries on in this thread. `prompt` is optional.
 * - `review`: `agent` reviews this thread's changes in a read-only copy. `prompt`: what to look at closely.
 * - `race`: `agent` does this thread's task from the same starting point. `prompt` replaces the task.
 * - `send_review`: this review thread's last message goes back to the thread it reviewed.
 * Answers with the thread to open: this one (hand-off), the new one (review, race), or the reviewed one.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const { id } = await params;
  const b = await body<{ action: string; agent: string; prompt: string; setup: boolean }>(req);
  const origin = new URL(req.url).origin;
  const prompt = typeof b.prompt === "string" ? b.prompt.slice(0, 20000) : undefined;
  try {
    switch (b.action) {
      case "handoff":
        return json(view(await handOff(id, b.agent, origin, { prompt })));
      case "review":
      case "race":
        return json(view(await startHelper(id, b.action, b.agent, origin, { prompt, setup: b.setup !== false })), 201);
      case "send_review":
        return json(view(sendReview(id, origin)));
      default:
        return error(400, "Unknown action.");
    }
  } catch (e) {
    if (e instanceof TeamError) return error(e.status, e.message);
    throw e;
  }
}
