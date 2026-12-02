import { error, guard, json } from "@/lib/http";
import { LIMITS, searchThreads } from "@/lib/search";
import { allThreads } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?q=…&limit=…: threads whose title, branch, PR number or messages match. Capped; see lib/search.ts. */
export async function GET(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  if (q.length > LIMITS.maxQuery * 2) return error(400, "That search is too long.");
  const limit = Number(url.searchParams.get("limit") ?? LIMITS.limit);
  return json(searchThreads(q, allThreads(), { limit: Number.isFinite(limit) ? limit : LIMITS.limit, signal: req.signal }));
}
