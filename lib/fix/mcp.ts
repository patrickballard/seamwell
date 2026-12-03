import fs from "node:fs";
import path from "node:path";
import { usesApprovals } from "../agents";
import type { ServiceId } from "../board/types";
import { DATA_DIR } from "../store";
import { pluginServers } from "../plugins-server";
import type { Thread } from "../types";

/** Claude Code's MCP config format (`--mcp-config`). */
export type McpServer =
  | { type: "http"; url: string; headers?: Record<string, string>; timeout?: number }
  | { type: "stdio"; command: string; args: string[]; env?: Record<string, string> };

export const APPROVAL_TOOL = "mcp__seamwell__approve";

/** How long an approval can wait for you before Claude Code gives up on it: an hour. */
export const APPROVAL_WAIT_MS = "3600000";

/** Services with a vendor MCP server Seamwell knows how to mount (or, for Vercel, explain why not). */
export const MCP_SERVICES: ReadonlySet<ServiceId> = new Set<ServiceId>(["github", "sentry", "stripe", "posthog", "vercel"]);

export interface McpOption {
  id: ServiceId;
  label: string;
  available: boolean;
  /** What will run, or why it can't. */
  note: string;
}

/**
 * The vendor MCP server for a service, built from the read-only credentials saved for the board.
 * Local (npx) servers are pinned to an exact version.
 */
export function serviceServer(id: ServiceId, cfg: Record<string, string>): McpServer | null {
  switch (id) {
    case "github":
      if (!cfg.token) return null; // the hosted server needs a token
      // GitHub's hosted server accepts a PAT. The token's own scopes are what actually keep it read-only;
      // the header asks the server to hide write tools as well.
      return {
        type: "http",
        url: "https://api.githubcopilot.com/mcp/",
        // Lockdown hides content from people without push access (prompt injection through issues);
        // the toolsets are the ones a fix needs.
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          "X-MCP-Readonly": "true",
          "X-MCP-Lockdown": "true",
          "X-MCP-Toolsets": "repos,issues,pull_requests,actions",
        },
      };
    case "sentry": {
      const host = new URL(cfg.host || "https://sentry.io").host;
      return {
        type: "stdio",
        command: "npx",
        args: ["-y", "@sentry/mcp-server@0.51.0"],
        // Newer releases read SENTRY_AUTH_TOKEN; older ones SENTRY_ACCESS_TOKEN.
        env: { SENTRY_AUTH_TOKEN: cfg.token, SENTRY_ACCESS_TOKEN: cfg.token, SENTRY_HOST: host, PATH: process.env.PATH ?? "" },
      };
    }
    case "stripe":
      // The agent gets every tool the key allows, so only a restricted key (read-only, if made as the
      // setup says) is ever mounted: never a secret key, which could refund or cancel.
      if (!/^rk_(live|test)_/.test(cfg.key ?? "")) return null;
      // Stripe's hosted server stops taking plain restricted keys in December 2026, so run the local one.
      return {
        type: "stdio",
        command: "npx",
        args: ["-y", "@stripe/mcp@0.3.4", "--tools=all"],
        env: { STRIPE_SECRET_KEY: cfg.key, PATH: process.env.PATH ?? "" },
      };
    case "posthog":
      return {
        type: "http",
        url: "https://mcp.posthog.com/mcp",
        headers: { Authorization: `Bearer ${cfg.token}`, "x-posthog-read-only": "true" },
      };
    case "vercel":
      return null; // Vercel's MCP server needs an interactive OAuth sign-in.
    default:
      return null; // No read-only server set up for this tool yet; its evidence is in the context pack.
  }
}

export function serviceNote(id: ServiceId): string {
  switch (id) {
    case "github":
      return "GitHub's hosted MCP server, using your read-only token";
    case "sentry":
      return "Runs npx @sentry/mcp-server@0.51.0 with your Sentry token";
    case "stripe":
      return "Runs npx @stripe/mcp@0.3.4 with your restricted key (never a secret key)";
    case "posthog":
      return "PostHog's hosted MCP server; the key needs the MCP Server scope preset";
    case "vercel":
      return "Vercel's MCP server needs an interactive sign-in. Build logs are in the context instead.";
    default:
      return "No agent tools for this service yet. Its evidence is in the context instead.";
  }
}

/** The vendor tool servers and plugins the thread asked for, by name. Seamwell's own approval server isn't included. */
export function threadServers(
  thread: Thread,
  configFor: (id: ServiceId) => Record<string, string> | undefined,
): Record<string, McpServer> {
  const servers: Record<string, McpServer> = pluginServers(thread);
  for (const id of thread.mcp ?? []) {
    const cfg = configFor(id);
    const server = cfg && serviceServer(id, cfg);
    if (server) servers[id] = server;
  }
  return servers;
}

/**
 * Writes the thread's MCP config (mode 600: it contains tokens) and returns its path, or undefined
 * when there is nothing to mount. Seamwell's own server is mounted in "ask" mode for approvals.
 */
export function writeMcpConfig(
  thread: Thread,
  origin: string,
  configFor: (id: ServiceId) => Record<string, string> | undefined,
): string | undefined {
  const servers: Record<string, McpServer> = {};
  if (usesApprovals(thread.permission) && thread.mcpToken) {
    servers.seamwell = {
      type: "http",
      url: `${origin}/api/mcp`,
      headers: { Authorization: `Bearer ${thread.mcpToken}` },
      // Per-server tool timeout, in milliseconds, so a slow answer isn't cut off at the default.
      timeout: Number(APPROVAL_WAIT_MS),
    };
  }
  Object.assign(servers, threadServers(thread, configFor));
  if (!Object.keys(servers).length) return undefined;

  const dir = path.join(DATA_DIR, "mcp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${thread.id}.json`);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

export function removeMcpConfig(threadId: string) {
  fs.rmSync(path.join(DATA_DIR, "mcp", `${threadId}.json`), { force: true });
}
