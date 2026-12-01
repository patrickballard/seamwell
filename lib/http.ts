const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * This server launches coding agents on your machine, so it only answers same-origin requests on
 * localhost. That blocks other websites (CSRF) and DNS-rebinding tricks from driving it.
 */
export function guard(req: Request): Response | null {
  const host = req.headers.get("host") ?? "";
  const hostname = host.replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(hostname)) return error(403, "Seamwell only answers on localhost.");
  const origin = req.headers.get("origin");
  if (origin && origin !== `http://${host}`) return error(403, "Cross-site request blocked.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return error(403, "Cross-site request blocked.");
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
