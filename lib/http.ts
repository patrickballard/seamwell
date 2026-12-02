import { LOCKED_MESSAGE, hasSession } from "./session";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * This server launches coding agents on your machine, so it only answers same-origin requests on
 * localhost, from the browser holding this launch's session cookie. That blocks other websites
 * (CSRF), DNS-rebinding tricks and other programs on the computer from driving it. The agent's
 * approval endpoint passes `session: false`: it has its own per-thread token.
 */
export function guard(req: Request, opts: { session?: boolean } = {}): Response | null {
  const host = req.headers.get("host") ?? "";
  const hostname = host.replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(hostname)) return error(403, "Seamwell only answers on localhost.");
  const origin = req.headers.get("origin");
  if (origin && origin !== `http://${host}`) return error(403, "Cross-site request blocked.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return error(403, "Cross-site request blocked.");
  // Other programs on this computer can reach localhost too: they need the launch token (session.ts).
  if (opts.session !== false && !hasSession(req)) return error(401, LOCKED_MESSAGE);
  return null;
}

export function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export function error(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

export async function body<T>(req: Request): Promise<Partial<T>> {
  try {
    return (await req.json()) as Partial<T>;
  } catch {
    return {};
  }
}
