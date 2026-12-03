import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import type { McpServer } from "./fix/mcp";
import type { NewEvent, PermissionMode } from "./types";
import type { Tokens } from "./usage";

/**
 * A minimal Agent Client Protocol (v1) client: JSON-RPC 2.0, one message per line, over the agent's
 * stdin and stdout. One agent process runs each turn: it starts, resumes (or loads) the thread's
 * session, takes one prompt, and exits. Seamwell keeps the transcript itself, so nothing depends on
 * the agent replaying history.
 *
 * Seamwell doesn't offer the agent its own file system or terminal: the agent edits and runs commands
 * with its own tools, inside the worktree. Every permission request comes to `decide`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export const ACP_VERSION = 1;

/** ACP's tool kinds. */
export type ToolKind = "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other";

export interface PermissionAsk {
  /** Seamwell's name for it, matching Claude Code's where one fits, so approval keys and cards read the same. */
  tool: string;
  input: unknown;
  kind: ToolKind;
}

/** allow / deny now, or ask the user. */
export type Verdict = "allow" | "deny" | "ask";

const READS: ReadonlySet<string> = new Set(["read", "search", "think"]);
const EDITS: ReadonlySet<string> = new Set(["edit", "delete", "move"]);

/**
 * What Seamwell's permission modes mean for an ACP agent's request:
 * - full: everything goes through (the worktree is the sandbox).
 * - edits: reading and editing files go through; anything else is refused.
 * - ask: reading and editing go through; commands, fetches and other tools wait for you.
 * - plan: reading goes through, edits are refused, commands wait for you (to explore with).
 *   Leaving plan mode is refused: the plan shows as a card and you approve it in Seamwell.
 */
export function verdict(mode: PermissionMode, kind: string): Verdict {
  if (mode === "full") return "allow";
  if (kind === "switch_mode") return mode === "plan" ? "deny" : "allow";
  if (READS.has(kind)) return "allow";
  if (mode === "plan") return EDITS.has(kind) ? "deny" : "ask";
  if (EDITS.has(kind)) return "allow";
  return mode === "ask" ? "ask" : "deny";
}

function firstPath(locations: any): string | undefined {
  return Array.isArray(locations) && typeof locations[0]?.path === "string" ? locations[0].path : undefined;
}

/** The command an execute call runs, from whatever shape the agent sends. */
function commandOf(raw: any, title?: string): string | undefined {
  const c = raw?.command ?? raw?.cmd ?? raw?.commandLine;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(String).join(" ");
  return title;
}

/** A tool call as Seamwell shows it: Claude Code's tool names where the kind matches, so the cards render the same. */
export function toolOf(call: any, cwd?: string): PermissionAsk {
  const kind: ToolKind = call?.kind ?? "other";
  const raw = call?.rawInput;
  const title: string | undefined = typeof call?.title === "string" ? call.title : undefined;
  const abs = firstPath(call?.locations) ?? raw?.path ?? raw?.file_path ?? raw?.filePath;
  // Paths inside the worktree are shown relative to it.
  const path = cwd && typeof abs === "string" && abs.startsWith(`${cwd}/`) ? abs.slice(cwd.length + 1) : abs;
  switch (kind) {
    case "execute":
      return { tool: "Bash", kind, input: { command: commandOf(raw, title) ?? "", ...(title ? { description: title } : {}) } };
    case "edit":
      return { tool: "Edit", kind, input: { ...(raw && typeof raw === "object" ? raw : {}), file_path: path ?? title ?? "" } };
    case "read":
      return { tool: "Read", kind, input: { file_path: path ?? title ?? "" } };
    case "search":
      return { tool: "Grep", kind, input: raw ?? { pattern: title ?? "" } };
    case "fetch":
      return { tool: "WebFetch", kind, input: raw ?? { url: title ?? "" } };
    default:
      return { tool: title || kind, kind, input: raw ?? {} };
  }
}

/** Text from a tool call's content list (text blocks and diffs), or its raw output. */
function toolOutput(update: any): string {
  const parts: string[] = [];
  for (const c of update?.content ?? []) {
    if (c?.type === "content" && c.content?.type === "text") parts.push(c.content.text);
    else if (c?.type === "diff") parts.push(`${c.path ?? "file"}: ${c.oldText == null ? "created" : "edited"}`);
    else if (c?.type === "terminal") parts.push("[terminal output]");
  }
  if (parts.length) return parts.join("\n");
  const raw = update?.rawOutput;
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw?.output === "string") return raw.output;
  if (typeof raw?.stdout === "string") return raw.stdout + (raw.stderr ? `\n${raw.stderr}` : "");
  return JSON.stringify(raw);
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Token counts from a prompt response's `usage`, in whichever casing the agent uses. */
export function acpTokens(u: any): Tokens | undefined {
  if (!u || typeof u !== "object") return undefined;
  const cached = n(u.cachedReadTokens ?? u.cached_read_tokens ?? u.cachedTokens);
  const input = n(u.inputTokens ?? u.input_tokens);
  const output = n(u.outputTokens ?? u.output_tokens);
  return input || output ? { input, output, ...(cached ? { cached } : {}) } : undefined;
}

