import { appCsp, framePage } from "@/lib/app-frame";
import { appSource, getApp } from "@/lib/apps";
import { error, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The page an app runs in, for Seamwell's own <iframe>. Its CSP sandboxes it (an opaque origin, so no
 * Seamwell cookies or API) and, once it can read your data, blocks requests to other sites.
 */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  // Only as a frame inside Seamwell, never opened as a page of its own.
  const dest = req.headers.get("sec-fetch-dest");
  if (dest && dest !== "iframe") return error(400, "Apps open inside Seamwell.");
  const id = (await params).id;
  const app = getApp(id);
  const source = appSource(id);
  if (!app || app.kind === "url" || source === undefined) return error(404, "No such app.");
  return new Response(framePage({ kind: app.kind, source, name: app.name, scopes: app.scopes }), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": appCsp(app.scopes),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
