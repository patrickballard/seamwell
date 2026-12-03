import type { CodeRef, Impact, ItemKind, ServiceId } from "./board/types";
import type { Tokens } from "./usage";

export type AgentId = "claude" | "codex" | "gemini" | "antigravity" | "grok" | "cursor" | "opencode";

/**
 * "edits": edits files; anything that would need approval is refused.
 * "ask": edits files; anything else (commands, MCP tools) waits for you to approve it in Seamwell. Agents with approvals only.
 * "full": no prompts at all (the worktree is the sandbox).
 * "plan": reads and plans without editing (`--permission-mode plan`). Approving the plan switches the
 *   thread to its `planNext` mode.
 */
export type PermissionMode = "edits" | "ask" | "full" | "plan";

/** An image you attached to a message. Stored in DATA_DIR/attachments/<thread>/<id>.<ext>, never in the worktree. */
export interface Attachment {
  id: string;
  name: string;
  /** image/png, image/jpeg, image/gif or image/webp, checked against the file's own bytes. */
  type: string;
  size: number;
}

/** A follow-up written while the agent was busy. Sent in order when a turn ends successfully. */
export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: Attachment[];
  createdAt: number;
}

/** "preparing": the worktree is being set up (env files, dependencies) before the agent starts. */
export type ThreadStatus = "preparing" | "running" | "idle" | "error" | "stopped";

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
  /** Built-in plugins (lib/plugins.ts): tool servers mounted and skills written into the worktree. */
  plugins?: string[];
  /** The inbox item this thread was started from. */
  source?: ThreadSource;
  /** Whether the fix worked, checked on each board refresh once the thread is archived or merged. */
  verify?: Verification;
  /** The branch tip already counted as merged (or current when the thread was continued), so it isn't counted again. */
  watchedTip?: string;
  /** Approval keys you chose "always allow" for, e.g. "Bash:npm" or "mcp__sentry__get_issue". */
  allowedTools?: string[];
  /** Secret the agent presents to Seamwell's own MCP endpoint. Never sent to the browser. */
  mcpToken?: string;
  /** The branch your checkout was on when the thread started: the pull request's base. */
  baseBranch?: string;
  /** When Seamwell last pushed the thread's branch to origin. */
  pushedAt?: number;
  /** The pull request opened from this thread's branch. */
  pr?: PullRequest;
  /** Model passed to the agent (`--model` / `-m`). Unset: the agent's own default. */
  model?: string;
  /** Reasoning effort (`--effort` / `-c model_reasoning_effort=`). Unset: the agent's own default. */
  effort?: string;
  /** Stop the agent once the thread's total cost reaches this many dollars. Agents that report cost only. */
  spendCap?: number;
  /** Set when the spend cap stopped the thread; cleared when you raise the cap. */
  capped?: { at: number; interrupted: boolean };
  /** Follow-ups waiting for the current turn to finish. */
  queue?: QueuedMessage[];
  /** Plan first: the permission mode to switch to when you approve the plan. */
  planNext?: PermissionMode;
  /** Snapshots of the worktree taken before each agent turn, oldest first. */
  checkpoints?: Checkpoint[];
  /** The last "Restore files": the snapshot taken just before it, which "Undo restore" goes back to. */
  restore?: RestorePoint;
  /** The thread this one was forked from. */
  forkedFrom?: { id: string; title: string };
  /** Claude Code: the next turn resumes the parent's session as a new one (`--fork-session`). Cleared once it has its own session. */
  forkSession?: boolean;
  /** Agents that report session totals (Codex after a resume): the last totals, so each turn's share can be worked out. */
  agentTotals?: Tokens;
  /** A helper thread started from another: a second-opinion review, or a race on the same task. */
  team?: { role: "review" | "race"; of: { id: string; title: string; agent: AgentId } };
  /** Hand-offs between agents in this thread, oldest first. */
  handoffs?: { from: AgentId; to: AgentId; at: number }[];
  /** Watch PR: send Fix CI or Address comments to the agent on its own. Opt-in, per thread. */
  watch?: PrWatch;
  /** Kept at the top of the sidebar. Missing means not pinned. */
  pinned?: boolean;
}

