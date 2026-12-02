// Shared with the browser, so no Node imports here.

/**
 * Every keyboard shortcut in Seamwell, in one place. The key handler, the command palette and the
 * Keyboard shortcuts sheet all read this list, so a shortcut can't exist in one and not the others.
 *
 * Bindings are written as `mod+shift+d`: `mod` is ⌘ on a Mac and Ctrl elsewhere. Letters and digits
 * match the physical key (so ⌥ on a Mac, which changes the character typed, still matches), and
 * punctuation matches the character typed (so `?` works on any layout).
 *
 * Browser clashes, checked against Chrome, Safari and Firefox:
 * - ⌘N, ⌘T, ⌘W and Ctrl-Tab belong to the browser and never reach the page, so New thread is ⌥⌘N.
 * - ⌘R is reload and ⌥⌘U, ⌥⌘I, ⌥⌘J, ⌥⌘C open developer tools, so none of those are used.
 * - ⌘1–9 switch browser tabs; Seamwell takes them while it has focus, as Slack and Linear do.
 * - ⌘⇧D (bookmark all tabs) and ⌘B (Firefox bookmarks sidebar) are taken while Seamwell has focus.
 */

export type CommandId =
  | "palette.open"
  | "shortcuts.open"
  | "settings.open"
  | "thread.new"
  | "go.board"
  | "go.usage"
  | "thread.jump"
  | "thread.prev"
  | "thread.next"
  | "sidebar.filter"
  | "thread.toggleChanges"
  | "thread.stop"
  | "thread.send"
  | "thread.archive"
  | "thread.rename"
  | "thread.pin"
  | "approval.approve"
  | "approval.deny"
  | "board.refresh"
  | "board.fixTop"
  | "board.connections"
  | "board.customize"
  | "sheet.close";

/**
 * Where a shortcut works.
 * global: anywhere. thread: a thread is open. board: the board is open.
 * approval: focus is on an approval card. field: handled by the text field itself (listed, not dispatched).
 * sheet: handled by the open sheet (listed, not dispatched).
 */
export type Scope = "global" | "thread" | "board" | "approval" | "field" | "sheet";

export type Group = "General" | "Go to" | "Thread" | "Approvals" | "Board";

export interface Shortcut {
  id: CommandId;
  label: string;
  group: Group;
  scope: Scope;
  /** Bindings; the first is the one shown. Empty: reachable from the palette only. */
  keys: string[];
  /** Still fires while you're typing in a text field. Off for single keys and ⌥ combinations (AltGr on Windows types with them). */
  inFields?: boolean;
  /** Listed as an action in the command palette. Default true. */
  palette?: boolean;
  /** Extra words the palette matches on. */
  aliases?: string[];
  /** Shown in the shortcuts sheet in place of the keys, for ranges such as ⌘1–9. */
  display?: string;
}

