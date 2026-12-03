import { randomUUID } from "node:crypto";

/**
 * Sign in with GitHub, through Seamwell's GitHub App and GitHub's device flow: Seamwell shows a
 * short code, you enter it on github.com, and GitHub hands back a token. The device flow needs no
 * client secret (an open-source app running on your computer can't keep one), and its tokens can
 * be refreshed without one too.
 *
 * The app asks for read-only access (Metadata, Contents, Pull requests, Actions), and it only sees
 * the repositories you install it on. Tokens last 8 hours and are refreshed before they expire;
 * the refresh token lasts 6 months.
 *
 * Tokens stay on the server: a finished sign-in waits here until you pick a repository, and the
 * connection is saved from it directly, so the browser never holds them.
 */

/** Seamwell's GitHub App (github.com/apps/seamwell). Its client ID and name are public. */
const SEAMWELL_APP = { clientId: "Iv23lie6G2S7OF6llGJ1", slug: "seamwell" };

export function githubApp() {
  // Overridable for tests (a fake GitHub), GitHub Enterprise Server and forks with their own app.
  // Seamwell's app only exists on github.com, so another host needs its own client ID and name.
  const custom = !!process.env.SEAMWELL_GITHUB_URL;
  return {
    clientId: process.env.SEAMWELL_GITHUB_CLIENT_ID ?? (custom ? "" : SEAMWELL_APP.clientId),
    slug: process.env.SEAMWELL_GITHUB_APP_SLUG ?? (custom ? "" : SEAMWELL_APP.slug),
    web: (process.env.SEAMWELL_GITHUB_URL ?? "https://github.com").replace(/\/$/, ""),
    api: (process.env.SEAMWELL_GITHUB_API ?? "https://api.github.com").replace(/\/$/, ""),
  };
}

export const githubSignInAvailable = () => !!githubApp().clientId;

export interface Tokens {
  token: string;
  refreshToken?: string;
  /** Epoch ms; absent when the app's tokens don't expire. */
  tokenExpires?: string;
}

export interface Repo {
  fullName: string;
  private: boolean;
}

type Status = "waiting" | "done" | "denied" | "expired" | "error";

interface Session {
  id: string;
  status: Status;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  interval: number;
  deviceCode: string;
  error?: string;
  tokens?: Tokens;
  login?: string;
  repos?: Repo[];
  timer?: NodeJS.Timeout;
}

/** What the browser sees: never the device code or the tokens. */
export interface SessionView {
  id: string;
  status: Status;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  error?: string;
  login?: string;
  repos?: Repo[];
  /** Where to install the app on more repositories. */
  installUrl?: string;
}

const g = globalThis as unknown as { __swGhSignin?: Map<string, Session> };
const sessions = (g.__swGhSignin ??= new Map());

type Fetch = typeof fetch;

async function form(f: Fetch, url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await f(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`GitHub answered ${res.status} with something that isn't JSON.`);
  }
  if (!res.ok && !json.error) throw new Error(`GitHub answered ${res.status}.`);
  return json;
}

