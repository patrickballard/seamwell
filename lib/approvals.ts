import { randomUUID } from "node:crypto";
import { pending, type Decision } from "./pending";
import { bus, record, update, view } from "./runtime";
import { getThread } from "./store";

// Anything that can chain, substitute or redirect: `cat x; rm -rf y` must never count as "cat".
// `%` and `^` are cmd.exe's variable expansion and escape character.
const SHELL_META = /[;&|`$<>(){}\n\r\\%^]/;

/**
 * Programs that run code the repo defines: scripts in package.json, Makefiles, test files, git
 * config. The agent can edit those without asking, so allowing the program would allow anything.
 */
const RUNS_REPO_CODE = new Set([
  "npm", "npx", "pnpm", "pnpx", "yarn", "bun", "bunx", "deno", "node", "tsx", "ts-node",
  "python", "python3", "pip", "pip3", "uv", "uvx", "poetry", "pytest", "ruby", "bundle", "rake",
  "go", "cargo", "make", "cmake", "gradle", "gradlew", "./gradlew", "mvn", "dotnet", "php", "composer",
  "sh", "bash", "zsh", "env", "xargs", "git", "jest", "vitest", "mocha", "playwright", "turbo", "nx",
  // Windows: its shells and script hosts.
  "cmd", "powershell", "pwsh", "wsl", "start", "call", "cscript", "wscript", "mshta", "rundll32", "msiexec",
]);

/**
 * The program a command line starts, as RUNS_REPO_CODE names it: lowercase on Windows-style names,
 * without `.exe`/`.cmd`/`.bat`/`.ps1` (`NPM.CMD` and `node.exe` are npm and node).
 */
export function programOf(cmd: string): string {
  const first = cmd.trim().split(/\s+/)[0] ?? "";
  const bare = first.replace(/^["']|["']$/g, "");
  return /\.(?:exe|cmd|bat|com|ps1)$/i.test(bare) ? bare.replace(/\.(?:exe|cmd|bat|com|ps1)$/i, "").toLowerCase() : bare;
}

/** Batch files and PowerShell scripts run whatever they contain, like `./script.sh` does. */
const SCRIPT_FILE = /\.(?:cmd|bat|ps1|psm1|vbs|js|wsf)$/i;

/**
 * What "always allow for this thread" remembers. A simple command is remembered by its program
 * ("Bash:ls" covers `ls src`), unless the program runs code from the repo (npm, make, python, git…):
 * those, like compound commands, are remembered only as that exact text. Other tools by name.
 */
export function approvalKey(tool: string, input: unknown): string {
  if (tool === "Bash" && input && typeof input === "object" && "command" in input) {
    const cmd = String((input as { command: unknown }).command).trim();
    const raw = cmd.split(/\s+/)[0] ?? "";
    const program = programOf(cmd);
    if (
      SHELL_META.test(cmd) ||
      RUNS_REPO_CODE.has(program) ||
      RUNS_REPO_CODE.has(program.toLowerCase()) ||
      raw.includes("/") ||
      SCRIPT_FILE.test(raw) ||
      /["']/.test(raw)
    ) {
      return `Bash(exact):${cmd}`;
    }
    return `Bash:${program}`;
  }
  return tool;
}

/** Button text for "always allow", in words a person would use. */
export function allowLabel(key: string): string {
  if (key.startsWith("Bash(exact):")) return "Always allow this exact command";
  if (key.startsWith("Bash:")) return `Always allow ${key.slice(5)} commands`;
  return `Always allow ${key}`;
}

function emitThread(threadId: string) {
  const t = getThread(threadId);
  if (t) bus.emit(`thread:${threadId}`, view(t));
}

function settle(id: string, d: Decision, label: string) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  record(p.threadId, { kind: "approval_result", callId: id, tool: p.tool, isError: !d.allow, text: label });
  emitThread(p.threadId);
  p.resolve(d);
}

/** What the agent is told when it presents a plan: the user reviews it in Seamwell. */
export const PLAN_HANDOFF =
  "The user reviews plans in Seamwell. Your plan is shown to them now. Stop here without making changes: they will approve it or ask for revisions in their next message.";

/** Called by the agent (through Seamwell's MCP tool). Resolves when you decide in the UI. */
export function requestApproval(threadId: string, tool: string, input: unknown, signal?: AbortSignal): Promise<Decision> {
  const t = getThread(threadId);
  if (!t) return Promise.resolve({ allow: false, message: "Thread not found." });
  // Plan first: the plan shows as a card in the thread, where you approve or revise it. Approving
  // here would let the agent start editing in this same turn, so the turn ends instead.
  if (tool === "ExitPlanMode") return Promise.resolve({ allow: false, message: PLAN_HANDOFF });
  const key = approvalKey(tool, input);
  if (t.allowedTools?.includes(key)) {
    record(threadId, { kind: "status", text: `Allowed ${key} automatically (you allowed it for this thread)` });
    return Promise.resolve({ allow: true });
  }
  const id = randomUUID().slice(0, 8);
  record(threadId, { kind: "approval_request", callId: id, tool, input, text: allowLabel(key) });
  return new Promise((resolve) => {
    pending.set(id, { id, threadId, tool, key, input, resolve });
    emitThread(threadId);
    signal?.addEventListener("abort", () => settle(id, { allow: false, message: "The agent stopped waiting." }, "Cancelled"));
  });
}

export type Answer = "allow" | "allow_always" | "deny";

export function respond(threadId: string, id: string, answer: Answer, message?: string): boolean {
  const p = pending.get(id);
  if (!p || p.threadId !== threadId) return false;
  if (answer === "allow_always") {
    const t = getThread(threadId);
    if (t) update(threadId, { allowedTools: [...new Set([...(t.allowedTools ?? []), p.key])] });
  }
  if (answer === "deny") {
    settle(id, { allow: false, message: message?.trim() || "Denied by the user in Seamwell." }, message?.trim() ? `Denied: ${message.trim()}` : "Denied");
  } else {
    settle(id, { allow: true }, answer === "allow_always" ? `Approved. ${allowLabel(p.key).replace("Always allow", "Allowed")} for the rest of this thread.` : "Approved");
  }
  return true;
}

/** Denies everything a thread is waiting on, e.g. when its turn is stopped or exits. */
export function cancelAll(threadId: string, label = "Cancelled") {
  for (const p of [...pending.values()]) {
    if (p.threadId === threadId) settle(p.id, { allow: false, message: label }, label);
  }
}

// When a turn ends (finished, failed or stopped), nothing is left to approve.
const g = globalThis as unknown as { __swApprovalHook?: boolean };
if (!g.__swApprovalHook) {
  g.__swApprovalHook = true;
  bus.on("turn-end", (threadId: string) => cancelAll(threadId, "Cancelled: the turn ended"));
}
