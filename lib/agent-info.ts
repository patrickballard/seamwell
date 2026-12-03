// What each agent can do in Seamwell. Browser-safe: the UI and the server both read it, so nothing
// in the app checks for an agent by name.
import type { AgentId } from "./types";

export interface AgentCaps {
  /** "ask" mode: commands wait for you to approve them in Seamwell. */
  approvals: boolean;
  /** "plan" mode: the agent investigates without editing and ends with a plan for you to approve. */
  plan: boolean;
  /** Messages can be sent into a running turn. Otherwise they queue for the next one. */
  steer: boolean;
  /** Images can be attached to messages. */
  images: boolean;
  /** Reports what it spends in dollars, so a spend cap can work. */
  cost: boolean;
  /** Tool servers (Sentry, Stripe, GitHub, plugins) can be mounted for the thread. */
  mcp: boolean;
  /** A fork carries the parent's own conversation over, not just a summary of it. */
  forkSession: boolean;
  /** "Edits only" still runs commands (in the agent's own sandbox). Elsewhere that mode refuses them. */
  editsRunCommands?: boolean;
}

export interface AgentMeta {
  id: AgentId;
  label: string;
  /** Who makes it, for the picker. */
  vendor: string;
  caps: AgentCaps;
  /** How Seamwell talks to it: the CLI's own JSON stream, or the Agent Client Protocol. */
  transport: "headless" | "acp";
  /** What to run to install it, shown when it's missing. */
  install: string;
  /** The same in Windows PowerShell, when it differs (a `curl … | bash` installer won't run there). */
  installWindows?: string;
  /** Extra to know on Windows, shown with the install line there. */
  noteWindows?: string;
  /** What to run to sign in, shown when the agent says it needs a login. */
  login: string;
  /** Placeholder for the model field. */
  modelHint: string;
  /** Anything else you need to know to use it, shown beside the install line and with sign-in errors. */
  note?: string;
}

const ACP: AgentCaps = { approvals: true, plan: true, steer: false, images: true, cost: false, mcp: true, forkSession: false };

export const AGENTS: Record<AgentId, AgentMeta> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    vendor: "Anthropic",
    transport: "headless",
    caps: { approvals: true, plan: true, steer: true, images: true, cost: true, mcp: true, forkSession: true },
    install: "npm install -g @anthropic-ai/claude-code",
    installWindows: "irm https://claude.ai/install.ps1 | iex",
    noteWindows: "On Windows, Claude Code needs Git for Windows (git-scm.com) for its shell.",
    login: "claude",
    modelHint: "claude-opus-5-5",
  },
  codex: {
    id: "codex",
    label: "Codex",
    vendor: "OpenAI",
    transport: "headless",
    // `codex exec` has no approval hook and no way to send messages mid-turn. Plan runs read-only.
    caps: { approvals: false, plan: true, steer: false, images: true, cost: false, mcp: false, forkSession: false, editsRunCommands: true },
    install: "npm install -g @openai/codex",
    login: "codex login",
    modelHint: "gpt-6.2-sol",
  },
  antigravity: {
    id: "antigravity",
    label: "Antigravity (Gemini)",
    vendor: "Google",
    transport: "acp",
    caps: ACP,
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    installWindows: "See antigravity.google/cli for the Windows installer",
    // Google moved personal Gemini subscriptions (free, AI Pro, Ultra) here from Gemini CLI in June 2026.
    login: "agy",
    modelHint: "Model id, as the agent names it",
  },
  gemini: {
    id: "gemini",
    label: "Gemini CLI (API key)",
    vendor: "Google",
    transport: "acp",
    caps: ACP,
    install: "npm install -g @google/gemini-cli",
    login: "gemini",
    modelHint: "Model id, as the agent names it",
    note: "Personal Google accounts can't sign in to Gemini CLI any more (Google moved them to Antigravity in June 2026). It needs a paid Gemini API key in GEMINI_API_KEY, or a Code Assist Standard or Enterprise plan. Otherwise, use Antigravity.",
  },
  grok: {
    id: "grok",
    label: "Grok Build",
    vendor: "xAI",
    transport: "acp",
    // Its ACP server doesn't take images.
    caps: { ...ACP, images: false },
    install: "npm install -g @xai-official/grok",
    login: "grok login",
    modelHint: "Model id, as the agent names it",
  },
  cursor: {
    id: "cursor",
    label: "Cursor CLI",
    vendor: "Cursor",
    transport: "acp",
    caps: { ...ACP, images: false },
    install: "curl https://cursor.com/install -fsS | bash",
    installWindows: "See cursor.com/cli for the Windows installer",
    login: "cursor-agent login",
    modelHint: "Model id, as the agent names it",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    vendor: "Any provider",
    transport: "acp",
    // Reports cost in dollars, so spend caps work.
    caps: { ...ACP, cost: true },
    install: "npm install -g opencode-ai",
    login: "opencode auth login",
    modelHint: "Model id, as the agent names it",
  },
};

export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

export function caps(agent: AgentId): AgentCaps {
  return AGENTS[agent]?.caps ?? AGENTS.claude.caps;
}

/** The install line (and any note) for this OS. `windows` comes from the browser (lib/paths.ts onWindows). */
export function installFor(agent: AgentId, windows: boolean): { install: string; note?: string } {
  const a = AGENTS[agent];
  if (!windows) return { install: a.install, note: a.note };
  const note = [a.note, a.noteWindows].filter(Boolean).join(" ") || undefined;
  return { install: a.installWindows ?? a.install, note };
}

export function agentLabel(agent: AgentId): string {
  return AGENTS[agent]?.label ?? agent;
}
