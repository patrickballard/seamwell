import type { InboxItem } from "../board/types";
import { APPROVAL_WAIT_MS, RATE_WINDOW_MS } from "../notify-types";
import { pending } from "../pending";
import { bus } from "../runtime";
import { allThreads, getThread } from "../store";
import { triagedBoard } from "../triage";
import { appUrl, events, readState, webhookUrl, writeState, type NotifyState } from "./config";
import { RateLimiter } from "./limiter";
import {
  approvalMessage,
  finishedMessage,
  incidentMessage,
  isSlackUrl,
  redact,
  slackPayload,
  verifyMessage,
  webhookPayload,
  type NotifyMessage,
} from "./payload";

/**
 * Sends notifications from the server, so they arrive with no browser tab open. A turn ending
 * comes straight off the event bus; everything else is checked every 15 seconds, and the board
 * once a minute (and only while red problems are being sent). Nothing runs until a URL is saved.
 */

const TICK_MS = 15_000;
const BOARD_MS = 60_000;

interface Notifier {
  limiter: RateLimiter;
  state: NotifyState;
  /** Approval id → when it was first seen waiting. */
  waitingSince: Map<string, number>;
  /** Approvals already sent (or skipped), so each is considered once. */
  handled: Set<string>;
  /** Thread id → its last verification state. Unset until the first check. */
  verify?: Map<string, string>;
  lastBoard: number;
  busy: boolean;
  lastSentAt?: number;
  lastError?: string;
}

const g = globalThis as unknown as { __swNotifier?: Notifier };

function notifier(): Notifier {
  if (!g.__swNotifier) {
    const state = readState();
    g.__swNotifier = {
      limiter: new RateLimiter(RATE_WINDOW_MS, state.sent),
      state,
      waitingSince: new Map(),
      handled: new Set(),
      lastBoard: 0,
      busy: false,
    };
  }
  return g.__swNotifier;
}

export function status() {
  const n = g.__swNotifier;
  return { lastSentAt: n?.lastSentAt, lastError: n?.lastError };
}

function save(n: Notifier, now: number) {
  n.limiter.prune(now);
  n.state.sent = n.limiter.toJSON();
  writeState(n.state);
}

/** Posts one message. Errors come back in words, without the URL. */
export async function deliver(m: NotifyMessage, url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const payload = isSlackUrl(url) ? slackPayload(m) : webhookPayload(m);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Seamwell" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const text = redact(await res.text().catch(() => ""), 80);
    return { ok: false, error: `The webhook answered ${res.status}${text ? `: ${text}` : ""}.` };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { ok: false, error: name === "TimeoutError" ? "The webhook didn't answer within 10 seconds." : "Couldn't reach the webhook." };
  }
}

async function send(m: NotifyMessage) {
  const url = webhookUrl();
  if (!url) return;
  const n = notifier();
  const r = await deliver(m, url);
  if (r.ok) {
    n.lastSentAt = Date.now();
    n.lastError = undefined;
  } else n.lastError = r.error;
}

const signalOf = (i: InboxItem) => i.signal ?? `${i.service}:${i.id}`;

/**
 * Red problems that weren't there last time, minus any sent in the last 30 minutes. The first look
 * only records what's there, so turning notifications on doesn't send the whole board.
 */
export function newRed(seen: string[] | undefined, inbox: InboxItem[], limiter: RateLimiter, now: number): { send: InboxItem[]; seen: string[] } {
  const red = inbox.filter((i) => i.tone === "bad");
  const current = [...new Set(red.map(signalOf))];
  if (!seen) return { send: [], seen: current };
  const before = new Set(seen);
  const send = red.filter((i) => !before.has(signalOf(i)) && limiter.take(`incident:${signalOf(i)}`, now));
  return { send, seen: current };
}

async function checkBoard(n: Notifier, now: number) {
  if (now - n.lastBoard < BOARD_MS) return;
  n.lastBoard = now;
  const data = await triagedBoard();
  const r = newRed(n.state.seenRed, data.inbox, n.limiter, now);
  n.state.seenRed = r.seen;
  if (r.send.length) await send(incidentMessage(r.send, appUrl(), now));
  save(n, now);
}

function checkApprovals(n: Notifier, now: number, on: boolean) {
  const out: NotifyMessage[] = [];
  for (const id of [...n.waitingSince.keys()]) if (!pending.has(id)) n.waitingSince.delete(id);
  for (const id of [...n.handled]) if (!pending.has(id)) n.handled.delete(id);
  for (const p of pending.values()) {
    if (!n.waitingSince.has(p.id)) n.waitingSince.set(p.id, now);
    const waited = now - n.waitingSince.get(p.id)!;
    if (waited < APPROVAL_WAIT_MS || n.handled.has(p.id)) continue;
    n.handled.add(p.id);
    const t = getThread(p.threadId);
    if (on && t && n.limiter.take(`approval:${t.id}`, now)) out.push(approvalMessage(t, p.tool, waited, appUrl(), now));
  }
  return out;
}

function checkVerify(n: Notifier, now: number, on: boolean) {
  const out: NotifyMessage[] = [];
  const first = !n.verify;
  const known = (n.verify ??= new Map());
  for (const t of allThreads()) {
    const state = t.verify?.state;
    if (!state) continue;
    const before = known.get(t.id);
    known.set(t.id, state);
    if (first || before === state || (state !== "fixed" && state !== "still")) continue;
    if (on && n.limiter.take(`verify:${t.id}:${state}`, now)) out.push(verifyMessage(t, before, appUrl(), now));
  }
  return out;
}

export async function tick(now = Date.now()) {
  const n = notifier();
  if (n.busy) return;
  n.busy = true;
  try {
    if (!webhookUrl()) {
      n.waitingSince.clear();
      return;
    }
    const on = events();
    const messages = [...checkApprovals(n, now, on.approval), ...checkVerify(n, now, on.verify)];
    for (const m of messages) await send(m);
    if (messages.length) save(n, now);
    if (on.incident) await checkBoard(n, now).catch(() => {});
    // Off: forget what was seen, so turning it back on doesn't send what's already there.
    else if (n.state.seenRed) {
      n.state.seenRed = undefined;
      save(n, now);
    }
  } finally {
    n.busy = false;
  }
}

function onTurnEnd(id: string) {
  // The thread's final status is written just after the event, so look a moment later.
  setTimeout(() => {
    const t = getThread(id);
    if (!t || !webhookUrl() || !events().finished) return;
    // Stopped by you, or interrupted: you already know.
    if (t.status !== "idle" && t.status !== "error") return;
    const n = notifier();
    const now = Date.now();
    if (!n.limiter.take(`finished:${id}`, now)) return;
    save(n, now);
    void send(finishedMessage(t, appUrl(), now));
  }, 100);
}

const gs = globalThis as unknown as { __swNotifierStarted?: boolean };

/** Starts the notifier once per server. Safe to call from anywhere. */
export function startNotifier() {
  if (gs.__swNotifierStarted) return;
  gs.__swNotifierStarted = true;
  bus.on("turn-end", onTurnEnd);
  const timer = setInterval(() => void tick().catch(() => {}), TICK_MS);
  timer.unref?.();
}
