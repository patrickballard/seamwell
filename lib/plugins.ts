// Built-in plugins: tool servers and skills Seamwell can give any agent. Browser-safe: the pickers
// read this list; lib/plugins-server.ts turns the choices into servers and files.

export type PluginKind = "mcp" | "skill";

export interface Plugin {
  id: string;
  label: string;
  kind: PluginKind;
  /** One line on what it gives the agent. */
  help: string;
  /** What runs, for the curious and the careful. */
  detail: string;
  /** On for new threads unless you turn it off. */
  default: boolean;
}

export const PLUGINS: Plugin[] = [
  {
    id: "context7",
    label: "Library docs (Context7)",
    kind: "mcp",
    help: "Current docs and examples for the libraries the code uses, instead of the model's memory.",
    detail: "Context7's hosted server, mcp.context7.com. No key; it only sees library names and questions.",
    default: true,
  },
  {
    id: "playwright",
    label: "Browser (Playwright)",
    kind: "mcp",
    help: "Opens the app in a headless browser to check a fix by hand: clicks, forms, console errors.",
    detail: "Runs npx @playwright/mcp@0.0.86, headless and isolated. For local and preview URLs.",
    default: false,
  },
  {
    id: "next-devtools",
    label: "Next.js devtools",
    kind: "mcp",
    help: "Reads a running Next.js dev server's errors, routes and build output.",
    detail: "Runs npx next-devtools-mcp@0.4.2. Only useful in Next.js projects.",
    default: false,
  },
  {
    id: "skill-incident-fix",
    label: "Incident fix",
    kind: "skill",
    help: "How to fix a production problem: evidence first, smallest safe fix, a regression test.",
    detail: "A SKILL.md Seamwell writes into the worktree. Kept out of diffs and pull requests.",
    default: true,
  },
  {
    id: "skill-debugging",
    label: "Systematic debugging",
    kind: "skill",
    help: "Reproduce, find the root cause, then fix. No guessing at patches.",
    detail: "A SKILL.md Seamwell writes into the worktree. Kept out of diffs and pull requests.",
    default: true,
  },
  {
    id: "skill-verify",
    label: "Verify before done",
    kind: "skill",
    help: "Run the tests and check the change works before saying it's finished.",
    detail: "A SKILL.md Seamwell writes into the worktree. Kept out of diffs and pull requests.",
    default: true,
  },
  {
    id: "skill-security",
    label: "Security review",
    kind: "skill",
    help: "Checks a change for injection, auth gaps, secrets and unsafe input handling.",
    detail: "A SKILL.md Seamwell writes into the worktree. Kept out of diffs and pull requests.",
    default: false,
  },
];

export const PLUGIN_IDS: ReadonlySet<string> = new Set(PLUGINS.map((p) => p.id));

export function defaultPlugins(): string[] {
  return PLUGINS.filter((p) => p.default).map((p) => p.id);
}

/** Known plugin ids only, without repeats. */
export function cleanPlugins(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return [...new Set(v.filter((x): x is string => typeof x === "string" && PLUGIN_IDS.has(x)))];
}
