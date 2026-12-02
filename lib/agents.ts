import { execFile } from "node:child_process";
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
  args(o: TurnOptions): string[];
  parse(line: string, emit: (e: NewEvent) => void, setSession: (id: string) => void): void;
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
  args({ sessionId, permission, mcpConfigPath, approvalTool }) {
    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    args.push("--permission-mode", permission === "full" ? "bypassPermissions" : "acceptEdits");
    if (mcpConfigPath) args.push("--mcp-config", mcpConfigPath, "--strict-mcp-config");
    // "ask": edits go through, anything else that needs permission is sent to Seamwell's approval tool.
    if (permission === "ask" && approvalTool) args.push("--permission-prompt-tool", approvalTool);
    if (sessionId) args.push("--resume", sessionId);
    return args;
  },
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
          else if (c.type === "tool_use") emit({ kind: "tool_call", tool: c.name, callId: c.id, input: c.input });
        }
        break;
      case "user":
        for (const c of m.message?.content ?? []) {
          if (c.type === "tool_result") {
            emit({ kind: "tool_result", callId: c.tool_use_id, output: contentToText(c.content), isError: !!c.is_error });
          }
        }
        break;
      case "result":
        emit({
          kind: "result",
          text: m.subtype === "success" ? undefined : String(m.result ?? m.subtype),
          isError: !!m.is_error,
          costUsd: typeof m.total_cost_usd === "number" ? m.total_cost_usd : undefined,
          durationMs: m.duration_ms,
          tokens: claudeTokens(m.usage),
          model: claudeModel(m.modelUsage),
        });
        break;
    }
  },
};

/**
 * Codex: `codex exec --json`, resumed with `codex exec resume <thread>`.
 * Written against the documented `exec --json` event shapes; not yet run against a live install.
 */
const codex: AgentAdapter = {
  id: "codex",
  label: "Codex",
  bin: binPath(process.env.SEAMWELL_CODEX_BIN, "codex"),
  args({ sessionId, permission }) {
    const args = ["exec", "--json"];
    // Codex has no external approval hook in exec mode, so "ask" runs like "edits" (workspace-write sandbox).
    args.push(permission === "full" ? "--dangerously-bypass-approvals-and-sandbox" : "--full-auto");
    if (sessionId) args.push("resume", sessionId);
    args.push("-");
    return args;
  },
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