/**
 * Turns `session/update` notifications into Seamwell events. Message and thought chunks are joined
 * and sent as one event when something else happens (a tool call, the end of the turn).
 */
export class UpdateMapper {
  private text = "";
  private thought = "";
  private calls = new Map<string, { done: boolean }>();
  /** The session's running cost in dollars, when the agent reports it. */
  costUsd?: number;
  private lastPlan = "";

  constructor(
    private emit: (e: NewEvent) => void,
    private cwd?: string,
  ) {}

  flush() {
    if (this.thought.trim()) this.emit({ kind: "reasoning", text: this.thought.trim() });
    if (this.text.trim()) this.emit({ kind: "text", text: this.text.trim() });
    this.thought = "";
    this.text = "";
  }

  private chunkText(content: any): string {
    if (content?.type === "text") return String(content.text ?? "");
    return "";
  }

  update(u: any) {
    switch (u?.sessionUpdate) {
      case "agent_message_chunk":
        if (this.thought) {
          this.emit({ kind: "reasoning", text: this.thought.trim() });
          this.thought = "";
        }
        this.text += this.chunkText(u.content);
        return;
      case "agent_thought_chunk":
        this.thought += this.chunkText(u.content);
        return;
      case "tool_call": {
        this.flush();
        const id = String(u.toolCallId ?? "");
        if (this.calls.has(id)) return this.toolUpdate(u);
        this.calls.set(id, { done: false });
        const t = toolOf(u, this.cwd);
        this.emit({ kind: "tool_call", tool: t.tool, callId: id, input: t.input });
        this.toolUpdate(u);
        return;
      }
      case "tool_call_update":
        this.flush();
        return this.toolUpdate(u);
      case "plan": {
        const entries: any[] = Array.isArray(u.entries) ? u.entries : [];
        const text = entries.map((e) => `${e.status === "completed" ? "[x]" : e.status === "in_progress" ? "[>]" : "[ ]"} ${e.content}`).join("\n");
        if (text && text !== this.lastPlan) {
          this.lastPlan = text;
          this.flush();
          this.emit({ kind: "status", text: `To do:\n${text}` });
        }
        return;
      }
      case "usage_update":
        if (typeof u.cost?.amount === "number" && (u.cost.currency ?? "USD") === "USD") this.costUsd = u.cost.amount;
        return;
      default:
        return; // user_message_chunk (replays), mode and command updates, and anything newer
    }
  }

  private toolUpdate(u: any) {
    const id = String(u.toolCallId ?? "");
    const call = this.calls.get(id);
    if (u.status !== "completed" && u.status !== "failed") return;
    if (call?.done) return;
    if (!call) {
      // An update for a call the agent never announced: show the call first.
      const t = toolOf(u, this.cwd);
      this.emit({ kind: "tool_call", tool: t.tool, callId: id, input: t.input });
    }
    this.calls.set(id, { done: true });
    const out = toolOutput(u);
    this.emit({ kind: "tool_result", callId: id, output: this.cwd ? out.split(`${this.cwd}/`).join("") : out, isError: u.status === "failed" });
  }
}

/** The result event for a prompt's stop reason. */
export function resultFor(stopReason: string, extra: Partial<NewEvent> = {}): NewEvent {
  switch (stopReason) {
    case "end_turn":
    case "cancelled":
      return { kind: "result", ...extra };
    case "refusal":
      return { kind: "result", isError: true, text: "The agent refused to continue.", ...extra };
    case "max_tokens":
      return { kind: "result", isError: true, text: "The agent hit its output token limit.", ...extra };
    case "max_turn_requests":
      return { kind: "result", isError: true, text: "The agent hit its limit on model requests for one turn.", ...extra };
    default:
      return { kind: "result", ...extra };
  }
}

