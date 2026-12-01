import { deleteConfig, resolveValues, saveConfig, view } from "@/lib/board/config";
import { connector, DEMO, invalidate, runConnector } from "@/lib/board/service";
import { liveHttp } from "@/lib/board/util";
import { body, error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Tests the credentials against the live API first, and only saves them if that works. */
export async function PUT(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  if (DEMO) return error(400, "Connections can't be changed in demo mode.");

  const incoming = (await body<{ values: Record<string, unknown> }>(req)).values ?? {};
  const { values, error: invalid } = resolveValues(c, incoming);
  if (!values) return error(400, invalid ?? "Check the fields.");

  const snap = await runConnector(c, values, liveHttp);
  if (!snap.ok) return error(400, `Not saved. ${snap.error}`);

  saveConfig(c.id, values);
  invalidate(c.id);
  return json({ connection: view(c), snapshot: snap });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  if (DEMO) return error(400, "Connections can't be changed in demo mode.");
  deleteConfig(c.id);
  invalidate(c.id);
  return json({ connection: view(c) });
}