/** The worktree's full state (tracked and untracked, not ignored) before a turn. */
export interface Checkpoint {
  /** The seq of the user message that started the turn. */
  seq: number;
  /** A commit stored under refs/seamwell/checkpoints/<thread>/<seq>. */
  commit: string;
  at: number;
}

export interface RestorePoint {
  /** The state just before the restore. */
  undo: string;
  /** The checkpoint (user message seq) that was restored, or 0 for an undo. */
  seq: number;
  /** The status event that reported the restore: its row carries "Undo restore". */
  eventSeq: number;
}

export interface PrWatch {
  on: boolean;
  /** Push the agent's fix when it finishes. Never force. */
  autoPush: boolean;
  /** Automatic turns sent for `prNumber`. Capped at 3. */
  attempts: number;
  prNumber: number;
  /** The failing checks (and commit) already acted on, so the same failure isn't sent twice. */
  ciKey?: string;
  /** Review comments that were already there when watching started. */
  seen?: string[];
  /** The automatic turn in progress. */
  busy?: "ci" | "comments";
  /** Why watching stopped on its own. */
  stopped?: string;
}

export type MergeMethod = "squash" | "merge" | "rebase";

export type CheckState = "pass" | "fail" | "pending" | "skip";

export interface CiCheck {
  name: string;
  state: CheckState;
  url?: string;
}

export interface CiStatus {
  /** "none" when the PR has no checks at all. */
  state: "passing" | "failing" | "pending" | "none";
  checks: CiCheck[];
  /** Set when the last poll failed; the rest is the previous answer. */
  error?: string;
}

export interface PullRequest {
  url: string;
  number: number;
  /** As gh's --repo takes it: OWNER/NAME on github.com, HOST/OWNER/NAME elsewhere. */
  repo: string;
  base?: string;
  state: "open" | "merged" | "closed";
  /** When it was merged (epoch ms), as GitHub reports it. Fix verification counts deploys from here. */
  mergedAt?: number;
  ci?: CiStatus;
  /** The head commit GitHub reports. */
  head?: string;
  /** Set while GitHub's auto-merge is on for this PR. */
  autoMerge?: { method?: MergeMethod } | null;
  /** Unresolved review threads and comments the agent hasn't been sent yet. */
  /** `trusted`: the pending ones written only by people with write access, which Watch PR may send on its own. */
  comments?: { pending: string[]; trusted?: string[]; error?: string };
  /** Review comments already sent to the agent (ids). */
  addressed?: string[];
}

export interface ThreadSource {
  service: ServiceId;
  itemId: string;
  title: string;
  kind?: ItemKind;
  /** See InboxItem.signal. Missing on threads started before Seamwell tracked signals. */
  signal?: string;
  /** PostHog: the daily count before the drop, so a recovery is judged against normal, not the dip. */
  baseline?: number;
  /** Where in the code the item pointed, for matching similar problems later. */
  where?: CodeRef;
  /** The item as it was when the thread started, for postmortems after it leaves the inbox. */
  detail?: string;
  impact?: Impact;
  at?: number;
  since?: number;
  href?: string;
}

export interface Verification {
  /** watching: not enough evidence yet. fixed: the signal cleared. still: it's happening after the fix. */
  state: "watching" | "fixed" | "still";
  /** When watching started: the thread was archived or its branch was merged. */
  since: number;
  /** "archived" or "merged". */
  trigger: "archived" | "merged";
  /** What the evidence says, in a sentence. Changes only when the evidence does. */
  reason: string;
  /** When the state last changed. */
  changedAt: number;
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
  | "approval_result"
  | "plan";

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
  /** Images sent with a user message. */
  attachments?: Attachment[];
  /** Why a result ended early: "budget" when the spend cap stopped it. */
  reason?: string;
  /** On "result": tokens the turn used, when the agent reports them. */
  tokens?: Tokens;
  /** On "result": the model that did the turn, when the agent says. */
  model?: string;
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
