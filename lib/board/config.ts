import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../store";
import type { Connector, ConnectionView, ServiceId } from "./types";

/**
 * Credentials live in one file readable only by you (mode 600), next to the thread data.
 * Moving them into the macOS keychain is a later step; the read/write calls here are the only seam.
 */
const FILE = path.join(DATA_DIR, "connections.json");
const MASK = "••••";

type Store = Partial<Record<ServiceId, Record<string, string>>>;

function read(): Store {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as Store;
  } catch {
    return {};
  }
}

function write(s: Store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  fs.chmodSync(FILE, 0o600);
}

export function getConfig(id: ServiceId): Record<string, string> | undefined {
  return read()[id];
}

export function configuredIds(): ServiceId[] {
  return Object.keys(read()) as ServiceId[];
}

export function maskSecret(v: string) {
  return v ? `${MASK}${v.slice(-4)}` : "";
}

export function view(c: Connector): ConnectionView {
  const cfg = getConfig(c.id);
  const values: Record<string, string> = {};
  for (const f of c.fields) {
    const v = cfg?.[f.key] ?? "";
    values[f.key] = f.secret ? maskSecret(v) : v;
  }
  return { id: c.id, label: c.label, setup: c.setup, docsUrl: c.docsUrl, fields: c.fields, configured: !!cfg, values };
}

/**
 * Merges what the form sent with what's stored. A secret field that still shows the mask
 * means "keep the saved one", so the browser never needs to hold the real token.
 */
export function resolveValues(c: Connector, incoming: Record<string, unknown>): { values?: Record<string, string>; error?: string } {
  const saved = getConfig(c.id) ?? {};
  const values: Record<string, string> = {};
  for (const f of c.fields) {
    let v = typeof incoming[f.key] === "string" ? (incoming[f.key] as string).trim() : "";
    if (f.secret && v.startsWith(MASK)) v = saved[f.key] ?? "";
    if (!v && f.default) v = f.default;
    if (!v && !f.optional) return { error: `${f.label} is required.` };
    if (v) values[f.key] = v;
  }
  return { values };
}

export function saveConfig(id: ServiceId, values: Record<string, string>) {
  const s = read();
  s[id] = values;
  write(s);
}

export function deleteConfig(id: ServiceId) {
  const s = read();
  delete s[id];
  write(s);
}
