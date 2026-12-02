import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentId, AgentInfo, NewEvent, PermissionMode } from "./types";
import { claudeModel, claudeTokens, codexTokens } from "./usage";

const run = promisify(execFile);

/** Bare names are looked up on PATH; relative paths are resolved from where the server started, not the worktree. */
export function binPath(envVar: string | undefined, fallback: string) {
  if (!envVar) return fallback;
  return envVar.includes("/") ? path.resolve(envVar) : envVar;
}

export interface TurnOptions {
  prompt: string;
  sessionId?: string;
  permission: PermissionMode;
  /** JSON file of MCP servers to mount (and nothing else). */
  mcpConfigPath?: string;
  /** MCP tool that answers permission prompts. */
  approvalTool?: string;
  /** Model id or alias. Unset: the agent's own default. */
  model?: string;
  /** Reasoning effort. Unset: the agent's own default. */
  effort?: string;
  /** Dollars left under the thread's spend cap, for agents with a native budget flag. */
  budgetUsd?: number;
  /** Images for this message, for agents that take them as file arguments. */
  imagePaths?: string[];
}

/** One message for the agent: text plus any images, with their absolute paths. */
export interface TurnInput {
  prompt: string;
  images?: { path: string; type: string }[];
}

/**
 * An adapter launches the user's own installed agent CLI headlessly and turns its
 * JSON-lines output into Seamwell's normalised events. The prompt goes in on stdin.
 */
export interface AgentAdapter {
  id: AgentId;
  label: string;
  bin: string;
  /** True when each turn's reported cost is the session total so far, not that turn alone. */
  costIsCumulative?: boolean;
  /** Whether results carry a dollar cost, so a spend cap can work. */
  reportsCost?: boolean;
  /** Supports the "plan" permission mode. */
  supportsPlan?: boolean;
  /**
   * stdin takes one JSON message per line and stays open until the turn's result, so more messages
   * can be sent while the agent works (steering). Otherwise the prompt is written and stdin closed.
   */
  streamInput?: boolean;
  args(o: TurnOptions): string[];
  /** What to write to stdin for one message. */
  input(m: TurnInput): string;
  parse(line: string, emit: (e: NewEvent) => void, setSession: (id: string) => void): void;
}

/** Claude Code's permission mode for each of Seamwell's. */
export function claudePermissionMode(p: PermissionMode): string {
  return p === "full" ? "bypassPermissions" : p === "plan" ? "plan" : "acceptEdits";
}

/** Whether a mode sends permission prompts to Seamwell's approval tool (Claude Code only). */
export function usesApprovals(p: PermissionMode): boolean {
  return p === "ask" || p === "plan";
}

/**
 * A user message in Claude Code's stream-json input format. Images go in as base64 content blocks,
 * so the model sees them directly, with no tool call and no file access outside the worktree.
 */
export function claudeUserMessage(m: TurnInput, read: (p: string) => Buffer = (p) => fs.readFileSync(p)): string {
  const content: unknown[] = [{ type: "text", text: m.prompt }];
  for (const img of m.images ?? []) {
    content.push({ type: "image", source: { type: "base64", media_type: img.type, data: read(img.path).toString("base64") } });
  }
  return JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null });
}

/* eslint-disable @typescript-eslint/no-explicit-any */

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image]" : JSON.stringify(c)))
      .join("\n");
  }
  return content == null ? "" : JSON.stringify(content);
}

/** Claude Code: `claude -p --output-format stream-json --verbose`, resumed with `--resume <session>`. */
/** Demo mode runs a scripted stand-in (bin/demo-agent.cjs) unless a real agent binary is named. */
const DEMO_AGENT = process.env.SEAMWELL_DEMO === "1" && !process.env.SEAMWELL_CLAUDE_BIN ? process.env.SEAMWELL_DEMO_AGENT : undefined;