/** ACP's format for an MCP server in `session/new`: names, and env and headers as lists. */
export function acpServers(servers: Record<string, McpServer>, http: boolean): any[] {
  const out: any[] = [];
  for (const [name, s] of Object.entries(servers)) {
    if (s.type === "stdio") {
      out.push({ name, command: s.command, args: s.args, env: Object.entries(s.env ?? {}).map(([k, v]) => ({ name: k, value: v })) });
    } else if (http) {
      out.push({ type: "http", name, url: s.url, headers: Object.entries(s.headers ?? {}).map(([k, v]) => ({ name: k, value: v })) });
    }
  }
  return out;
}

/** A config option (model, effort, mode) the agent offers, flattened. */
interface Option {
  id: string;
  category?: string;
  values: { value: string; name: string }[];
}

function options(res: any): Option[] {
  const list: any[] = Array.isArray(res?.configOptions) ? res.configOptions : [];
  return list.map((o) => {
    const raw: any[] = Array.isArray(o.options) ? o.options : [];
    // Options may be grouped: [{ group, options: [...] }].
    const flat = raw.flatMap((x) => (Array.isArray(x?.options) ? x.options : [x]));
    return { id: String(o.id), category: o.category, values: flat.map((v) => ({ value: String(v.value ?? v.id), name: String(v.name ?? v.value ?? v.id) })) };
  });
}

/** The value of a config option that matches what you asked for, by id or name, case-insensitively. */
export function pickValue(values: { value: string; name: string }[], want: string | RegExp): string | undefined {
  const test = (s: string) => (typeof want === "string" ? s.toLowerCase() === want.toLowerCase() : want.test(s));
  return values.find((v) => test(v.value))?.value ?? values.find((v) => test(v.name))?.value;
}

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
    public data?: unknown,
  ) {
    super(message);
  }
}

/** JSON-RPC over the child's stdio, in both directions. */
export class Connection {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  closed = false;

  constructor(
    private child: ChildProcess,
    private handlers: {
      notify: (method: string, params: any) => void;
      request: (method: string, params: any) => Promise<any>;
      /** A line that isn't JSON-RPC (some agents log to stdout). */
      noise?: (line: string) => void;
    },
  ) {
    child.stdin?.on("error", () => {});
    readline.createInterface({ input: child.stdout! }).on("line", (line) => this.onLine(line));
    child.on("close", () => {
      this.closed = true;
      for (const w of this.waiting.values()) w.reject(new Error("The agent exited."));
      this.waiting.clear();
    });
  }

  private send(msg: object) {
    if (this.closed || !this.child.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  }

  request<T = any>(method: string, params: object): Promise<T> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: object) {
    this.send({ method, params });
  }

  private onLine(line: string) {
    if (!line.trim()) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      this.handlers.noise?.(line);
      return;
    }
    if (m.method && m.id !== undefined && m.id !== null) {
      // The agent asks us something.
      this.handlers.request(m.method, m.params ?? {}).then(
        (result) => this.send({ id: m.id, result: result ?? null }),
        (e) => this.send({ id: m.id, error: e instanceof RpcError ? { code: e.code, message: e.message } : { code: -32603, message: String(e?.message ?? e) } }),
      );
    } else if (m.method) {
      this.handlers.notify(m.method, m.params ?? {});
    } else if (m.id !== undefined) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.reject(new RpcError(m.error.code ?? -32603, m.error.message ?? "Agent error", m.error.data));
      else w.resolve(m.result);
    }
  }
}

export interface AcpTurn {
  threadId: string;
  label: string;
  login: string;
  /** Extra sign-in help for this agent, added to the sign-in error. */
  note?: string;
  cwd: string;
  prompt: string;
  images: { path: string; type: string }[];
  sessionId?: string;
  permission: PermissionMode;
  model?: string;
  effort?: string;
  servers: Record<string, McpServer>;
  /** Carried-over context for when the session can't be resumed. */
  carryOver?: () => string;
  /** A review: read-only like plan mode, but it isn't asked for a plan. */
  review?: boolean;
}

export interface AcpHooks {
  emit: (e: NewEvent) => void;
  setSession: (id: string) => void;
  /** Ask the user. Resolves true to allow. */
  approve: (tool: string, input: unknown, signal: AbortSignal) => Promise<boolean>;
}

/** Thrown when the agent wants you to sign in first. */
export const AUTH_REQUIRED = -32000;

/** What Seamwell adds in front of a plan-mode prompt, since not every agent has a plan mode of its own. */
export const PLAN_PREFIX =
  "Plan mode: investigate and write a plan. Don't edit files or run anything that changes them. End your turn with the plan as your final message; the user reviews it in Seamwell before any work starts.\n\n";

