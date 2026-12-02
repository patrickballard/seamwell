import type { ServiceId } from "./board/types";
import type { MergeMethod } from "./types";

// Shared with the browser, so no Node imports here. Reading and saving live in prefs.ts.

/**
 * How someone has set Seamwell up for themselves: which tools they use and in what order, which
 * numbers they care about, and how the app looks. Kept in ~/.seamwell/prefs.json, so it follows the
 * data rather than the browser.
 */
export interface Prefs {
  /** The tools on the board, in board order. Unset: every connected tool, in catalogue order. */
  stack?: ServiceId[];
  /** Metric ids hidden per tool. */
  hiddenMetrics?: Partial<Record<ServiceId, string[]>>;
  /** Tools shown as a single line instead of their metric cards. */
  collapsed?: ServiceId[];
  accent?: Accent;
  density?: "comfortable" | "compact";
  /** Tint each tool's card with its brand colour. On unless turned off. */
  brandTint?: boolean;
  /** The merge method you last chose, per repository (as gh names it, e.g. OWNER/NAME). Saved when you merge. */
  mergeMethods?: Record<string, MergeMethod>;
}

export const ACCENTS = ["blue", "purple", "pink", "red", "orange", "green", "graphite"] as const;
export type Accent = (typeof ACCENTS)[number];