const claude: AgentAdapter = {
  id: "claude",
  label: DEMO_AGENT ? "Demo agent" : "Claude Code",
  bin: DEMO_AGENT ? binPath(DEMO_AGENT, "claude") : binPath(process.env.SEAMWELL_CLAUDE_BIN, "claude"),
  costIsCumulative: true,
  reportsCost: true,
  supportsPlan: true,
  streamInput: true,
  args({ sessionId, permission, mcpConfigPath, approvalTool, model, effort, budgetUsd }) {
    // stream-json input carries images as content blocks and lets Seamwell send more messages mid-turn.
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json"];
    args.push("--permission-mode", claudePermissionMode(permission));
    if (mcpConfigPath) args.push("--mcp-config", mcpConfigPath, "--strict-mcp-config");
    // "ask": edits go through, anything else that needs permission is sent to Seamwell's approval tool.
    // "plan": the same, so exploring commands can be approved; the plan itself is caught from the stream.
    if (usesApprovals(permission) && approvalTool) args.push("--permission-prompt-tool", approvalTool);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    // Claude Code stops the run itself when this run's spend reaches what's left of the cap.
    if (budgetUsd !== undefined) args.push("--max-budget-usd", budgetUsd.toFixed(2));
    if (sessionId) args.push("--resume", sessionId);
    return args;
  },
  input: (m) => claudeUserMessage(m),
  parse(line, emit, setSession) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      emit({ kind: "status", text: line });
      return;
    }
    if (typeof m.session_id === "string") setSession(m.session_id);
    switch (m.type) {
      case "system":
        if (m.subtype === "init") emit({ kind: "status", text: `${claude.label} started${m.model ? ` · ${m.model}` : ""}` });
        break;
      case "assistant":
        for (const c of m.message?.content ?? []) {
          if (c.type === "text" && c.text?.trim()) emit({ kind: "text", text: c.text });
          else if (c.type === "thinking" && c.thinking?.trim()) emit({ kind: "reasoning", text: c.thinking });
          else if (c.type === "tool_use" && c.name === "ExitPlanMode" && !m.parent_tool_use_id) {
            // Plan mode: the plan arrives as ExitPlanMode's input. Shown as a plan card, not a tool call.
            emit({ kind: "plan", callId: c.id, text: typeof c.input?.plan === "string" ? c.input.plan : undefined });
          } else if (c.type === "tool_use") emit({ kind: "tool_call", tool: c.name, callId: c.id, input: c.input });
        }
        break;
      case "user":
        for (const c of m.message?.content ?? []) {
          if (c.type === "tool_result") {
            emit({ kind: "tool_result", callId: c.tool_use_id, output: contentToText(c.content), isError: !!c.is_error });
          }
        }
        break;
      case "result": {
        const budget = m.subtype === "error_max_budget_usd";
        emit({
          kind: "result",
          text: m.subtype === "success" || budget ? undefined : String(m.result ?? m.subtype),
          isError: !!m.is_error || budget,
          reason: budget ? "budget" : undefined,
          costUsd: typeof m.total_cost_usd === "number" ? m.total_cost_usd : undefined,
          durationMs: m.duration_ms,
          tokens: claudeTokens(m.usage),
          model: claudeModel(m.modelUsage),
        });
        break;
      }
    }
  },
};

/**
 * Codex: `codex exec --json`, resumed with `codex exec resume <thread>`.
 * Written against the documented `exec --json` event shapes; not yet run against a live install.
 * Its JSON output reports tokens but no dollar cost, so a spend cap can't be enforced for it.
 */
const codex: AgentAdapter = {
  id: "codex",
  label: "Codex",
  bin: binPath(process.env.SEAMWELL_CODEX_BIN, "codex"),
  args({ sessionId, permission, model, effort, imagePaths }) {
    const args = ["exec", "--json"];
    // Codex has no external approval hook in exec mode, so "ask" runs like "edits" (workspace-write sandbox).
    args.push(permission === "full" ? "--dangerously-bypass-approvals-and-sandbox" : "--full-auto");
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);
    if (sessionId) args.push("resume", sessionId);
    args.push("-");
    // Images go last, one `--image=<path>` each, so a list-taking flag can't swallow the prompt argument.
    for (const p of imagePaths ?? []) args.push(`--image=${p}`);
    return args;
  },
  input: (m) => m.prompt,
  parse(line, emit, setSession) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      emit({ kind: "status", text: line });
      return;
    }
    const item = m.item ?? {};
    switch (m.type) {
      case "thread.started":
        if (m.thread_id) setSession(m.thread_id);
        emit({ kind: "status", text: "Codex started" });
        break;
      case "item.started":
        if (item.type === "command_execution") {
          emit({ kind: "tool_call", tool: "shell", callId: item.id, input: { command: item.command } });
        }
        break;
      case "item.completed":
        switch (item.type) {
          case "agent_message":
            emit({ kind: "text", text: item.text });
            break;
          case "reasoning":
            emit({ kind: "reasoning", text: item.text });
            break;
          case "command_execution":
            emit({
              kind: "tool_result",
              callId: item.id,
              output: item.aggregated_output ?? "",
              isError: typeof item.exit_code === "number" && item.exit_code !== 0,
            });
            break;
          case "file_change":
            emit({ kind: "tool_call", tool: "apply_patch", callId: item.id, input: { changes: item.changes } });
            break;
          case "mcp_tool_call":
            emit({ kind: "tool_call", tool: `${item.server}.${item.tool}`, callId: item.id, input: item.arguments });
            break;
          case "error":
            emit({ kind: "error", text: item.message });
            break;
        }
        break;
      case "turn.completed":
        emit({ kind: "result", tokens: codexTokens(m.usage) });
        break;
      case "turn.failed":
        emit({ kind: "error", text: m.error?.message ?? "Turn failed" });
        break;
      case "error":
        emit({ kind: "error", text: m.message ?? "Codex error" });
        break;
    }
  },
};

export const ADAPTERS: Record<AgentId, AgentAdapter> = { claude, codex };

export function isAgentId(v: unknown): v is AgentId {
  return typeof v === "string" && v in ADAPTERS;
}

export async function detectAgents(): Promise<AgentInfo[]> {
  return Promise.all(
    Object.values(ADAPTERS).map(async (a) => {
      try {
        const { stdout } = await run(a.bin, ["--version"], { timeout: 5000 });
        return { id: a.id, label: a.label, installed: true, version: stdout.trim().split("\n")[0] };
      } catch {
        return { id: a.id, label: a.label, installed: false };
      }
    }),
  );
}
