import { AttachmentError, stageImage } from "@/lib/attachments";
import { MAX_IMAGE_BYTES } from "@/lib/attachment-rules";
import { error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Uploads one image (multipart field `file`) before its message is sent. It's checked by its bytes
 * and held in DATA_DIR/attachments/_staged until a message or a new thread claims it.
 */
export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  // Refuse oversized uploads before reading them. The form adds a little on top of the file itself.
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_IMAGE_BYTES + 64 * 1024) return error(413, `Images can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return error(400, "Send the image as a form upload.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return error(400, "Choose an image to attach.");
  try {
    return json(stageImage(new Uint8Array(await file.arrayBuffer()), file.name), 201);
  } catch (e) {
    if (e instanceof AttachmentError) return error(400, e.message);
    throw e;
  }
}
