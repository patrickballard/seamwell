import { error, guard, json } from "@/lib/http";
import { endSignIn, reloadRepos, signInView } from "@/lib/oauth/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; session: string }> };

/** Where a sign-in stands: waiting for the code, or done with the repositories you can pick. `?repos=1` lists them again. */
export async function GET(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const { id, session } = await params;
  if (id !== "github") return error(404, "No such sign-in.");
  const v = new URL(req.url).searchParams.get("repos") === "1" ? await reloadRepos(session) : signInView(session);
  return v ? json(v) : error(404, "This sign-in has ended. Start again.");
}

export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  endSignIn((await params).session);
  return json({ ok: true });
}
