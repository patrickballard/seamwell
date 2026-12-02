// Shared with the browser, so no Node imports here. Storage and sending live in lib/notify/.

export type NotifyEvent = "incident" | "approval" | "finished" | "verify";

export const NOTIFY_EVENTS: { id: NotifyEvent; label: string; hint: string }[] = [
  { id: "incident", label: "A new red problem on the board", hint: "Problems already on the board when you turn this on aren't sent." },
  { id: "approval", label: "An approval waiting for more than 2 minutes", hint: "Only the tool's name is sent, never the command." },
  { id: "finished", label: "An agent finished", hint: "Also when it stops with an error. Not when you stop it." },
  { id: "verify", label: "A fix is verified, or the problem comes back", hint: "From the fixes Seamwell is checking." },
];

export type NotifyEvents = Record<NotifyEvent, boolean>;

export const DEFAULT_EVENTS: NotifyEvents = { incident: true, approval: true, finished: false, verify: true };

/** What the browser sees. The URL is masked like a token. */
export interface NotifySettingsView {
  configured: boolean;
  /** "••••" plus the last four characters, or "". */
  url: string;
  kind: "slack" | "webhook" | null;
  events: NotifyEvents;
  /** Where the URL is stored, in words. */
  storage: string;
  lastSentAt?: number;
  lastError?: string;
}

/** At most one message per signal in this window. */
export const RATE_WINDOW_MS = 30 * 60_000;
/** An approval has waited this long before it's sent. */
export const APPROVAL_WAIT_MS = 2 * 60_000;
