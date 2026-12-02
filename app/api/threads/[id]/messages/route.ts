import fs from "node:fs";
import { AttachmentError, claimAttachments } from "@/lib/attachments";
import { body, error, guard, json } from "@/lib/http";
import { BusyError, runTurn } from "@/lib/runtime";
import { getThread } from "@/lib/store";
import type { Attachment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const t = getThread((await params).id);
  if (!t || t.archived) return error(404, "No such thread.");
  if (!fs.existsSync(t.worktreePath)) return error(410, "This thread's worktree was removed.");
  const b = await body<{ prompt: string; attachments: Attachment[] }>(req);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  if (!prompt) return error(400, "Write a message first.");
  try {
    runTurn(t, prompt, new URL(req.url).origin, { attachments: claimAttachments(t.id, b.attachments) });
  } catch (e) {
    if (e instanceof BusyError) return error(409, e.message);
    if (e instanceof AttachmentError) return error(400, e.message);
    throw e;
  }
  return json({ ok: true });
}
