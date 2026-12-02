import { DEMO } from "@/lib/board/service";
import { error, guard, json } from "@/lib/http";
import { startSignIn } from "@/lib/oauth/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts Sign in with GitHub: returns the code to enter on github.com. Tokens never come back here. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = guard(req);
  if (blocked) return blocked;
  if ((await params).id !== "github") return error(404, "Sign-in isn't available for this tool. Paste a token instead.");
  if (DEMO) return error(400, "Connections can't be changed in demo mode.");
  try {
    return json(await startSignIn(), 201);
  } catch (e) {
    return error(502, e instanceof Error ? e.message : String(e));
  }
}
