import { error, body, guard, json } from "@/lib/http";
import { allThreads } from "@/lib/store";
import { triagedBoard } from "@/lib/triage";
import { postmortemInput } from "@/lib/triage/history";
import { postmortemFilename, postmortemMarkdown } from "@/lib/triage/postmortem";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A postmortem draft in Markdown, for a fix thread (`{ threadId }`) or the board's current incident
 * (`{}`). Built from local data only: the board, the thread's events and its branch. Nothing is sent anywhere.
 */
export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const b = await body<{ threadId: string }>(req);
  const threadId = typeof b.threadId === "string" ? b.threadId : undefined;
  const now = Date.now();
  const input = await postmortemInput({ threadId }, await triagedBoard(), allThreads(), now);
  if ("error" in input) return error(404, input.error);
  return json({ markdown: postmortemMarkdown(input), filename: postmortemFilename(input.title, now) });
}