/**
 * Drives one turn over ACP. Resolves once the prompt finishes (the caller then ends the process).
 * Returns a cancel function through `onCancel` for the Stop button.
 */
export async function driveAcp(child: ChildProcess, t: AcpTurn, hooks: AcpHooks, onCancel: (cancel: () => void) => void): Promise<void> {
  // The last thing Seamwell refused, until the agent says something after it. Some agents end the
  // turn on a refusal without a word, so Seamwell says why it stopped.
  let refused: string | undefined;
  const mapper = new UpdateMapper((e) => {
    if (e.kind === "text") refused = undefined;
    hooks.emit(e);
  }, t.cwd);
  let sessionId: string | undefined;
  /** session/load replays history as updates: Seamwell already has it, so they're dropped. */
  let replaying = false;
  const aborts = new Set<AbortController>();

  const conn = new Connection(child, {
    noise: (line) => hooks.emit({ kind: "status", text: line }),
    notify(method, params) {
      if (method !== "session/update" || replaying) return;
      if (sessionId && params.sessionId && params.sessionId !== sessionId) return;
      mapper.update(params.update);
    },
    async request(method, params) {
      if (method === "session/request_permission") {
        mapper.flush();
        const ask = toolOf(params.toolCall, t.cwd);
        const opts: any[] = Array.isArray(params.options) ? params.options : [];
        const pick = (kinds: string[]) => opts.find((o) => kinds.includes(o.kind))?.optionId;
        const allowId = pick(["allow_once"]) ?? pick(["allow_always"]);
        const denyId = pick(["reject_once"]) ?? pick(["reject_always"]);
        const answer = (allow: boolean) => {
          const optionId = allow ? allowId : denyId;
          return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
        };
        const v = verdict(t.permission, ask.kind);
        if (v !== "ask") {
          if (v === "deny") {
            const why = t.review ? "Reviews are read-only." : t.permission === "plan" ? "Plan mode: no changes until you approve the plan." : "Not allowed in this thread's permission mode.";
            refused = `${ask.tool}${ask.kind === "execute" ? ` (${(ask.input as any).command})` : ""}`;
            hooks.emit({ kind: "status", text: `Refused ${refused}. ${why}` });
          }
          return answer(v === "allow");
        }
        const ac = new AbortController();
        aborts.add(ac);
        try {
          return answer(await hooks.approve(ask.tool, ask.input, ac.signal));
        } finally {
          aborts.delete(ac);
        }
      }
      // Not offered in `initialize`, so a well-behaved agent never asks. Cursor's blocking extensions
      // (cursor/ask_question, cursor/create_plan) and elicitation get the same answer.
      throw new RpcError(-32601, `Seamwell doesn't support ${method}.`);
    },
  });

  onCancel(() => {
    for (const ac of aborts) ac.abort();
    if (sessionId) conn.notify("session/cancel", { sessionId });
  });

  const fail = (e: unknown): never => {
    if (e instanceof RpcError && (e.code === AUTH_REQUIRED || /auth/i.test(e.message))) {
      throw new Error(`${t.label} needs you to sign in. Run \`${t.login}\` in a terminal, sign in, then send your message again.${t.note ? ` ${t.note}` : ""}`);
    }
    throw e;
  };

  const init: any = await conn
    .request("initialize", {
      protocolVersion: ACP_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "seamwell", title: "Seamwell", version: "0.3.0" },
    })
    .catch(fail);
  const caps = init?.agentCapabilities ?? {};
  const http = !!caps.mcpCapabilities?.http;
  const mcpServers = acpServers(t.servers, http);
  const dropped = Object.keys(t.servers).length - mcpServers.length;
  if (dropped > 0) hooks.emit({ kind: "status", text: `${t.label} can't use web-hosted tool servers, so ${dropped === 1 ? "1 wasn't" : `${dropped} weren't`} mounted.` });

  let res: any;
  let prompt = t.prompt;
  if (t.sessionId) {
    const resume = caps.sessionCapabilities?.resume;
    try {
      if (resume) res = await conn.request("session/resume", { sessionId: t.sessionId, cwd: t.cwd, mcpServers });
      else if (caps.loadSession) {
        replaying = true;
        res = await conn.request("session/load", { sessionId: t.sessionId, cwd: t.cwd, mcpServers });
        replaying = false;
      }
      if (res !== undefined) sessionId = t.sessionId;
    } catch (e) {
      replaying = false;
      if (e instanceof RpcError && e.code === AUTH_REQUIRED) fail(e);
      hooks.emit({ kind: "status", text: `Couldn't reopen ${t.label}'s earlier session (${e instanceof Error ? e.message : String(e)}), so it starts a new one with a summary of this thread.` });
    }
    if (!sessionId && t.carryOver) prompt = `${t.carryOver()}\n\n## What to do now\n${prompt}`;
  }
  if (!sessionId) {
    res = await conn.request("session/new", { cwd: t.cwd, mcpServers }).catch(fail);
    sessionId = String(res?.sessionId ?? "");
    if (!sessionId) throw new Error(`${t.label} didn't start a session.`);
  }
  hooks.setSession(sessionId);
  hooks.emit({ kind: "status", text: `${t.label} started${t.model ? ` · ${t.model}` : ""}` });

  await applySettings(conn, sessionId, res, t, hooks.emit);

  const content: any[] = [{ type: "text", text: t.permission === "plan" && !t.review ? PLAN_PREFIX + prompt : prompt }];
  if (t.images.length) {
    if (init?.agentCapabilities?.promptCapabilities?.image) {
      for (const img of t.images) content.push({ type: "image", mimeType: img.type, data: fs.readFileSync(img.path).toString("base64") });
    } else {
      hooks.emit({ kind: "status", text: `${t.label} doesn't take images, so ${t.images.length === 1 ? "the image wasn't" : `the ${t.images.length} images weren't`} sent.` });
    }
  }

  const out: any = await conn.request("session/prompt", { sessionId, prompt: content });
  mapper.flush();
  if (refused && !t.review) {
    const how = t.permission === "plan" ? "Approve the plan to let it make changes" : "Switch this thread to Ask me to approve commands one by one";
    hooks.emit({ kind: "status", text: `${t.label} stopped after Seamwell refused ${refused}. ${how}, then send a message to carry on.` });
  }
  hooks.emit(
    resultFor(String(out?.stopReason ?? "end_turn"), {
      ...(mapper.costUsd !== undefined ? { costUsd: mapper.costUsd } : {}),
      ...(acpTokens(out?.usage) ? { tokens: acpTokens(out?.usage) } : {}),
      ...(t.model ? { model: t.model } : {}),
    }),
  );
}

/** Sets the model, effort and plan mode the thread asks for, using whatever the agent offers. */
async function applySettings(conn: Connection, sessionId: string, res: any, t: AcpTurn, emit: (e: NewEvent) => void) {
  const opts = options(res);
  const byCat = (c: string) => opts.find((o) => o.category === c);
  const set = async (o: Option, value: string) => conn.request("session/set_config_option", { sessionId, configId: o.id, value });
  const warn = (what: string, e?: unknown) =>
    emit({ kind: "status", text: `Couldn't set ${what}${e instanceof Error ? ` (${e.message})` : ""}, so ${t.label} uses its own setting.` });

  if (t.model) {
    const o = byCat("model");
    const v = o && pickValue(o.values, t.model);
    try {
      if (o && v) await set(o, v);
      else if (Array.isArray(res?.models?.availableModels)) {
        const m = res.models.availableModels.find((x: any) => [x.modelId, x.name].some((s) => String(s).toLowerCase() === t.model!.toLowerCase()));
        if (m) await conn.request("session/set_model", { sessionId, modelId: m.modelId });
        else warn(`the model to ${t.model}: it offers ${res.models.availableModels.map((x: any) => x.modelId).join(", ")}`);
      } else warn(`the model to ${t.model}${o ? `: it offers ${o.values.map((x) => x.value).join(", ")}` : ""}`);
    } catch (e) {
      warn(`the model to ${t.model}`, e);
    }
  }
  if (t.effort) {
    const o = byCat("thought_level");
    const v = o && pickValue(o.values, t.effort);
    try {
      if (o && v) await set(o, v);
      else warn(`reasoning effort to ${t.effort}`);
    } catch (e) {
      warn(`reasoning effort to ${t.effort}`, e);
    }
  }
  if (t.permission === "plan") {
    // Its own plan mode where it has one. Seamwell refuses edits in plan mode either way.
    const o = byCat("mode");
    const v = o && pickValue(o.values, /plan/i);
    const modes: any[] = Array.isArray(res?.modes?.availableModes) ? res.modes.availableModes : [];
    const m = modes.find((x) => /plan/i.test(String(x.id)) || /plan/i.test(String(x.name)));
    try {
      if (o && v) await set(o, v);
      else if (m) await conn.request("session/set_mode", { sessionId, modeId: m.id });
    } catch {
      // Not fatal: the permission answers keep it read-only.
    }
  }
}
