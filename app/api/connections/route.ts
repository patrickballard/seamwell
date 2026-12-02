import { storageLabel, view } from "@/lib/board/config";
import { CONNECTORS, DEMO } from "@/lib/board/service";
import { guard, json } from "@/lib/http";
import { githubSignInAvailable } from "@/lib/oauth/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // `signin`: tools with Sign in on the vendor's site, when this copy of Seamwell has the app's ID.
  return guard(req) ?? json({ demo: DEMO, storage: storageLabel(), signin: githubSignInAvailable() ? ["github"] : [], connections: CONNECTORS.map(view) });
}
