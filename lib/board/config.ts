import fs from "node:fs";
import path from "node:path";
import { secretStore, storageLabel } from "../secrets";
import { DATA_DIR, renameRetry } from "../store";
import type { Connector, ConnectionView, ServiceId } from "./types";

/**
 * Connection settings live in one file readable only by you (mode 600). Tokens go in the system
 * keychain when there is one (`lib/secrets.ts`), and the file keeps a placeholder in their place.
 * Without a keychain, tokens stay in this file. Tokens saved before keychain support are moved
 * across the next time the connection is read.
 */
const FILE = path.join(DATA_DIR, "connections.json");
const MASK = "••••";
/** Stands in for a token that lives in the keychain. */
export const IN_KEYCHAIN = "@keychain";

type Store = Partial<Record<ServiceId, Record<string, string>>>;

const g = globalThis as unknown as { __swSecretCache?: Map<string, string> };
// The board reads connections every minute; don't ask the keychain each time.
const cache = (g.__swSecretCache ??= new Map());
const keyFor = (id: ServiceId, field: string) => `${id}.${field}`;

function read(): Store {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as Store;
  } catch {
    return {};
  }
}

function write(s: Store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameRetry(tmp, FILE);
  fs.chmodSync(FILE, 0o600);
}

function fromKeychain(id: ServiceId, field: string): string | undefined {
  const k = keyFor(id, field);
  if (cache.has(k)) return cache.get(k);
  const v = secretStore()?.get(k);
  if (v !== undefined) cache.set(k, v);
  return v;
}

/** A connection's settings with real token values, wherever they're stored. */
export function getConfig(id: ServiceId): Record<string, string> | undefined {
  const raw = read()[id];
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const [field, v] of Object.entries(raw)) {
    if (v !== IN_KEYCHAIN) out[field] = v;
    else {
      const secret = fromKeychain(id, field);
      if (secret !== undefined) out[field] = secret; // missing from the keychain → treated as not set
    }
  }
  return out;
}

export function configuredIds(): ServiceId[] {
  return Object.keys(read()) as ServiceId[];
}

export function maskSecret(v: string) {
  return v ? `${MASK}${v.slice(-4)}` : "";
}

/** Moves plaintext tokens saved before keychain support into the keychain. */
function migrate(c: Connector) {
  const store = secretStore();
  if (!store) return;
  const s = read();
  const raw = s[c.id];
  if (!raw) return;
  let changed = false;
  for (const f of c.fields) {
    const v = raw[f.key];
    if (!f.secret || !v || v === IN_KEYCHAIN) continue;
    try {
      store.set(keyFor(c.id, f.key), v);
      cache.set(keyFor(c.id, f.key), v);
      raw[f.key] = IN_KEYCHAIN;
      changed = true;
    } catch {
      // Leave it in the file; it still works from there.
    }
  }
  if (changed) write(s);
}

export function view(c: Connector): ConnectionView {
  migrate(c);
  const cfg = getConfig(c.id);
  const values: Record<string, string> = {};
  for (const f of c.fields) {
    const v = cfg?.[f.key] ?? "";
    // Hidden secrets (a refresh token) aren't shown at all, not even masked.
    if (f.hidden && f.secret) continue;
    values[f.key] = f.secret ? maskSecret(v) : v;
  }
  return { id: c.id, label: c.label, setup: c.setup, docsUrl: c.docsUrl, fields: c.fields, configured: !!cfg, values };
}

export { storageLabel };

/** Tests: forget cached tokens, as a server restart would. */
export function clearSecretCacheForTests() {
  cache.clear();
}

/**
 * Merges what the form sent with what's stored. A secret field that still shows the mask
 * means "keep the saved one", so the browser never needs to hold the real token.
 */
export function resolveValues(c: Connector, incoming: Record<string, unknown>): { values?: Record<string, string>; error?: string } {
  const saved = getConfig(c.id) ?? {};
  const values: Record<string, string> = {};
  // Hidden fields belong to the saved token (a sign-in's refresh token, say). They're kept only
  // while every token in the form is still the saved one: typing a new token drops them.
  const sameTokens = c.fields.every((f) => !f.secret || f.hidden || (typeof incoming[f.key] === "string" && (incoming[f.key] as string).startsWith(MASK)));
  for (const f of c.fields) {
    if (f.hidden) {
      if (sameTokens && saved[f.key]) values[f.key] = saved[f.key];
      continue;
    }
    let v = typeof incoming[f.key] === "string" ? (incoming[f.key] as string).trim() : "";
    if (f.secret && v.startsWith(MASK)) v = saved[f.key] ?? "";
    if (!v && f.default) v = f.default;
    if (!v && !f.optional) return { error: `${f.label} is required.` };
    if (v) values[f.key] = v;
  }
  return { values };
}

export function saveConfig(c: Connector, values: Record<string, string>) {
  const store = secretStore();
  const stored: Record<string, string> = { ...values };
  for (const f of c.fields) {
    const k = keyFor(c.id, f.key);
    if (!f.secret) continue;
    const v = values[f.key];
    if (!v) {
      store?.delete(k);
      cache.delete(k);
      continue;
    }
    if (store) {
      store.set(k, v);
      cache.set(k, v);
      stored[f.key] = IN_KEYCHAIN;
    }
  }
  const s = read();
  s[c.id] = stored;
  write(s);
}

export function deleteConfig(c: Connector) {
  const store = secretStore();
  for (const f of c.fields) {
    if (!f.secret) continue;
    store?.delete(keyFor(c.id, f.key));
    cache.delete(keyFor(c.id, f.key));
  }
  const s = read();
  delete s[c.id];
  write(s);
}
