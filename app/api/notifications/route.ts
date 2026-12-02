import { body, error, guard, json } from "@/lib/http";
import { isMasked, rememberAppUrl, saveSettings, settingsView } from "@/lib/notify/config";
import { checkUrl } from "@/lib/notify/payload";
import { startNotifier, status } from "@/lib/notify/service";
import type { NotifyEvents } from "@/lib/notify-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The settings, with the webhook URL masked. */
export async function GET(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  startNotifier();
  rememberAppUrl(req);
  return json(settingsView(status()));
}

/** Saves the events and, unless it still shows the mask, the URL. An empty URL turns notifications off. */
export async function PUT(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  startNotifier();
  rememberAppUrl(req);
  const b = await body<{ url: unknown; events: Partial<NotifyEvents> }>(req);
  const patch: Parameters<typeof saveSettings>[0] = {};
  if (b.events && typeof b.events === "object") patch.events = b.events;
  if (typeof b.url === "string") {
    const url = b.url.trim();
    if (!url) patch.url = null;
    else if (!isMasked(url)) {
      const bad = checkUrl(url);
      if (bad) return error(400, bad);
      patch.url = url;
    }
  }
  try {
    saveSettings(patch);
  } catch (e) {
    return error(500, e instanceof Error ? e.message : "Couldn't save the settings.");
  }
  return json(settingsView(status()));
}

/** Forgets the URL. */
export async function DELETE(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  saveSettings({ url: null });
  return json(settingsView(status()));
}
