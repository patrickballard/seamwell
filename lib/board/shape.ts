/**
 * Small runtime checks on API responses. When a service changes its response format, a connector
 * should fail with a message that says so, not show wrong numbers. Only the fields Seamwell reads are
 * described; extra fields are always allowed.
 */

export type Shape =
  | "string"
  | "number"
  | "boolean"
  /** A string Date.parse understands. */
  | "date"
  /** A number, or a string holding one (Sentry sends counts as strings). */
  | "numeric"
  | "any"
  | { kind: "opt"; inner: Shape }
  | { kind: "arr"; item: Shape }
  | { kind: "obj"; fields: Record<string, Shape> }
  | { kind: "either"; options: Shape[] }
  | { kind: "tuple"; items: Shape[] };

/** May be missing or null. */
export const opt = (inner: Shape): Shape => ({ kind: "opt", inner });
export const arr = (item: Shape): Shape => ({ kind: "arr", item });
export const obj = (fields: Record<string, Shape>): Shape => ({ kind: "obj", fields });
export const either = (...options: Shape[]): Shape => ({ kind: "either", options });
/** A list whose first few positions each hold a known kind of value. Longer lists are fine. */
export const tuple = (...items: Shape[]): Shape => ({ kind: "tuple", items });

/** Raised when a response doesn't look the way a connector expects. */
export class DriftError extends Error {
  readonly drift = true;
}

export function isDrift(e: unknown): e is DriftError {
  return e instanceof DriftError || (typeof e === "object" && e !== null && (e as { drift?: unknown }).drift === true);
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "a list";
  if (typeof v === "object") return "an object";
  if (typeof v === "string") return v.length > 24 ? "a string" : JSON.stringify(v);
  return String(v);
}

function describe(s: Shape): string {
  if (typeof s === "string") return { string: "text", number: "a number", boolean: "true or false", date: "a date", numeric: "a number", any: "a value" }[s];
  if (s.kind === "opt") return describe(s.inner);
  if (s.kind === "arr" || s.kind === "tuple") return "a list";
  if (s.kind === "obj") return "an object";
  return s.options.map(describe).join(" or ");
}

/** The first place `v` doesn't match `s`, as [path, expected, got], or null when it matches. */
export function mismatch(v: unknown, s: Shape, path = ""): [string, string, string] | null {
  if (typeof s === "object" && s.kind === "opt") return v === undefined || v === null ? null : mismatch(v, s.inner, path);
  if (s === "any") return v === undefined ? [path, "a value", "nothing"] : null;
  const bad = (): [string, string, string] => [path, describe(s), v === undefined ? "nothing" : typeOf(v)];
  if (s === "string") return typeof v === "string" ? null : bad();
  if (s === "number") return typeof v === "number" && Number.isFinite(v) ? null : bad();
  if (s === "boolean") return typeof v === "boolean" ? null : bad();
  if (s === "date") return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? null : bad();
  if (s === "numeric") {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? null : bad();
  }
  if (s.kind === "either") return s.options.some((o) => !mismatch(v, o, path)) ? null : bad();
  if (s.kind === "arr") {
    if (!Array.isArray(v)) return bad();
    for (let i = 0; i < v.length; i++) {
      const m = mismatch(v[i], s.item, `${path}[${i}]`);
      if (m) return m;
    }
    return null;
  }
  if (s.kind === "tuple") {
    if (!Array.isArray(v)) return bad();
    for (let i = 0; i < s.items.length; i++) {
      const m = mismatch(v[i], s.items[i], `${path}[${i}]`);
      if (m) return m;
    }
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return bad();
  for (const [k, fs] of Object.entries(s.fields)) {
    const m = mismatch((v as Record<string, unknown>)[k], fs, path ? `${path}.${k}` : k);
    if (m) return m;
  }
  return null;
}

/**
 * Returns `v` unchanged when it matches, so a connector can wrap a request in it. Otherwise throws a
 * DriftError naming the service, the response and the first field that's off.
 */
export function expectShape<T = any>(service: string, what: string, v: unknown, s: Shape): T { // eslint-disable-line @typescript-eslint/no-explicit-any
  const m = mismatch(v, s);
  if (!m) return v as T;
  const [path, expected, got] = m;
  throw new DriftError(
    `${service}'s ${what} has changed shape: ${path || "the response"} should be ${expected} but is ${got}. ` +
      "Seamwell probably needs an update for this. Please open an issue with the report from Inspect.",
  );
}

/**
 * The structure of a value with every value removed: types and key names only. Safe to paste into a
 * bug report, since it can't contain customer data or tokens.
 */
export function outline(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (Array.isArray(v)) {
    if (!v.length) return [];
    return depth >= 5 ? [`${v.length} items`] : [`${v.length} ×`, outline(v[0], depth + 1)];
  }
  if (typeof v === "object") {
    if (depth >= 5) return "object";
    const out: Record<string, unknown> = {};
    const keys = Object.keys(v as object);
    for (const k of keys.slice(0, 60)) out[k] = outline((v as Record<string, unknown>)[k], depth + 1);
    if (keys.length > 60) out["…"] = `${keys.length - 60} more keys`;
    return out;
  }
  if (typeof v === "string") return !Number.isNaN(Date.parse(v)) && /^\d{4}-\d\d-\d\d/.test(v) ? "date" : "string";
  return typeof v;
}
