import { toolName } from "../board/catalog";
import type { InboxItem } from "../board/types";
import type { NotifyEvent } from "../notify-types";
import type { Thread } from "../types";

/**
 * What a notification says, and how it's shaped for Slack or a plain webhook. Messages carry a
 * title, the tools involved, the impact and a link back to Seamwell. Never tokens, diffs, stack
 * traces, commands or other raw service data: every piece of text goes through `redact`, which
 * keeps one short line and blanks anything that looks like a secret.
 */
export interface NotifyMessage {
  event: NotifyEvent | "test";
  /** Rate-limit key: one message per key per window. */
  key: string;
  /** What happened, written by Seamwell: "Fix verified". */
  headline: string;
  /** What it happened to: an inbox item or thread title. Redacted. */
  title: string;
  /** One more sentence, written by Seamwell. Redacted. */
  detail?: string;
  tools: string[];
  /** "38 users", "$348 at risk". Redacted. */
  impact?: string;
  link: string;
  at: number;
}

const SECRETS: RegExp[] = [
  /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\b(?:sntrys|sntryu|phx|phc|glpat|vercel|lsk|rpa|hf|r8)_[A-Za-z0-9_-]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bbearer\s+\S+/gi,
  /\b(?:token|apikey|api_key|access_key|password|passwd|secret)\s*[:=]\s*\S+/gi,
  /https?:\/\/[^\s/@]+:[^\s/@]+@\S+/g,
  /https:\/\/hooks\.slack\.com\/\S+/g,
  // Long runs of letters and digits are keys more often than words.
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g,
];

/** One short line of plain text with anything secret-looking replaced. */
export function redact(text: string | undefined, max = 160): string {
  if (!text) return "";
  // Only the first line: stack traces, logs and diffs start on the second.
  let s = text.split(/\r?\n/)[0];
  // A trace squeezed onto one line still starts with "at fn (file:line)".
  s = s.replace(/\s+at\s+\S+\s*\(?[^)\s]*:\d+:\d+\)?.*$/, "");
  s = s.replace(/[\u0000-\u001f\u007f]/g, " ");
  for (const re of SECRETS) s = s.replace(re, "[hidden]");
  s = s.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const SAFE_TOOL = /^[\w .()-]{1,40}$/;

/** A message, made safe: every field redacted, tools limited to plain names. */
export function finalize(m: NotifyMessage): NotifyMessage {
  return {
    ...m,
    headline: redact(m.headline, 80),
    title: redact(m.title, 160),
    detail: m.detail ? redact(m.detail, 200) : undefined,
    impact: m.impact ? redact(m.impact, 60) : undefined,
    tools: [...new Set(m.tools.map((t) => redact(t, 40)).filter((t) => SAFE_TOOL.test(t)))].slice(0, 6),
  };
}

// ---------- Messages ----------

const AGENT: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

export function incidentMessage(items: InboxItem[], appUrl: string, now: number): NotifyMessage {
  const top = items[0];
  const tools = [...new Set(items.map((i) => toolName(i.service)))];
  const more = items.length - 1;
  return {
    event: "incident",
    key: `incident:${items.map((i) => i.signal ?? `${i.service}:${i.id}`).sort().join(",")}`,
    headline: items.length > 1 ? `${items.length} new problems on the board` : "New problem on the board",
    title: top.title,
    detail: more > 0 ? `And ${more} more in ${tools.length > 1 ? tools.join(", ") : tools[0]}.` : undefined,
    tools,
    impact: top.impact?.reason,
    link: `${appUrl}/`,
    at: now,
  };
}

export function approvalMessage(t: Pick<Thread, "id" | "title" | "agent">, tool: string, waitedMs: number, appUrl: string, now: number): NotifyMessage {
  const mins = Math.max(2, Math.round(waitedMs / 60_000));
  return {
    event: "approval",
    key: `approval:${t.id}`,
    headline: `${AGENT[t.agent] ?? t.agent} is waiting for your approval`,
    title: t.title,
    detail: `It has waited ${mins} minutes to use ${/^[\w.-]{1,60}$/.test(tool) ? tool : "a tool"}.`,
    tools: [],
    link: `${appUrl}/#${t.id}`,
    at: now,
  };
}

