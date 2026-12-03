import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type AppKind, type AppScope, detectKind, SCOPE_IDS, titleOf } from "./app-frame";
import { DATA_DIR, renameRetry } from "./store";

/**
 * Apps you add to Seamwell: a Claude artifact, a ChatGPT or Gemini canvas, a v0 or Lovable export, or
 * a link to a hosted app. Code apps are kept in ~/.seamwell/apps and run sandboxed (app-frame.ts).
 */
export interface App {
  id: string;
  name: string;
  kind: AppKind;
  /** Link apps only. */
  url?: string;
  /** Link apps: false when the site refuses to be shown inside another page. */
  embeddable?: boolean;
  scopes: AppScope[];
  createdAt: number;
  updatedAt: number;
}

export const MAX_SOURCE = 2_000_000;
const MAX_STORAGE = 256_000;
const MAX_APPS = 50;

const dir = () => path.join(DATA_DIR, "apps");
const indexFile = () => path.join(dir(), "apps.json");
const sourceFile = (id: string) => path.join(dir(), `${id}.src`);
const storageFile = (id: string) => path.join(dir(), `${id}.storage.json`);

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function writeAtomic(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  renameRetry(tmp, file);
}

export function listApps(): App[] {
  try {
    const v = JSON.parse(fs.readFileSync(indexFile(), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function saveApps(apps: App[]) {
  writeAtomic(indexFile(), JSON.stringify(apps, null, 2));
}

export function getApp(id: string): App | undefined {
  return listApps().find((a) => a.id === id);
}

export function appSource(id: string): string | undefined {
  if (!/^[a-z0-9]{8}$/.test(id)) return undefined;
  try {
    return fs.readFileSync(sourceFile(id), "utf8");
  } catch {
    return undefined;
  }
}

export function cleanScopes(v: unknown): AppScope[] {
  return Array.isArray(v) ? ([...new Set(v.filter((s) => typeof s === "string" && SCOPE_IDS.has(s)))] as AppScope[]) : [];
}

function cleanName(v: unknown, fallback: string): string {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  return s || fallback;
}

/** An https link (or a local dev server), without credentials in it. */
export function cleanUrl(v: unknown): string {
  if (typeof v !== "string") throw new AppError(400, "Paste a link to the app.");
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    throw new AppError(400, "That isn't a valid link.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new AppError(400, "Use an https:// link.");
  if (u.username || u.password) throw new AppError(400, "Leave passwords out of the link.");
  return u.toString();
}

function checkSource(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new AppError(400, "Paste the app's code, or upload its file.");
  if (v.length > MAX_SOURCE) throw new AppError(413, "That app is over 2 MB. Apps this big usually embed images: link them from a CDN instead.");
  return v;
}

/**
 * Whether a site lets other pages show it in a frame. Many (including claude.ai and chatgpt.com) don't,
 * and then the app opens in its own window instead.
 */
export async function embeddable(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(6000) });
    res.body?.cancel().catch(() => {});
    return framingAllowed(res.headers.get("x-frame-options"), res.headers.get("content-security-policy"));
  } catch {
    // Unreachable from here (offline, or a private network): try to show it, and offer the window if it stays blank.
    return true;
  }
}

export function framingAllowed(xfo: string | null, csp: string | null): boolean {
  if (xfo && /deny|sameorigin/i.test(xfo)) return false;
  const fa = csp
    ?.split(";")
    .map((d) => d.trim())
    .find((d) => /^frame-ancestors\b/i.test(d));
  if (!fa) return true;
  const sources = fa.split(/\s+/).slice(1);
  return sources.some((s) => s === "*" || /^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(s) || s === "http:");
}

export async function createApp(b: { name?: unknown; source?: unknown; url?: unknown; scopes?: unknown }): Promise<App> {
  const apps = listApps();
  if (apps.length >= MAX_APPS) throw new AppError(400, `Seamwell holds up to ${MAX_APPS} apps. Remove one first.`);
  const id = randomUUID().replace(/-/g, "").slice(0, 8);
  const now = Date.now();
  let app: App;
  if (b.url !== undefined && b.url !== "") {
    const url = cleanUrl(b.url);
    // A linked app runs on its own site, so it gets no access to your data.
    app = { id, name: cleanName(b.name, new URL(url).hostname), kind: "url", url, embeddable: await embeddable(url), scopes: [], createdAt: now, updatedAt: now };
  } else {
    const source = checkSource(b.source);
    const kind = detectKind(source);
    app = { id, name: cleanName(b.name, titleOf(source) ?? "Untitled app"), kind, scopes: cleanScopes(b.scopes), createdAt: now, updatedAt: now };
    writeAtomic(sourceFile(id), source);
  }
  saveApps([...apps, app]);
  return app;
}

export async function updateApp(id: string, b: { name?: unknown; source?: unknown; url?: unknown; scopes?: unknown }): Promise<App> {
  const apps = listApps();
  const i = apps.findIndex((a) => a.id === id);
  if (i < 0) throw new AppError(404, "No such app.");
  const app = { ...apps[i] };
  if (b.name !== undefined) app.name = cleanName(b.name, app.name);
  if (app.kind === "url") {
    if (b.url !== undefined) {
      app.url = cleanUrl(b.url);
      app.embeddable = await embeddable(app.url);
    }
  } else {
    if (b.scopes !== undefined) app.scopes = cleanScopes(b.scopes);
    if (b.source !== undefined) {
      const source = checkSource(b.source);
      app.kind = detectKind(source);
      writeAtomic(sourceFile(id), source);
    }
  }
  app.updatedAt = Date.now();
  apps[i] = app;
  saveApps(apps);
  return app;
}

export function deleteApp(id: string): boolean {
  const apps = listApps();
  if (!apps.some((a) => a.id === id)) return false;
  saveApps(apps.filter((a) => a.id !== id));
  for (const f of [sourceFile(id), storageFile(id)]) fs.rmSync(f, { force: true, maxRetries: 5 });
  return true;
}

/** Each app's own saved values, as JSON. */
export function readStorage(id: string): Record<string, unknown> {
  try {
    const v = JSON.parse(fs.readFileSync(storageFile(id), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export function writeStorage(id: string, key: unknown, value: unknown) {
  if (!getApp(id)) throw new AppError(404, "No such app.");
  if (typeof key !== "string" || !key || key.length > 200) throw new AppError(400, "Storage keys are strings up to 200 characters.");
  const all = readStorage(id);
  if (value === undefined || value === null) delete all[key];
  else all[key] = value;
  const text = JSON.stringify(all);
  if (text.length > MAX_STORAGE) throw new AppError(413, "This app's storage is full (256 KB).");
  writeAtomic(storageFile(id), text);
}