const digits = Array.from({ length: 9 }, (_, i) => `mod+${i + 1}`);

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "palette.open", label: "Search and run commands", group: "General", scope: "global", keys: ["mod+k"], inFields: true, palette: false },
  { id: "shortcuts.open", label: "Keyboard shortcuts", group: "General", scope: "global", keys: ["mod+/", "?"], aliases: ["keys", "help", "hotkeys"] },
  { id: "settings.open", label: "Settings", group: "General", scope: "global", keys: ["mod+,"], inFields: true, aliases: ["notifications", "slack", "webhook", "preferences"] },
  { id: "thread.new", label: "New thread", group: "General", scope: "global", keys: ["mod+alt+n"], aliases: ["create", "start", "task"] },
  { id: "sheet.close", label: "Close a sheet or the palette", group: "General", scope: "sheet", keys: ["escape"], palette: false },

  { id: "go.board", label: "Board", group: "Go to", scope: "global", keys: ["mod+b"], inFields: true, aliases: ["inbox", "home"] },
  { id: "go.usage", label: "Usage", group: "Go to", scope: "global", keys: ["mod+shift+u"], aliases: ["cost", "spend", "tokens", "billing"] },
  { id: "thread.jump", label: "Thread 1 to 9 in the sidebar", group: "Go to", scope: "global", keys: digits, inFields: true, palette: false, display: "mod+1–9" },
  { id: "thread.prev", label: "Previous thread", group: "Go to", scope: "global", keys: ["mod+alt+arrowup"], inFields: true },
  { id: "thread.next", label: "Next thread", group: "Go to", scope: "global", keys: ["mod+alt+arrowdown"], inFields: true },
  { id: "sidebar.filter", label: "Filter the sidebar", group: "Go to", scope: "global", keys: ["/"], aliases: ["find thread"] },

  { id: "thread.send", label: "Send", group: "Thread", scope: "field", keys: ["mod+enter"], palette: false },
  { id: "thread.toggleChanges", label: "Switch between Activity and Changes", group: "Thread", scope: "thread", keys: ["mod+shift+d"], inFields: true, aliases: ["diff", "changes", "activity"] },
  { id: "thread.stop", label: "Stop the agent", group: "Thread", scope: "thread", keys: ["mod+."], inFields: true, aliases: ["cancel", "halt", "interrupt"] },
  { id: "thread.archive", label: "Archive this thread", group: "Thread", scope: "thread", keys: ["mod+alt+backspace"], aliases: ["close", "remove worktree"] },
  { id: "thread.rename", label: "Rename this thread", group: "Thread", scope: "thread", keys: ["f2"], aliases: ["title"] },
  { id: "thread.pin", label: "Pin or unpin this thread", group: "Thread", scope: "thread", keys: [], aliases: ["favourite", "star"] },

  { id: "approval.approve", label: "Allow", group: "Approvals", scope: "approval", keys: ["a"], palette: false },
  { id: "approval.deny", label: "Deny", group: "Approvals", scope: "approval", keys: ["d"], palette: false },

  { id: "board.refresh", label: "Refresh the board", group: "Board", scope: "board", keys: ["r"], aliases: ["reload", "update"] },
  { id: "board.fixTop", label: "Fix the top inbox item", group: "Board", scope: "board", keys: ["f"], aliases: ["agent", "worst problem"] },
  { id: "board.connections", label: "Connections", group: "Board", scope: "global", keys: [], aliases: ["tokens", "connect", "integrations"] },
  { id: "board.customize", label: "Customize the board", group: "Board", scope: "global", keys: [], aliases: ["stack", "accent", "density", "appearance"] },
];

export const BY_ID: Record<CommandId, Shortcut> = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s])) as Record<CommandId, Shortcut>;

const MODS = ["mod", "ctrl", "alt", "shift"] as const;
type Mod = (typeof MODS)[number];

export interface Binding {
  mods: Set<Mod>;
  key: string;
}

export function parseBinding(b: string): Binding {
  const parts = b.toLowerCase().split("+");
  // "mod++" would mean the plus key; none are bound, but keep the parse honest.
  const key = parts.pop() || "+";
  const mods = new Set<Mod>();
  for (const p of parts) {
    if (!(MODS as readonly string[]).includes(p)) throw new Error(`Unknown modifier "${p}" in "${b}"`);
    mods.add(p as Mod);
  }
  return { mods, key };
}

/** The same binding written one way, with `mod` resolved for the platform, for comparing. */
export function canonical(b: string, mac: boolean): string {
  const { mods, key } = parseBinding(b);
  const real = new Set<string>();
  for (const m of mods) real.add(m === "mod" ? (mac ? "meta" : "ctrl") : m);
  return [...["meta", "ctrl", "alt", "shift"].filter((m) => real.has(m)), key].join("+");
}

/** Printable punctuation is matched by the character typed, which already includes Shift. */
const isPunct = (k: string) => k.length === 1 && !/[a-z0-9]/.test(k);

export interface KeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The key part of an event: letters and digits by physical key, everything else by what was typed. */
export function eventKey(e: KeyLike): string {
  const code = e.code ?? "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return e.key.toLowerCase();
}

