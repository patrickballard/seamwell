import type { InboxItem, ItemKind, ServiceId, ServiceSnapshot } from "../board/types";
import { MINUTE } from "../board/util";
import { buildContext, type ContextDeps, type ContextPack } from "../fix/context";
import { DRAFT_MIN, scoreFixability } from "./fixability";

/**
 * Drafted fixes: when a serious new problem shows up, its context pack is built in the background so
 * "Fix…" opens instantly with the evidence already gathered. Drafting only reads from the services.
 * It never starts an agent; you still review the task and press Start.
 */

/** Problems worth preparing for before anyone asks. Only when their tone is "bad". */
export const DRAFT_KINDS: ReadonlySet<ItemKind> = new Set<ItemKind>([
  "sentry.regressed",
  "sentry.fatal",
  "vercel.prod-failed",
  // A Stripe item is "bad" only when failures are at three times the usual rate.
  "stripe.failed-payments",
]);

/**
 * Also needs a fixability score of DRAFT_MIN or more, when the item has been scored: there's no
 * point gathering evidence ahead of time for a quota or an outage the agent can't fix.
 */
export function shouldDraft(i: InboxItem) {
  return i.tone === "bad" && !!i.kind && DRAFT_KINDS.has(i.kind) && (i.fixability === undefined || i.fixability.score >= DRAFT_MIN);
}

/** A failed draft is tried again after this long, in case the service was briefly down. */
const RETRY_AFTER = 10 * MINUTE;

interface Entry {
  status: "drafting" | "ready" | "failed";
  pack?: ContextPack;
  error?: string;
  startedAt: number;
  done: Promise<void>;
}

type Build = typeof buildContext;

export class DraftCache {
  private entries = new Map<string, Entry>();

  constructor(private build: Build = buildContext) {}

  private key(service: ServiceId, id: string) {
    return `${service}:${id}`;
  }

  /**
   * Starts a build for each draftable item that doesn't have one yet, and forgets items that have
   * left the inbox. `skip` leaves out items that already have a fix thread under way. Returns at once.
   */
  sync(inbox: InboxItem[], snapshots: ServiceSnapshot[], deps: Omit<ContextDeps, "snapshots">, skip: (i: InboxItem) => boolean = () => false) {
    const live = new Set<string>();
    for (const raw of inbox) {
      // Unscored items (a caller that didn't run triage) are scored here, without a repo to check.
      const item = raw.fixability || !shouldDraft(raw) ? raw : { ...raw, fixability: scoreFixability({ item: raw, inbox, now: deps.now }) };
      if (!shouldDraft(item) || skip(item)) continue;
      const key = this.key(item.service, item.id);
      live.add(key);
      const had = this.entries.get(key);
      if (had && !(had.status === "failed" && deps.now - had.startedAt > RETRY_AFTER)) continue;
      const entry: Entry = { status: "drafting", startedAt: deps.now, done: Promise.resolve() };
      entry.done = this.build(item.service, item.id, { ...deps, snapshots })
        .then((pack) => {
          entry.status = "ready";
          entry.pack = pack;
        })
        .catch((e) => {
          entry.status = "failed";
          entry.error = e instanceof Error ? e.message : String(e);
        });
      this.entries.set(key, entry);
    }
    for (const key of this.entries.keys()) if (!live.has(key)) this.entries.delete(key);
  }

  status(service: ServiceId, id: string): Entry["status"] | undefined {
    return this.entries.get(this.key(service, id))?.status;
  }

  /** The finished pack, if there is one. */
  get(service: ServiceId, id: string): ContextPack | undefined {
    const e = this.entries.get(this.key(service, id));
    return e?.status === "ready" ? e.pack : undefined;
  }

  /** Waits for every build in flight. For tests. */
  async settled() {
    await Promise.all([...this.entries.values()].map((e) => e.done));
  }

  get size() {
    return this.entries.size;
  }
}

// One cache per server process, kept across dev-mode hot reloads.
const g = globalThis as unknown as { __swDrafts?: DraftCache };
export const drafts = (g.__swDrafts ??= new DraftCache());
