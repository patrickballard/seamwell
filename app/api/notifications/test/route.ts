import { body, error, guard, json } from "@/lib/http";
import { appUrl, isMasked, rememberAppUrl, webhookUrl } from "@/lib/notify/config";
import { checkUrl, testMessage } from "@/lib/notify/payload";
import { deliver } from "@/lib/notify/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends a test message to the URL in the form, or the saved one if the form still shows the mask. */
export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  rememberAppUrl(req);
  const b = await body<{ url: unknown }>(req);
  const typed = typeof b.url === "string" ? b.url.trim() : "";
  const url = typed && !isMasked(typed) ? typed : webhookUrl();
  if (!url) return error(400, "Add a webhook URL first.");
  const bad = checkUrl(url);
  if (bad) return error(400, bad);
  const r = await deliver(testMessage(appUrl(), Date.now()), url);
  return r.ok ? json({ ok: true }) : error(502, r.error);
}
