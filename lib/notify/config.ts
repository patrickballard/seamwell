import fs from "node:fs";
import path from "node:path";
import { IN_KEYCHAIN, maskSecret } from "../board/config";
import { DEFAULT_EVENTS, NOTIFY_EVENTS, type NotifyEvents, type NotifySettingsView } from "../notify-types";
import { secretStore, storageLabel } from "../secrets";
import { DATA_DIR, renameRetry } from "../store";
import { isSlackUrl } from "./payload";

/**
 * Notification settings: which events to send, and where. The webhook URL is a secret (anyone
 * with it can post to your channel), so it's kept like a token: in the system keychain when there
 * is one, otherwise in this owner-only file. The browser only ever sees it masked.
 */
const FILE = path.join(DATA_DIR, "notify.json");
const KEY = "notify.webhook";

interface Saved {
  url?: string;
  events?: Partial<NotifyEvents>;
  /** This app's own address, for links in messages. Learnt from the browser's requests. */
  appUrl?: string;
}

const g = globalThis as unknown as { __swNotifyUrl?: string | null };

function read(): Saved {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as Saved;
  } catch {
    return {};
  }
}

function write(s: Saved) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameRetry(tmp, FILE);
  fs.chmodSync(FILE, 0o600);
}

/** The real URL, wherever it's stored. Cached, since the notifier checks every few seconds. */
export function webhookUrl(): string | undefined {
  if (g.__swNotifyUrl !== undefined) return g.__swNotifyUrl ?? undefined;
  const raw = read().url;
  const url = raw === IN_KEYCHAIN ? secretStore()?.get(KEY) : raw;
  g.__swNotifyUrl = url ?? null;
  return url;
}

export function events(): NotifyEvents {
  const saved = read().events ?? {};
  const out = { ...DEFAULT_EVENTS };
  for (const e of NOTIFY_EVENTS) if (typeof saved[e.id] === "boolean") out[e.id] = saved[e.id]!;
  return out;
}

export function appUrl(): string {
  return read().appUrl ?? `http://127.0.0.1:${process.env.PORT ?? 3100}`;
}

/** Remembers the address the browser reaches the app at (its Host header), if it's this machine. */
export function rememberAppUrl(req: Request) {
  try {
    const u = new URL(`http://${req.headers.get("host") ?? ""}`);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) || u.protocol !== "http:") return;
    const s = read();
    if (s.appUrl === u.origin) return;
    write({ ...s, appUrl: u.origin });
  } catch {}
}

export function settingsView(status: { lastSentAt?: number; lastError?: string } = {}): NotifySettingsView {
  const url = webhookUrl();
  return {
    configured: !!url,
    url: url ? maskSecret(url) : "",
    kind: url ? (isSlackUrl(url) ? "slack" : "webhook") : null,
    events: events(),
    storage: storageLabel(),
    ...status,
  };
}

/** A URL that still shows the mask means "keep the saved one". */
export const isMasked = (v: string) => v.startsWith("••••");

export function saveSettings(patch: { url?: string | null; events?: Partial<NotifyEvents> }) {
  const s = read();
  if (patch.events) {
    const next: Partial<NotifyEvents> = { ...s.events };
    for (const e of NOTIFY_EVENTS) if (typeof patch.events[e.id] === "boolean") next[e.id] = patch.events[e.id];
    s.events = next;
  }
  if (patch.url === null) {
    secretStore()?.delete(KEY);
    delete s.url;
    g.__swNotifyUrl = null;
  } else if (typeof patch.url === "string") {
    const store = secretStore();
    if (store) {
      store.set(KEY, patch.url);
      s.url = IN_KEYCHAIN;
    } else s.url = patch.url;
    g.__swNotifyUrl = patch.url;
  }
  write(s);
}

// ---------- Notifier state (not secret) ----------

const STATE_FILE = path.join(DATA_DIR, "notify-state.json");

export interface NotifyState {
  /** Rate-limit record: key → when last sent. */
  sent?: Record<string, number>;
  /** Red problems already seen, so only new ones are sent. Unset until the first look at the board. */
  seenRed?: string[];
}

export function readState(): NotifyState {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as NotifyState;
  } catch {
    return {};
  }
}

export function writeState(s: NotifyState) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(s));
  } catch {}
}

/** Tests: forget the cached URL. */
export function clearNotifyCacheForTests() {
  g.__swNotifyUrl = undefined;
}
