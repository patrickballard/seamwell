import { guard } from "@/lib/http";
import { cookieName, tokenMatches } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The link Seamwell opens or prints: /api/session?t=<launch token>. Swaps the token for a cookie
 * scripts can't read (HttpOnly) and other sites can't send (SameSite=Strict), then goes to the app,
 * so the token doesn't stay in the address bar or the browser history.
 */
export async function GET(req: Request) {
  const blocked = guard(req, { session: false });
  if (blocked) return blocked;
  const url = new URL(req.url);
  const token = url.searchParams.get("t");
  const host = req.headers.get("host") ?? url.host;
  const headers = new Headers({ Location: "/", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  if (tokenMatches(token)) {
    headers.append("Set-Cookie", `${cookieName(host)}=${encodeURIComponent(token!)}; Path=/; HttpOnly; SameSite=Strict`);
  }
  return new Response(null, { status: 303, headers });
}
