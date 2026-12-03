import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { AttachmentError, claimAttachments, removeAttachments } from "@/lib/attachments";
import { body, error, guard, json } from "@/lib/http";
import { QueueError, editQueued, enqueue, removeQueued } from "@/lib/queue";
import { BusyError, canSteer, drainQueue, isRunning, runTurn, steer, update, view } from "@/lib/runtime";
import { getThread } from "@/lib/store";
import type { Attachment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function load(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return { res: blocked };
  const t = getThread((await params).id);
  if (!t || t.archived) return { res: error(404, "No such thread.") };
  return { t };
}

function fail(e: unknown) {
  if (e instanceof QueueError || e instanceof AttachmentError) return error(400, e.message);
  if (e instanceof BusyError) return error(409, e.message);
  throw e;
}

/**
 * Adds a follow-up to the queue: `{ text, attachments }`. If the thread is already idle (the turn
 * ended as you pressed Queue), it's sent straight away.
 *
 * Or sends one queued message now: `{ send: id }`. While the agent is working, that steers it: the
 * message goes into the running turn (agents that take messages mid-turn) and the agent reads it after its current
 * tool calls. While idle, it starts the next turn with that message.
 */
export async function POST(req: Request, ctx: Ctx) {
  const { t, res } = await load(req, ctx);
  if (!t) return res;
  const origin = new URL(req.url).origin;
  const b = await body<{ text: string; attachments: Attachment[]; send: string }>(req);
  try {
    if (typeof b.send === "string") {
      const item = t.queue?.find((q) => q.id === b.send);
      if (!item) return error(409, "That message was already sent or removed.");
      if (isRunning(t.id)) {
        if (!canSteer(t.id)) return error(409, "This agent can't take messages mid-turn. It stays queued and goes out when the turn ends.");
        const original = t.queue;
        update(t.id, { queue: removeQueued(original, item.id).queue });
        let sent = false;
        try {
          sent = steer(t.id, item.text, item.attachments);
        } finally {
          if (!sent) update(t.id, { queue: original });
        }
        if (!sent) return error(409, "The agent is finishing this turn. The message stays queued and goes out next.");
      } else {
        if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
        const after = update(t.id, { queue: removeQueued(t.queue, item.id).queue }) ?? t;
        try {
          runTurn(after, item.text, origin, { attachments: item.attachments });
        } catch (e) {
          update(t.id, { queue: t.queue });
          throw e;
        }
      }
      return json(view(getThread(t.id)!));
    }

    const attachments = claimAttachments(t.id, b.attachments);
    const queue = enqueue(t.queue, typeof b.text === "string" ? b.text : "", randomUUID().slice(0, 8), Date.now(), attachments);
    update(t.id, { queue });
    drainQueue(t.id, origin);
    return json(view(getThread(t.id)!), 201);
  } catch (e) {
    return fail(e);
  }
}

/** Edits a queued message's text: `{ id, text }`. */
export async function PATCH(req: Request, ctx: Ctx) {
  const { t, res } = await load(req, ctx);
  if (!t) return res;
  const b = await body<{ id: string; text: string }>(req);
  try {
    const queue = editQueued(t.queue, String(b.id ?? ""), typeof b.text === "string" ? b.text : "");
    return json(view(update(t.id, { queue })!));
  } catch (e) {
    return fail(e);
  }
}

/** Removes a queued message: `?item=<id>`. Its images are deleted too, since nothing else refers to them. */
export async function DELETE(req: Request, ctx: Ctx) {
  const { t, res } = await load(req, ctx);
  if (!t) return res;
  const itemId = new URL(req.url).searchParams.get("item") ?? "";
  const { queue, removed } = removeQueued(t.queue, itemId);
  if (!removed) return error(409, "That message was already sent or removed.");
  removeAttachments(t.id, removed.attachments);
  return json(view(update(t.id, { queue })!));
}
