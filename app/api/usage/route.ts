import { guard, json } from "@/lib/http";
import { usageReport } from "@/lib/usage-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cost and tokens over the last 30 days, read from every thread's event log. */
export async function GET(req: Request) {
  return guard(req) ?? json(usageReport());
}
