import fs from "node:fs";
import path from "node:path";
import type { ServiceId } from "./board/types";
import { ACCENTS, type Accent, type Prefs } from "./prefs-types";
import { DATA_DIR } from "./store";

export * from "./prefs-types";

const FILE = path.join(DATA_DIR, "prefs.json");

export function getPrefs(): Prefs {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as Prefs;
  } catch {
    return {};
  }
}

/** Validates against the known tools and options, so a bad request can't write junk. */
export function clean(input: unknown, known: ReadonlySet<string>): Prefs {
  const b = (input ?? {}) as Record<string, unknown>;
  const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is ServiceId => typeof x === "string" && known.has(x)))] : undefined);
  const out: Prefs = {};
  if (b.stack !== undefined) out.stack = ids(b.stack) ?? [];
  if (b.collapsed !== undefined) out.collapsed = ids(b.collapsed) ?? [];
  if (b.hiddenMetrics && typeof b.hiddenMetrics === "object") {
    out.hiddenMetrics = {};
    for (const [k, v] of Object.entries(b.hiddenMetrics as Record<string, unknown>)) {
      if (known.has(k) && Array.isArray(v)) out.hiddenMetrics[k as ServiceId] = v.filter((x): x is string => typeof x === "string").slice(0, 20);
    }
  }
  if (typeof b.accent === "string" && (ACCENTS as readonly string[]).includes(b.accent)) out.accent = b.accent as Accent;
  if (b.density === "comfortable" || b.density === "compact") out.density = b.density;
  if (typeof b.brandTint === "boolean") out.brandTint = b.brandTint;
  return out;
}

/** Merges a partial update into the saved preferences. */
export function savePrefs(patch: Prefs): Prefs {
  const next = { ...getPrefs(), ...patch };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  return next;
}