export function finishedMessage(t: Pick<Thread, "id" | "title" | "agent" | "status" | "source" | "costUsd">, appUrl: string, now: number): NotifyMessage {
  const failed = t.status === "error";
  return {
    event: "finished",
    key: `finished:${t.id}`,
    headline: failed ? `${AGENT[t.agent] ?? t.agent} stopped with an error` : `${AGENT[t.agent] ?? t.agent} finished`,
    title: t.title,
    detail: t.costUsd > 0 ? `Cost so far: $${t.costUsd.toFixed(2)} (API-equivalent).` : undefined,
    tools: t.source ? [toolName(t.source.service)] : [],
    link: `${appUrl}/#${t.id}`,
    at: now,
  };
}

export function verifyMessage(t: Pick<Thread, "id" | "title" | "source" | "verify">, before: string | undefined, appUrl: string, now: number): NotifyMessage {
  const state = t.verify?.state;
  const headline = state === "fixed" ? "Fix verified" : before === "fixed" ? "The problem came back" : "Still happening after the fix";
  return {
    event: "verify",
    key: `verify:${t.id}`,
    headline,
    title: t.source?.title ?? t.title,
    detail: t.verify?.reason,
    tools: t.source ? [toolName(t.source.service)] : [],
    link: `${appUrl}/#${t.id}`,
    at: now,
  };
}

export function testMessage(appUrl: string, now: number): NotifyMessage {
  return {
    event: "test",
    key: "test",
    headline: "Test from Seamwell",
    title: "Notifications are working",
    detail: "You'll get messages here for the events you ticked.",
    tools: [],
    link: `${appUrl}/`,
    at: now,
  };
}

// ---------- Payloads ----------

/** Slack shows text as markup: escape it so service data can't ping @channel or add links. */
export function slackEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function fallbackText(m: NotifyMessage): string {
  return [m.headline, m.title, m.impact, m.detail].filter(Boolean).join(" · ");
}

/** Block Kit, with plain fallback text for notifications and old clients. Slack decodes &amp;, &lt; and &gt; in every text field. */
export function slackPayload(raw: NotifyMessage) {
  const m = finalize(raw);
  const facts = [m.tools.length ? `*Tools:* ${slackEscape(m.tools.join(", "))}` : "", m.impact ? `*Impact:* ${slackEscape(m.impact)}` : ""].filter(Boolean);
  return {
    text: slackEscape(fallbackText(m)),
    blocks: [
      { type: "header", text: { type: "plain_text", text: slackEscape(m.headline), emoji: false } },
      { type: "section", text: { type: "plain_text", text: slackEscape(m.title || m.headline), emoji: false } },
      ...(m.detail ? [{ type: "context", elements: [{ type: "plain_text", text: slackEscape(m.detail), emoji: false }] }] : []),
      ...(facts.length ? [{ type: "section", fields: facts.map((text) => ({ type: "mrkdwn", text })) }] : []),
      { type: "context", elements: [{ type: "mrkdwn", text: `<${m.link}|Open in Seamwell>` }] },
    ],
  };
}

/** Plain JSON for any other webhook. */
export function webhookPayload(raw: NotifyMessage) {
  const m = finalize(raw);
  return {
    source: "seamwell",
    event: m.event,
    headline: m.headline,
    title: m.title,
    ...(m.detail ? { detail: m.detail } : {}),
    tools: m.tools,
    ...(m.impact ? { impact: m.impact } : {}),
    link: m.link,
    at: new Date(m.at).toISOString(),
    text: fallbackText(m),
  };
}

export function isSlackUrl(url: string): boolean {
  try {
    return new URL(url).hostname === "hooks.slack.com";
  } catch {
    return false;
  }
}

/** HTTPS anywhere, or plain HTTP to this machine (a local relay). Returns an error in words, or null. */
export function checkUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "That isn't a URL. It should start with https://.";
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return "Use an https:// URL.";
  if (u.username || u.password) return "Put credentials in the URL's path or query, not before the host.";
  if (isSlackUrl(url) && !u.pathname.startsWith("/services/") && !u.pathname.startsWith("/triggers/") && !u.pathname.startsWith("/workflows/")) {
    return "That doesn't look like a Slack incoming-webhook URL. It should start with https://hooks.slack.com/services/.";
  }
  return null;
}
