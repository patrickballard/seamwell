import fs from "node:fs";
import path from "node:path";
import { AGENTS, type AgentCaps, caps } from "./agent-info";
import type { AgentId, AgentInfo, NewEvent, PermissionMode } from "./types";
import { execToolAsync, relPath } from "./platform";
import { claudeModel, claudeTokens, codexTokens } from "./usage";

/**
 * Bare names are looked up on PATH (lib/platform.ts); relative paths are resolved from where the
 * server started, not the worktree. Windows paths may use either slash.
 */
export function binPath(envVar: string | undefined, fallback: string, platform: NodeJS.Platform = process.platform) {
  if (!envVar) return fallback;
  return envVar.includes("/") || (platform === "win32" && envVar.includes("\\")) ? path.resolve(envVar) : envVar;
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
 * An adapter launches the user's own installed agent CLI. Headless adapters turn its JSON-lines
 * output into Seamwell's normalised events, with the prompt on stdin. ACP adapters (`acp: true`)
 * only say how to start the agent's ACP server; lib/acp.ts does the rest.
 */
export interface AgentAdapter {
  id: AgentId;
  label: string;
  bin: string;
  caps: AgentCaps;
  /** Speaks the Agent Client Protocol: `args` starts its ACP server. */
  acp?: boolean;
  /** True when each turn's reported cost is the session total so far, not that turn alone. */
  costIsCumulative?: boolean;
  /** True when each turn's reported tokens are the session totals so far. */
  tokensAreCumulative?: boolean;
  args(o: TurnOptions): string[];
  /** Headless: what to write to stdin for one message. */
  input?(m: TurnInput): string;
  /** Headless: one line of the agent's output. */
  /** `cwd` is the thread's worktree, so paths can be shown relative to it. */
  parse?(line: string, emit: (e: NewEvent) => void, setSession: (id: string) => void, cwd?: string): void;
}

/** Claude Code's permission mode for each of Seamwell's. */
export function claudePermissionMode(p: PermissionMode): string {
  return p === "full" ? "bypassPermissions" : p === "plan" ? "plan" : "acceptEdits";
}

/** Whether a mode sends Claude Code's permission prompts to Seamwell's approval tool. */
export function usesApprovals(p: PermissionMode): boolean {
  return p === "ask" || p === "plan";
}

/** The permission mode a thread gets for an agent: modes it can't do fall back to "edits". */
export function permissionFor(agent: AgentId, p: unknown): PermissionMode {
  const c = AGENTS[agent].caps;
  if (p === "full") return "full";
  if (p === "ask" && c.approvals) return "ask";
  if (p === "plan" && c.plan) return "plan";
  return "edits";
}

/**
 * The mode a thread's work carries over in. "Edits only" on Codex still runs commands in its sandbox;
 * other agents refuse them in that mode, so they get "Ask me" where they can ask.
 */
export function carriedMode(from: AgentId, to: AgentId, mode: PermissionMode): PermissionMode {
  if (mode === "edits" && caps(from).editsRunCommands && !caps(to).editsRunCommands && caps(to).approvals) return "ask";
  return permissionFor(to, mode);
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
  caps: AGENTS.claude.caps,
  costIsCumulative: true,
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
 * Codex: `codex exec --json`, resumed with `codex exec resume <thread>`. Checked against Codex 0.173.
 * Its JSON output reports tokens but no dollar cost, so a spend cap can't be enforced for it. After a
 * resume, the tokens it reports are the session's totals.
 */
/**
 * Codex runs every command through a shell: a login shell on macOS and Linux (`/bin/zsh -lc "npm test"`),
 * PowerShell on Windows (`powershell.exe -Command "npm test"`). Shows the command itself, with the
 * shell's quoting undone; anything else is left as it is.
 */
export function unwrapShell(command: unknown): string {
  if (Array.isArray(command)) {
    // [shell, ...flags, "-c" | "-lc" | "-Command", script]: the script is the last item.
    const [shell, ...rest] = command.map(String);
    const flag = rest.length >= 2 ? rest[rest.length - 2] : "";
    if (SHELL_NAME.test(shell ?? "") && /^(?:-l?c|-Command|\/c)$/i.test(flag)) return rest[rest.length - 1];
    command = command.join(" ");
  }
  if (typeof command !== "string") return "";
  const m = /^(?:\S*\/)?(?:ba|z)?sh -l?c (["'])([\s\S]*)\1$/.exec(command.trim());
  if (m) return m[1] === "'" ? m[2].replace(/'\\''/g, "'") : m[2].replace(/\\(["\\$`])/g, "$1");
  const ps = /^(?:"[^"]*[\\/])?(?:\S*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-(?!Command\b)\w+)*\s+-Command\s+(["'])([\s\S]*)\1$/i.exec(command.trim());
  if (ps) return ps[1] === "'" ? ps[2].replace(/''/g, "'") : ps[2].replace(/\\"/g, '"');
  return command;
}

const SHELL_NAME = /(?:^|[\\/])(?:ba|z)?sh$|(?:^|[\\/])(?:powershell|pwsh|cmd)(?:\.exe)?$/i;

const codex: AgentAdapter = {
  id: "codex",
  label: "Codex",
  bin: binPath(process.env.SEAMWELL_CODEX_BIN, "codex"),
  caps: AGENTS.codex.caps,
  tokensAreCumulative: true,
  args({ sessionId, permission, model, effort, imagePaths }) {
    const args = ["exec", "--json"];
    // Codex has no external approval hook in exec mode. Plan runs in a read-only sandbox; everything
    // else that isn't "full" can write inside the worktree only.
    if (permission === "full") args.push("--dangerously-bypass-approvals-and-sandbox");
    else args.push("--sandbox", permission === "plan" ? "read-only" : "workspace-write");
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);
    if (sessionId) args.push("resume", sessionId);
    args.push("-");
    // Images go last, one `--image=<path>` each, so a list-taking flag can't swallow the prompt argument.
    for (const p of imagePaths ?? []) args.push(`--image=${p}`);
    return args;
  },
  input: (m) => m.prompt,
  parse(line, emit, setSession, cwd) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      emit({ kind: "status", text: line });
      return;
    }
    const item = m.item ?? {};
    const rel = (p: string) => relPath(cwd, p);
    switch (m.type) {
      case "thread.started":
        if (m.thread_id) setSession(m.thread_id);
        emit({ kind: "status", text: "Codex started" });
        break;
      case "item.started":
        if (item.type === "command_execution") {
          emit({ kind: "tool_call", tool: "Bash", callId: item.id, input: { command: unwrapShell(item.command) } });
        } else if (item.type === "mcp_tool_call") {
          emit({ kind: "tool_call", tool: `${item.server}.${item.tool}`, callId: item.id, input: item.arguments });
        }
        break;
      case "item.completed":
        switch (item.type) {
          case "agent_message":
            emit({ kind: "text", text: item.text });
            break;
          case "reasoning":
            if (item.text?.trim()) emit({ kind: "reasoning", text: item.text });
            break;
          case "command_execution":
            emit({
              kind: "tool_result",
              callId: item.id,
              output: item.aggregated_output ?? "",
              isError: item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0),
            });
            break;
          case "file_change": {
            const changes: any[] = (Array.isArray(item.changes) ? item.changes : []).map((c: any) => ({ ...c, path: rel(c.path) }));
            emit({ kind: "tool_call", tool: "Edit", callId: item.id, input: { file_path: changes.map((c) => c.path).join(", "), changes } });
            emit({
              kind: "tool_result",
              callId: item.id,
              output: changes.map((c) => `${c.kind ?? "update"} ${c.path}`).join("\n"),
              isError: item.status === "failed",
            });
            break;
          }
          case "mcp_tool_call":
            emit({
              kind: "tool_result",
              callId: item.id,
              output: item.error?.message ?? contentToText(item.result?.content ?? item.result ?? ""),
              isError: item.status === "failed" || !!item.error,
            });
            break;
          case "error":
            // Item-level errors are warnings (a retried request, a skipped config); the turn goes on.
            emit({ kind: "status", text: item.message });
            break;
        }
        break;
      case "turn.completed":
        emit({ kind: "result", tokens: codexTokens(m.usage) });
        break;
      case "turn.failed":
        emit({ kind: "result", isError: true, text: m.error?.message ?? "The turn failed." });
        break;
      case "error":
        // Stream errors Codex retries on its own (reconnecting…). A real failure ends with turn.failed.
        emit({ kind: "status", text: m.message ?? "Codex error" });
        break;
    }
  },
};

/** An agent with a native ACP server. `bin` can be overridden with SEAMWELL_<ID>_BIN. */
function acpAgent(id: AgentId, bin: string, args: string[]): AgentAdapter {
  const meta = AGENTS[id];
  return {
    id,
    label: meta.label,
    bin: binPath(process.env[`SEAMWELL_${id.toUpperCase()}_BIN`], bin),
    caps: meta.caps,
    acp: true,
    costIsCumulative: true,
    args: () => args,
  };
}

export const ADAPTERS: Record<AgentId, AgentAdapter> = {
  claude,
  codex,
  antigravity: acpAgent("antigravity", "agy", ["acp"]),
  gemini: acpAgent("gemini", "gemini", ["--acp"]),
  grok: acpAgent("grok", "grok", ["agent", "stdio"]),
  cursor: acpAgent("cursor", "cursor-agent", ["acp"]),
  opencode: acpAgent("opencode", "opencode", ["acp"]),
};

export function isAgentId(v: unknown): v is AgentId {
  return typeof v === "string" && v in ADAPTERS;
}

export async function detectAgents(): Promise<AgentInfo[]> {
  return Promise.all(
    Object.values(ADAPTERS).map(async (a) => {
      try {
        const { stdout } = await execToolAsync(a.bin, ["--version"], { timeout: 5000 });
        return { id: a.id, label: a.label, installed: true, version: stdout.trim().split(/\r?\n/)[0] };
      } catch {
        return { id: a.id, label: a.label, installed: false };
      }
    }),
  );
}