export function matches(binding: string, e: KeyLike, mac: boolean): boolean {
  const { mods, key } = parseBinding(binding);
  const k = eventKey(e);
  // Shifted punctuation such as "?" arrives as e.key "?", whatever the layout.
  if (isPunct(key)) {
    if (e.key !== key && k !== key) return false;
  } else if (k !== key) return false;
  const want = {
    meta: mac && mods.has("mod"),
    ctrl: (!mac && mods.has("mod")) || mods.has("ctrl"),
    alt: mods.has("alt"),
    shift: mods.has("shift"),
  };
  if (e.metaKey !== want.meta || e.ctrlKey !== want.ctrl || e.altKey !== want.alt) return false;
  return isPunct(key) && !mods.has("shift") ? true : e.shiftKey === want.shift;
}

/** The shortcut an event triggers, if any, among those that can fire in the given scopes. */
export function findShortcut(e: KeyLike, mac: boolean, scopes: ReadonlySet<Scope>, inField: boolean): { shortcut: Shortcut; binding: string } | null {
  for (const s of SHORTCUTS) {
    if (!scopes.has(s.scope)) continue;
    if (inField && !s.inFields) continue;
    for (const b of s.keys) if (matches(b, e, mac)) return { shortcut: s, binding: b };
  }
  return null;
}

const MAC_GLYPH: Record<string, string> = { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
const KEY_NAME: Record<string, [mac: string, other: string]> = {
  enter: ["↩", "Enter"],
  escape: ["Esc", "Esc"],
  arrowup: ["↑", "Up"],
  arrowdown: ["↓", "Down"],
  backspace: ["⌫", "Backspace"],
  f2: ["F2", "F2"],
};

/** Keys as they're shown: `⌥⌘N` on a Mac, `Ctrl+Alt+N` elsewhere. Returned as separate caps. */
export function keyCaps(binding: string, mac: boolean): string[] {
  const parts = binding.split("+");
  const key = parts.pop() || "+";
  const order: Mod[] = mac ? ["ctrl", "alt", "shift", "mod"] : ["mod", "ctrl", "alt", "shift"];
  const caps = order.filter((m) => parts.includes(m)).map((m) => (mac ? MAC_GLYPH[m] : m === "mod" || m === "ctrl" ? "Ctrl" : m === "alt" ? "Alt" : "Shift"));
  const named = KEY_NAME[key];
  caps.push(named ? named[mac ? 0 : 1] : key.toUpperCase());
  return caps;
}

export function formatBinding(binding: string, mac: boolean): string {
  return keyCaps(binding, mac).join(mac ? "" : "+");
}

/** The first binding of a shortcut, formatted, or "" if it has none. */
export function hint(id: CommandId, mac: boolean): string {
  const s = BY_ID[id];
  const b = s.display ?? s.keys[0];
  return b ? formatBinding(b, mac) : "";
}

/** Bindings that would fire together: the same keys in scopes that can be active at once. */
export function clashes(mac: boolean): string[] {
  // A thread and the board are never open together; approval cards are inside a thread.
  const together = (a: Scope, b: Scope) => {
    if (a === b) return true;
    const apart: [Scope, Scope][] = [["thread", "board"], ["approval", "board"]];
    return !apart.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
  };
  const seen: { scope: Scope; id: CommandId; key: string }[] = [];
  const out: string[] = [];
  for (const s of SHORTCUTS) {
    for (const b of s.keys) {
      const key = canonical(b, mac);
      for (const o of seen) {
        if (o.key === key && together(o.scope, s.scope) && o.id !== s.id) out.push(`${key}: ${o.id} and ${s.id}`);
        if (o.key === key && o.id === s.id) out.push(`${key}: listed twice on ${s.id}`);
      }
      seen.push({ scope: s.scope, id: s.id, key });
    }
  }
  return out;
}

export function isMac(): boolean {
  if (typeof navigator === "undefined") return true;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad/i.test(p);
}
