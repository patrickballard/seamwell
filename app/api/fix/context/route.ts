import { board, configFor, DEMO } from "@/lib/board/service";
import type { ServiceId } from "@/lib/board/types";
import { liveHttp } from "@/lib/board/util";
import { demoHttp } from "@/lib/board/fixtures";
import { buildContext } from "@/lib/fix/context";
import { body, error, guard, json } from "@/lib/http";
import { drafts } from "@/lib/triage/drafts";
import { previousFix } from "@/lib/triage/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The context pack for one inbox item: related signals, suspect commit and service detail.
 * A drafted pack is returned as is (`drafted: true`); `?fresh=1` rebuilds it.
 */
export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const b = await body<{ service: ServiceId; itemId: string }>(req);
  if (typeof b.service !== "string" || typeof b.itemId !== "string") return error(400, "Send a service and an item id.");
  const drafted = new URL(req.url).searchParams.get("fresh") === "1" ? undefined : drafts.get(b.service, b.itemId);
  if (drafted) return json({ ...drafted, drafted: true });
  const now = Date.now();
  try {
    const { snapshots } = await board();
    const pack = await buildContext(b.service, b.itemId, {
      snapshots,
      http: DEMO ? demoHttp(now) : liveHttp,
      configFor,
      now,
      demo: DEMO,
      previous: (item, related) => previousFix(item, undefined, related),
    });
    return json(pack);
  } catch (e) {
    return error(404, e instanceof Error ? e.message : "Couldn't build the context.");
  }
}
