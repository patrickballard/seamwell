import { detectAgents } from "@/lib/agents";
import { guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(req) ?? json(await detectAgents());
}
