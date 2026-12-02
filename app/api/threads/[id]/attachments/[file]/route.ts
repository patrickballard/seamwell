import fs from "node:fs";
import { ATTACHMENT_ID, IMAGE_TYPES } from "@/lib/attachment-rules";
import { attachmentPath } from "@/lib/attachments";
import { error, guard } from "@/lib/http";
import { getThread } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPE_BY_EXT = Object.fromEntries(Object.entries(IMAGE_TYPES).map(([type, ext]) => [ext, type]));

/** Serves one of a thread's images, for the thumbnails in the thread. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const { id, file } = await params;
  const t = getThread(id);
  if (!t) return error(404, "No such thread.");
  const [attId, ext, ...more] = file.split(".");
  const type = TYPE_BY_EXT[ext ?? ""];
  if (more.length || !ATTACHMENT_ID.test(attId ?? "") || !type) return error(404, "No such image.");
  const p = attachmentPath(t.id, { id: attId, type });
  if (!fs.existsSync(p)) return error(404, "No such image.");
  return new Response(new Uint8Array(fs.readFileSync(p)), {
    headers: {
      "Content-Type": type,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
