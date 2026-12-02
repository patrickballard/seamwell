// Queued follow-ups: pure list operations, so the rules are easy to test. The runtime stores the
// list on the thread (threads.json), so it survives a reload or a server restart.
import type { Attachment, QueuedMessage, Thread } from "./types";

export const MAX_QUEUED = 20;
export const MAX_MESSAGE_CHARS = 100_000;

export class QueueError extends Error {}

export function enqueue(queue: QueuedMessage[] = [], text: string, id: string, now: number, attachments: Attachment[] = []): QueuedMessage[] {
  const t = text.trim();
  if (!t) throw new QueueError("Write a message first.");
  if (t.length > MAX_MESSAGE_CHARS) throw new QueueError("That message is too long.");
  if (queue.length >= MAX_QUEUED) throw new QueueError(`Up to ${MAX_QUEUED} messages can wait in the queue.`);
  return [...queue, { id, text: t, createdAt: now, ...(attachments.length ? { attachments } : {}) }];
}

export function editQueued(queue: QueuedMessage[] = [], id: string, text: string): QueuedMessage[] {
  const t = text.trim();
  if (!t) throw new QueueError("A queued message can't be empty. Remove it instead.");
  if (t.length > MAX_MESSAGE_CHARS) throw new QueueError("That message is too long.");
  if (!queue.some((q) => q.id === id)) throw new QueueError("That message was already sent or removed.");
  return queue.map((q) => (q.id === id ? { ...q, text: t } : q));
}

export function removeQueued(queue: QueuedMessage[] = [], id: string): { queue: QueuedMessage[]; removed?: QueuedMessage } {
  const removed = queue.find((q) => q.id === id);
  return { queue: queue.filter((q) => q.id !== id), removed };
}

/** Takes the oldest message off the queue. */
export function takeNext(queue: QueuedMessage[] = []): { next?: QueuedMessage; rest: QueuedMessage[] } {
  const [next, ...rest] = queue;
  return { next, rest };
}

/**
 * Whether to send the next queued message now. Only after a turn that ended successfully: a failed
 * or stopped turn, an archived thread and a spend cap all keep the queue waiting.
 */
export function shouldDrain(t: Pick<Thread, "archived" | "capped" | "queue" | "status">, turnOk: boolean): boolean {
  return turnOk && !t.archived && !t.capped && t.status === "idle" && (t.queue?.length ?? 0) > 0;
}
