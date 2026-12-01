import type { ServiceId } from "./board/types";

export type AgentId = "claude" | "codex";

/**
 * "edits": edits files; anything that would need approval is refused.
 * "ask": edits files; anything else (commands, MCP tools) waits for you to approve it in Patchbay. Claude Code only.
 * "full": no prompts at all (the worktree is the sandbox).
 */
export type PermissionMode = "edits" | "ask" | "full";

export type ThreadStatus = "running" | "idle" | "error" | "stopped";

export interface Thread {
  id: string;
  title: string;
  agent: AgentId;
  permission: PermissionMode;
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  createdAt: number;
  updatedAt: number;
  status: ThreadStatus;
  /** The agent's own session id, used to resume the conversation on follow-up messages. */
  sessionId?: string;
  costUsd: number;
  archived?: boolean;
  /** Services whose MCP servers are mounted for this thread. */
  mcp?: ServiceId[];
  /** The inbox item this thread was started from. */
  source?: { service: ServiceId; itemId: string; title: string };
  /** Approval keys you chose "always allow" for, e.g. "Bash:npm" or "mcp__sentry__get_issue". */
  allowedTools?: string[];
  /** Secret the agent presents to Patchbay's own MCP endpoint. Never sent to the browser. */
  mcpToken?: string;
}

export type ThreadEventKind =
  | "user"
  | "text"
  | "reasoning"
  | "tool_call"
  | "tool_result"
  | "status"
  | "error"
  | "result"
  | "approval_request"
  | "approval_result";

/** One normalised entry in a thread, whatever agent produced it. */
export interface ThreadEvent {
  seq: number;
  ts: number;
  kind: ThreadEventKind;
  text?: string;
  tool?: string;
  callId?: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  costUsd?: number;
  durationMs?: number;
}

export type NewEvent = Omit<ThreadEvent, "seq" | "ts">;

export interface ThreadView extends Omit<Thread, "mcpToken"> {
  running: boolean;
  /** Approvals waiting for you. */
  waiting: number;
}

export interface AgentInfo {
  id: AgentId;
  label: string;
  installed: boolean;
  version?: string;
}

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
}
