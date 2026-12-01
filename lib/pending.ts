/** Approvals the agent is blocked on, keyed by approval id. Shared by the runtime and the approval gate. */
export interface PendingApproval {
  id: string;
  threadId: string;
  tool: string;
  key: string;
  input: unknown;
  resolve: (d: Decision) => void;
}

export interface Decision {
  allow: boolean;
  message?: string;
}

const g = globalThis as unknown as { __pbPending?: Map<string, PendingApproval> };
export const pending = (g.__pbPending ??= new Map());

export function pendingCount(threadId: string) {
  let n = 0;
  for (const p of pending.values()) if (p.threadId === threadId) n++;
  return n;
}
