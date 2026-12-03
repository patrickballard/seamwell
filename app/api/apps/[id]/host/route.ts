import { hostCsp, hostPage } from "@/lib/app-frame";
import { getApp } from "@/lib/apps";
import { error, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** A linked app keeps its own site's origin, inside a sandbox that stops it taking over Seamwell's page. */
const LINK_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/**
 * The page Seamwell frames for an app (see hostPage). A code app's own page is sandboxed by its CSP
 * (frame route), so it needs no sandbox attribute here.
 */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const dest = req.headers.get("sec-fetch-dest");
  if (dest && dest !== "iframe") return error(400, "Apps open inside Seamwell.");
  const id = (await params).id;
  const app = getApp(id);
  if (!app) return error(404, "No such app.");
  // guard() has checked this is localhost.
  const self = `http://${req.headers.get("host")}`;
  let src: string;
  let frameSrc: string;
  if (app.kind === "url") {
    src = app.url!;
    frameSrc = new URL(app.url!).origin;
  } else {
    src = `/api/apps/${app.id}/frame?v=${app.updatedAt}`;
    // This app's page and nothing else, not even Seamwell's other pages.
    frameSrc = `${self}/api/apps/${app.id}/frame`;
  }
  return new Response(hostPage({ src, title: app.name, sandbox: app.kind === "url" ? LINK_SANDBOX : undefined }), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": hostCsp(frameSrc),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    },
  });
}
