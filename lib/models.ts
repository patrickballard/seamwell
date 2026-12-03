// Model and reasoning-effort choices per agent. Browser-safe: the pickers and the server both use it.
import { AGENTS } from "./agent-info";
import type { AgentId } from "./types";

export interface Choice {
  id: string;
  label: string;
  help?: string;
}

function agentDefault(id: AgentId): Choice[] {
  return [{ id: "", label: "Default", help: `Whatever ${AGENTS[id].label} is set to` }];
}

/** ACP agents: matched against the reasoning levels the agent offers, by id or name. */
const LEVELS: Choice[] = [
  { id: "", label: "Default" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
];

/** A short list per agent. "Default" (empty id) passes nothing, so the agent uses its own setting. */
export const MODELS: Record<AgentId, Choice[]> = {
  claude: [
    { id: "", label: "Default", help: "Whatever Claude Code is set to" },
    { id: "fable", label: "Fable" },
    { id: "opus", label: "Opus" },
    { id: "sonnet", label: "Sonnet" },
    { id: "haiku", label: "Haiku" },
  ],
  codex: [
    { id: "", label: "Default", help: "Whatever Codex is set to" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  ],
  // ACP agents list their models when a session starts; type one in, or leave the agent's default.
  gemini: agentDefault("gemini"),
  antigravity: agentDefault("antigravity"),
  grok: agentDefault("grok"),
  cursor: agentDefault("cursor"),
  opencode: agentDefault("opencode"),
};

/** Claude Code: `--effort`. Codex: `-c model_reasoning_effort=`. ACP agents: their reasoning option. Not every model takes every level. */
export const EFFORTS: Record<AgentId, Choice[]> = {
  claude: [
    { id: "", label: "Default" },
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra high" },
    { id: "max", label: "Max" },
  ],
  codex: [
    { id: "", label: "Default" },
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra high" },
  ],
  gemini: LEVELS,
  antigravity: LEVELS,
  grok: LEVELS,
  cursor: LEVELS,
  opencode: LEVELS,
};

// A model name goes on the command line as its own argument. It must not start with "-" (it would
// read as a flag) and may only hold the characters real model ids use.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,99}$/;

/** A model id safe to pass to the agent, "" for Default, or null when it isn't a plausible id. */
export function cleanModel(v: unknown): string | null {
  if (v == null) return "";
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return "";
  return MODEL_RE.test(s) ? s : null;
}

/** An effort level the agent accepts, "" for Default, or null when it isn't one. */
export function cleanEffort(agent: AgentId, v: unknown): string | null {
  if (v == null || v === "") return "";
  if (typeof v !== "string") return null;
  return EFFORTS[agent].some((e) => e.id === v) ? v : null;
}

/** What the thread header shows: the list's label, or the id as typed. */
export function modelLabel(agent: AgentId, model?: string): string {
  if (!model) return "Default model";
  return MODELS[agent]?.find((m) => m.id === model)?.label ?? model;
}

export function effortLabel(agent: AgentId, effort?: string): string {
  if (!effort) return "";
  return EFFORTS[agent]?.find((e) => e.id === effort)?.label ?? effort;
}
