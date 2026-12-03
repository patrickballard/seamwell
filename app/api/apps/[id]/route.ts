import { AppError, appSource, deleteApp, getApp, updateApp } from "@/lib/apps";
import { body, error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The app, and its code (for editing). */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const id = (await params).id;
  const app = getApp(id);
  if (!app) return error(404, "No such app.");
  return json({ app, source: app.kind === "url" ? undefined : appSource(id) });
}

/** Renames it, replaces its code or link, or changes what it may read. */
export async function PATCH(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  try {
    return json(await updateApp((await params).id, await body(req)));
  } catch (e) {
    if (e instanceof AppError) return error(e.status, e.message);
    throw e;
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  return deleteApp((await params).id) ? json({ ok: true }) : error(404, "No such app.");
}
