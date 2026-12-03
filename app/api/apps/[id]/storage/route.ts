import { AppError, getApp, readStorage, writeStorage } from "@/lib/apps";
import { body, error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Seamwell's page reads and writes this for the app (the app itself can't reach the API). */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const id = (await params).id;
  if (!getApp(id)) return error(404, "No such app.");
  return json(readStorage(id));
}

export async function PUT(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const b = await body<{ key: unknown; value: unknown }>(req);
  try {
    writeStorage((await params).id, b.key, b.value);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof AppError) return error(e.status, e.message);
    throw e;
  }
}
