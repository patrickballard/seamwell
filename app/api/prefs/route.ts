import { CONNECTORS } from "@/lib/board/service";
import { body, guard, json } from "@/lib/http";
import { clean, getPrefs, savePrefs } from "@/lib/prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KNOWN = new Set<string>(CONNECTORS.map((c) => c.id));

export async function GET(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  return json(getPrefs());
}

/** Merges the fields sent into the saved preferences. Unknown tools and options are dropped. */
export async function PUT(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  return json(savePrefs(clean(await body(req), KNOWN)));
}
