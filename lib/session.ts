import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The launch token. Seamwell's API can start coding agents and approve what they ask, so besides
 * only answering same-origin requests on localhost, it only answers the browser you opened it in.
 * `npx seamwell` makes a new token at each launch and opens /api/session?t=<token>, which swaps it
 * for a cookie. Anything else on the computer, including other users' programs, gets a 401.
 *
 * The token comes in as SEAMWELL_LAUNCH_TOKEN and is then removed from the environment, so the
 * agents, installs and git commands Seamwell starts never inherit it. Without one (`npm run dev`),
 * the server makes its own and prints the link.
 */
const g = globalThis as unknown as { __swLaunch?: { token: string; generated: boolean } };

export function launch(): { token: string; generated: boolean } {
  if (!g.__swLaunch) {
    const given = process.env.SEAMWELL_LAUNCH_TOKEN;
    g.__swLaunch = given && given.length >= 8 ? { token: given, generated: false } : { token: randomBytes(24).toString("hex"), generated: true };
  }
  delete process.env.SEAMWELL_LAUNCH_TOKEN;
  return g.__swLaunch;
}

/** The cookie is named per port: cookies ignore the port, and two Seamwells can run side by side. */
export function cookieName(host: string): string {
  const port = /:(\d+)$/.exec(host)?.[1] ?? "80";
  return `seamwell_${port}`;
}

export function tokenMatches(given: string | null | undefined): boolean {
  if (!given) return false;
  const want = Buffer.from(launch().token);
  const got = Buffer.from(given);
  return got.length === want.length && timingSafeEqual(got, want);
}

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** The browser's cookie, or an `X-Seamwell-Token` header for scripts that were given the token. */
export function hasSession(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  return tokenMatches(cookieValue(req.headers.get("cookie"), cookieName(host))) || tokenMatches(req.headers.get("x-seamwell-token"));
}

export const LOCKED_MESSAGE = "Open Seamwell from the link it printed in your terminal. The link changes each time Seamwell starts.";