async function api<T>(f: Fetch, path: string, token: string): Promise<T> {
  const res = await f(`${githubApp().api}${path}`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}.`);
  return (await res.json()) as T;
}

function tokensFrom(json: Record<string, unknown>, now: number): Tokens {
  const out: Tokens = { token: String(json.access_token) };
  if (typeof json.refresh_token === "string") out.refreshToken = json.refresh_token;
  if (typeof json.expires_in === "number") out.tokenExpires = String(now + json.expires_in * 1000);
  return out;
}

/** The repositories the signed-in user has installed the app on (and can see). */
export async function listRepos(token: string, f: Fetch = fetch): Promise<Repo[]> {
  const inst = await api<{ installations?: { id: number }[] }>(f, "/user/installations?per_page=100", token);
  const repos: Repo[] = [];
  for (const i of (inst.installations ?? []).slice(0, 20)) {
    const r = await api<{ repositories?: { full_name: string; private: boolean }[] }>(f, `/user/installations/${i.id}/repositories?per_page=100`, token);
    for (const x of r.repositories ?? []) repos.push({ fullName: x.full_name, private: !!x.private });
  }
  return [...new Map(repos.map((r) => [r.fullName, r])).values()].sort((a, b) => a.fullName.localeCompare(b.fullName));
}

function viewOf(s: Session): SessionView {
  const { slug, web } = githubApp();
  return {
    id: s.id,
    status: s.status,
    userCode: s.userCode,
    verificationUri: s.verificationUri,
    expiresAt: s.expiresAt,
    error: s.error,
    login: s.login,
    repos: s.repos,
    installUrl: slug ? `${web}/apps/${encodeURIComponent(slug)}/installations/new` : undefined,
  };
}

function finish(s: Session, status: Status, error?: string) {
  s.status = status;
  s.error = error;
  if (s.timer) clearTimeout(s.timer);
  s.timer = undefined;
  // Forget unfinished or unused sign-ins after a while; a finished one waits 15 minutes for a pick.
  setTimeout(() => sessions.delete(s.id), status === "done" ? 15 * 60_000 : 60_000).unref?.();
}

async function pollOnce(s: Session, f: Fetch, now = Date.now()) {
  if (s.status !== "waiting") return;
  if (now > s.expiresAt) return finish(s, "expired", "The code expired before it was entered. Start again.");
  const { clientId, web } = githubApp();
  let json: Record<string, unknown>;
  try {
    json = await form(f, `${web}/login/oauth/access_token`, {
      client_id: clientId,
      device_code: s.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
  } catch {
    return schedule(s, f); // a network blip: try again at the next interval
  }
  switch (json.error) {
    case undefined:
      break;
    case "authorization_pending":
      return schedule(s, f);
    case "slow_down":
      s.interval = typeof json.interval === "number" ? json.interval : s.interval + 5;
      return schedule(s, f);
    case "expired_token":
      return finish(s, "expired", "The code expired before it was entered. Start again.");
    case "access_denied":
      return finish(s, "denied", "You cancelled the sign-in on GitHub.");
    default:
      return finish(s, "error", `GitHub said ${String(json.error_description ?? json.error)}.`);
  }
  if (typeof json.access_token !== "string") return finish(s, "error", "GitHub didn't return a token.");
  s.tokens = tokensFrom(json, now);
  try {
    s.login = (await api<{ login: string }>(f, "/user", s.tokens.token)).login;
    s.repos = await listRepos(s.tokens.token, f);
  } catch (e) {
    s.repos = [];
    s.error = e instanceof Error ? e.message : String(e);
  }
  finish(s, "done", s.error);
}

function schedule(s: Session, f: Fetch) {
  s.timer = setTimeout(() => void pollOnce(s, f), s.interval * 1000);
  s.timer.unref?.();
}

/** Asks GitHub for a code and starts waiting for you to enter it. */
export async function startSignIn(f: Fetch = fetch): Promise<SessionView> {
  const { clientId, web } = githubApp();
  if (!clientId) throw new Error("Sign in with GitHub isn't set up in this copy of Seamwell. Paste a token instead.");
  const json = await form(f, `${web}/login/device/code`, { client_id: clientId });
  if (json.error) throw new Error(`GitHub said ${String(json.error_description ?? json.error)}.`);
  const s: Session = {
    id: randomUUID(),
    status: "waiting",
    userCode: String(json.user_code),
    verificationUri: String(json.verification_uri ?? `${web}/login/device`),
    expiresAt: Date.now() + Number(json.expires_in ?? 900) * 1000,
    interval: Number(json.interval ?? 5),
    deviceCode: String(json.device_code),
  };
  sessions.set(s.id, s);
  schedule(s, f);
  return viewOf(s);
}

export function signInView(id: string): SessionView | undefined {
  const s = sessions.get(id);
  return s && viewOf(s);
}

/** Lists the repositories again, after you install the app on more of them. */
export async function reloadRepos(id: string, f: Fetch = fetch): Promise<SessionView | undefined> {
  const s = sessions.get(id);
  if (!s || s.status !== "done" || !s.tokens) return s && viewOf(s);
  try {
    s.repos = await listRepos(s.tokens.token, f);
    s.error = undefined;
  } catch (e) {
    s.error = e instanceof Error ? e.message : String(e);
  }
  return viewOf(s);
}

/** The finished sign-in's tokens and account, for saving the connection. Server side only. */
export function signInResult(id: string): (Tokens & { login?: string }) | undefined {
  const s = sessions.get(id);
  return s?.status === "done" && s.tokens ? { ...s.tokens, login: s.login } : undefined;
}

export function endSignIn(id: string) {
  const s = sessions.get(id);
  if (s?.timer) clearTimeout(s.timer);
  sessions.delete(id);
}

/** A new token from the refresh token. Device-flow tokens refresh without a client secret. */
export async function refreshTokens(refreshToken: string, f: Fetch = fetch, now = Date.now()): Promise<Tokens> {
  const { clientId, web } = githubApp();
  if (!clientId) throw new Error("Sign in with GitHub isn't set up in this copy of Seamwell, so the token can't be renewed.");
  const json = await form(f, `${web}/login/oauth/access_token`, { client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken });
  if (json.error || typeof json.access_token !== "string") {
    throw new Error(`GitHub sign-in expired (${String(json.error_description ?? json.error ?? "no token")}). Sign in again in Connections.`);
  }
  return tokensFrom(json, now);
}

/** For tests: run the next poll now instead of waiting for the interval. */
export async function pollNowForTests(id: string, f: Fetch, now?: number) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.timer) clearTimeout(s.timer);
  await pollOnce(s, f, now);
}
