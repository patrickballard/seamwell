import { storageLabel, view } from "@/lib/board/config";
import { CONNECTORS, DEMO } from "@/lib/board/service";
import { guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(req) ?? json({ demo: DEMO, storage: storageLabel(), connections: CONNECTORS.map(view) });
}
