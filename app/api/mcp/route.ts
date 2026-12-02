import { requestApproval } from "@/lib/approvals";
import { guard } from "@/lib/http";
import { threadForToken } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Seamwell's own MCP server (Streamable HTTP, JSON responses), mounted on "ask" threads.
 * Its one tool, `approve`, is Claude Code's --permission-prompt-tool: the agent calls it whenever
 * it needs permission, and the call returns once you approve or deny in the UI.
 */

const TOOL = {
  name: "approve",
  description: "Asks the Seamwell user to approve or deny a tool call. Used as the permission prompt tool.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
};

type RpcMessage = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> };

function reply(id: RpcMessage["id"], result: unknown) {
  return { jsonrpc: "2.0", id, result };
}
function fail(id: RpcMessage["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handle(m: RpcMessage, threadId: string, signal: AbortSignal) {
  switch (m.method) {
    case "initialize":
      return reply(m.id, {
        protocolVersion: (m.params?.protocolVersion as string) ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "seamwell", version: "0.3.0" },
      });
    case "ping":
      return reply(m.id, {});
    case "tools/list":
      return reply(m.id, { tools: [TOOL] });
    case "tools/call": {
      if (m.params?.name !== "approve") return fail(m.id, -32602, `Unknown tool ${String(m.params?.name)}`);
      const args = (m.params.arguments ?? {}) as { tool_name?: string; input?: Record<string, unknown> };
      const toolName = String(args.tool_name ?? "unknown");
      const input = args.input ?? {};
      const d = await requestApproval(threadId, toolName, input, signal);
      const decision = d.allow
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: d.message ?? "Denied by the user in Seamwell." };
      return reply(m.id, { content: [{ type: "text", text: JSON.stringify(decision) }] });
    }
    default:
      return fail(m.id, -32601, `Method not found: ${m.method}`);
  }
}

export async function POST(req: Request) {
  const blocked = guard(req, { session: false });
  if (blocked) return blocked;
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const thread = token ? threadForToken(token) : undefined;
  if (!thread) return Response.json(fail(null, -32001, "Unknown or expired thread token."), { status: 401 });

  let body: RpcMessage | RpcMessage[];
  try {
    body = await req.json();
  } catch {
    return Response.json(fail(null, -32700, "Parse error"), { status: 400 });
  }
  const msgs = Array.isArray(body) ? body : [body];
  const out = [];
  for (const m of msgs) {
    if (m.id === undefined || m.id === null) continue; // notifications need no reply
    out.push(await handle(m, thread.id, req.signal));
  }
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? out : out[0]);
}

/** No server-initiated stream: everything is request/response. */
export async function GET() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new Response(null, { status: 204 });
}
