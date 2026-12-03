import { AppError, createApp, listApps } from "@/lib/apps";
import { body, error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(req) ?? json(listApps());
}

/** Adds an app: `{ source, name?, scopes? }` for pasted or uploaded code, or `{ url, name? }` for a link. */
export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  try {
    return json(await createApp(await body(req)), 201);
  } catch (e) {
    if (e instanceof AppError) return error(e.status, e.message);
    throw e;
  }
}
