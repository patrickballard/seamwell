import { spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NewEvent, Thread, ThreadEvent } from "./types";

/**
 * Everything Seamwell writes lives here: thread index, event logs and agent worktrees. A test file
 * run straight with `node --test` (not `npm test`, which sets SEAMWELL_DATA) gets a throwaway
 * folder, never your real ~/.seamwell.
 */
export const DATA_DIR =
  process.env.SEAMWELL_DATA ??
  (process.env.NODE_TEST_CONTEXT ? fs.mkdtempSync(path.join(os.tmpdir(), "sw-test-")) : path.join(os.homedir(), ".seamwell"));
export const WORKTREES_DIR = path.join(DATA_DIR, "worktrees");
const THREADS_FILE = path.join(DATA_DIR, "threads.json");
export const EVENTS_DIR = path.join(DATA_DIR, "events");

interface StoreState {
  threads: Map<string, Thread>;
  events: Map<string, ThreadEvent[]>;
}

// Kept on globalThis so dev-mode hot reloads don't fork the state.
const g = globalThis as unknown as { __swStore?: StoreState };

function state(): StoreState {
  if (!g.__swStore) {
    // Event logs hold prompts, production evidence and what the agent read: for your user only.
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(DATA_DIR, 0o700);
    } catch {
      // A data folder you pointed somewhere unusual may not allow it; nothing else depends on it.
    }
    if (process.platform === "win32") lockToUser(DATA_DIR);
    fs.mkdirSync(EVENTS_DIR, { recursive: true, mode: 0o700 });
    fs.mkdirSync(WORKTREES_DIR, { recursive: true });
    // Logs written before this were readable by other users of the computer.
    try {
      fs.chmodSync(EVENTS_DIR, 0o700);
      for (const f of fs.readdirSync(EVENTS_DIR)) fs.chmodSync(path.join(EVENTS_DIR, f), 0o600);
    } catch {
      // As above.
    }
    const threads = new Map<string, Thread>();
    if (fs.existsSync(THREADS_FILE)) {
      for (const t of JSON.parse(fs.readFileSync(THREADS_FILE, "utf8")) as Thread[]) {
        // A process can't survive a server restart, so a "running" thread is really stopped.
        if (t.status === "running" || t.status === "preparing") t.status = "stopped";
        threads.set(t.id, t);
      }
    }
    g.__swStore = { threads, events: new Map() };
  }
  return g.__swStore;
}

/**
 * Windows ignores Unix file modes, so the data folder is locked with icacls instead: inherited
 * permissions removed, full control for you and SYSTEM only, passed down to everything inside.
 * Best-effort, like the chmod above.
 */
export function lockToUser(dir: string) {
  try {
    const who = spawnSync("whoami", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
    const sid = /"(S-1-[\d-]+)"/.exec(who.stdout ?? "")?.[1];
    if (!sid) return;
    spawnSync("icacls", [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/grant:r", "*S-1-5-18:(OI)(CI)F", "/Q"], { stdio: "ignore", windowsHide: true });
  } catch {
    // As above: a folder somewhere unusual may not allow it.
  }
}

/**
 * Renames, retrying briefly: on Windows an antivirus or indexer scanning the new file can hold it
 * for a moment, and the rename fails with EPERM/EBUSY/EACCES.
 */
export function renameRetry(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 9 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
}

function saveThreads() {
  // Per process, so two writers never rename each other's file away (as test files sharing a folder did).
  const tmp = `${THREADS_FILE}.${process.pid}.tmp`;
  // Owner-only: "ask" threads store the token the agent uses to reach the approval tool.
  fs.writeFileSync(tmp, JSON.stringify([...state().threads.values()], null, 2), { mode: 0o600 });
  renameRetry(tmp, THREADS_FILE);
  fs.chmodSync(THREADS_FILE, 0o600);
}

export function listThreads(): Thread[] {
  return [...state().threads.values()]
    .filter((t) => !t.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Every thread, archived ones included. */
export function allThreads(): Thread[] {
  return [...state().threads.values()];
}

/** Archived threads whose fix is still being checked, or was confirmed in the last week. */
export function listWatched(now = Date.now()): Thread[] {
  return [...state().threads.values()]
    .filter((t) => t.archived && t.verify && (t.verify.state !== "fixed" || now - t.verify.changedAt < 7 * 86_400_000))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getThread(id: string): Thread | undefined {
  return state().threads.get(id);
}

export function putThread(t: Thread) {
  state().threads.set(t.id, t);
  saveThreads();
}

/** Renames or pins a thread without moving it to the top of the list, as a real update would. */
export function setThreadMeta(id: string, patch: Pick<Partial<Thread>, "title" | "pinned">): Thread | undefined {
  const t = getThread(id);
  if (!t) return undefined;
  if (patch.title !== undefined) t.title = patch.title;
  // Unpinned threads don't carry the field, so older files and newer ones look the same.
  if (patch.pinned === true) t.pinned = true;
  else if (patch.pinned === false) delete t.pinned;
  saveThreads();
  return t;
}

/** Path of a thread's event log. Only call with ids of threads that exist. */
export function eventsFile(id: string) {
  return path.join(EVENTS_DIR, `${id}.jsonl`);
}

export function patchThread(id: string, patch: Partial<Thread>): Thread | undefined {
  const t = getThread(id);
  if (!t) return undefined;
  Object.assign(t, patch, { updatedAt: Date.now() });
  saveThreads();
  return t;
}

/** Only call with ids of threads that exist: the id becomes part of a file path. */
export function getEvents(id: string): ThreadEvent[] {
  const s = state();
  let events = s.events.get(id);
  if (!events) {
    const file = path.join(EVENTS_DIR, `${id}.jsonl`);
    events = fs.existsSync(file)
      ? fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as ThreadEvent)
      : [];
    s.events.set(id, events);
  }
  return events;
}

export function appendEvent(id: string, e: NewEvent): ThreadEvent {
  const events = getEvents(id);
  const full: ThreadEvent = {
    ...e,
    seq: events.length ? events[events.length - 1].seq + 1 : 1,
    ts: Date.now(),
  };
  events.push(full);
  fs.appendFileSync(path.join(EVENTS_DIR, `${id}.jsonl`), `${JSON.stringify(full)}\n`, { mode: 0o600 });
  return full;
}

/** Finds the live thread that owns an MCP token, comparing in constant time. */
export function threadForToken(token: string): Thread | undefined {
  const given = Buffer.from(token);
  for (const t of state().threads.values()) {
    if (t.archived || !t.mcpToken) continue;
    const want = Buffer.from(t.mcpToken);
    if (want.length === given.length && timingSafeEqual(want, given)) return t;
  }
  return undefined;
}
