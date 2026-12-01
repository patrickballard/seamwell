import { error, guard } from "@/lib/http";
import { bus, isRunning, view } from "@/lib/runtime";
import { getEvents, getThread } from "@/lib/store";
import type { ThreadEvent, ThreadView } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-sent events: replays the thread's history after `?after=<seq>`, then streams live. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t) return error(404, "No such thread.");

  const after = Number(req.headers.get("last-event-id") ?? new URL(req.url).searchParams.get("after") ?? 0) || 0;
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(ctrl) {
      const write = (chunk: string) => {
        try {
          ctrl.enqueue(enc.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const sendThread = (v: ThreadView) => write(`event: thread\ndata: ${JSON.stringify(v)}\n\n`);
      const sendEvent = (e: ThreadEvent) => write(`id: ${e.seq}\nevent: event\ndata: ${JSON.stringify(e)}\n\n`);

      // Replay and subscribe in the same tick so no event can slip between them.
      sendThread({ ...view(t), running: isRunning(t.id) });
      for (const e of getEvents(t.id)) if (e.seq > after) sendEvent(e);
      bus.on(`event:${t.id}`, sendEvent);
      bus.on(`thread:${t.id}`, sendThread);
      const ping = setInterval(() => write(": ping\n\n"), 15000);

      cleanup = () => {
        bus.off(`event:${t.id}`, sendEvent);
        bus.off(`thread:${t.id}`, sendThread);
        clearInterval(ping);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          ctrl.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
