"use client";

import { AGENTS } from "@/lib/agent-info";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, InboxItem, ServiceId } from "@/lib/board/types";
import { findShortcut, formatBinding, matches, type CommandId, type Scope } from "@/lib/shortcuts";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Board from "./Board";
import { APP_VIEW, AppPane, AppSheet, AppsNav, useApps } from "./Apps";
import { dispatchCommand } from "./commands";
import Connections from "./Connections";
import FixDialog from "./FixDialog";
import { IconBoard, IconPlus } from "./Icons";
import NewThread from "./NewThread";
import Palette from "./Palette";
import SettingsSheet from "./SettingsSheet";
import Sheet from "./Sheet";
import { IconChart, IconGear, IconSearch } from "./ShellIcons";
import ShortcutsSheet, { useMac } from "./ShortcutsSheet";
import Sidebar, { layout, useCollapsed } from "./Sidebar";
import StackSheet from "./StackSheet";
import ThreadPane from "./ThreadPane";
import Usage from "./Usage";
import { useAppearance, usePrefs } from "./usePrefs";

const AGENT_LABEL: Record<string, string> = Object.fromEntries(Object.values(AGENTS).map((a) => [a.id, a.label]));

export function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** `null` is the board, "usage" is the usage page, "app:<id>" is an app; any other value is a thread id. Mirrored in the URL hash. */
type View = string | null;
const USAGE = "usage";

/** Text boxes, where single-key shortcuts must not fire. Checkboxes and buttons don't count. */
function isField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(el.type);
}

/** The approval card that has focus, and its id. The card carries `data-approval-id`; older markup is read from its deny box. */
function focusedApproval(el: EventTarget | null): { card: HTMLElement; id: string } | null {
  if (!(el instanceof HTMLElement)) return null;
  const card = el.closest<HTMLElement>("[data-approval-id], .alert.open");
  if (!card) return null;
  const id = card.dataset.approvalId ?? card.querySelector<HTMLInputElement>('input[id^="deny-"]')?.id.slice(5);
  return id ? { card, id } : null;
}

const urgent = (i: InboxItem) => (i.tone === "bad" || i.tone === "warn") && (!i.fix || i.fix.state === "still");

export default function App() {
  const [threads, setThreads] = useState<ThreadView[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [view, setView] = useState<View>(null);
  const [showNew, setShowNew] = useState(false);
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [settings, setSettings] = useState(false);
  const [filter, setFilter] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, toggleGroup] = useCollapsed();
  const [boardKey, setBoardKey] = useState(0);
  const [board, setBoard] = useState<{ data: BoardData; at: number } | null>(null);
  const [fixing, setFixing] = useState<InboxItem | null>(null);
  const [conn, setConn] = useState<{ open: boolean; id?: ServiceId }>({ open: false });
  const [customize, setCustomize] = useState(false);
  const [archiving, setArchiving] = useState<{ id: string; error?: string; busy?: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const [apps, loadApps] = useApps();
  const [addingApp, setAddingApp] = useState(false);
  // A task an app suggested, shown in the new-thread sheet until you start it or close it.
  const [suggested, setSuggested] = useState<{ prompt: string; app: string; resolve: (r: { started: boolean; threadId?: string }) => void } | null>(null);
  const suggestTask = useCallback(
    (t: { prompt: string; title?: string; app: string }) => new Promise<{ started: boolean; threadId?: string }>((resolve) => setSuggested({ prompt: t.prompt, app: t.app, resolve })),
    [],
  );
  const filterRef = useRef<HTMLInputElement>(null);
  const waitingBefore = useRef(new Set<string>());
  const mac = useMac();
  useAppearance(usePrefs());

  const [offline, setOffline] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/threads");
      if (res.ok) setThreads(await res.json());
      setOffline(false);
    } catch {
      setOffline(true); // the server stopped; keep the last list and say so
    }
  }, []);

  useEffect(() => {
    fetch("/api/agents")
      .then((r) => (r.ok ? r.json() : []))
      .then(setAgents);
    // Follow the address bar: pasted links, back/forward and hand-edited #ids all switch the view.
    const fromHash = () => {
      const h = location.hash.slice(1);
      setView(h && h !== "board" ? h : null);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    window.addEventListener("popstate", fromHash);
    refresh();
    const t = setInterval(refresh, 2500);
    return () => {
      clearInterval(t);
      window.removeEventListener("hashchange", fromHash);
      window.removeEventListener("popstate", fromHash);
    };
  }, [refresh]);

  // Approvals block the agent, so surface them: a count in the tab title and a notification when hidden.
  useEffect(() => {
    const waiting = threads.filter((t) => t.waiting > 0);
    document.title = waiting.length ? `(${waiting.length}) Seamwell` : "Seamwell";
    for (const t of waiting) {
      if (waitingBefore.current.has(t.id)) continue;
      try {
        if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {
          const n = new Notification(`${agentLabel(t.agent)} needs your approval`, { body: t.title, tag: t.id });
          n.onclick = () => {
            window.focus();
            go(t.id);
          };
        }
      } catch {}
    }
    waitingBefore.current = new Set(waiting.map((t) => t.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // The detected agent's own label, so demo mode says "Demo agent" rather than "Claude Code".
  const agentLabel = (id: string) => agents.find((a) => a.id === id)?.label ?? AGENT_LABEL[id] ?? id;

  const go = (v: View) => {
    setView(v);
    // pushState so Back returns to the previous thread or the board.
    if ((location.hash.slice(1) || null) !== v) history.pushState(null, "", v ? `#${v}` : location.pathname);
  };

  const added = (t: ThreadView) => {
    setThreads((prev) => [t, ...prev.filter((p) => p.id !== t.id)]);
    go(t.id);
  };

  const { sections, order } = useMemo(() => layout(threads, filter, collapsed), [threads, filter, collapsed]);
  const threadId = view && view !== USAGE && !view.startsWith(APP_VIEW) ? view : null;
  // An app opened by link (or added in another tab) that the sidebar doesn't list yet.
  const appId = view?.startsWith(APP_VIEW) ? view.slice(APP_VIEW.length) : null;
  useEffect(() => {
    if (appId && !apps.some((a) => a.id === appId)) void loadApps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);
  const current = threads.find((t) => t.id === threadId);

  // ---------- Thread edits ----------

  async function patchThread(id: string, patch: { title?: string; pinned?: boolean }) {
    setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const res = await fetch(`/api/threads/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      if (!res.ok) setNotice((await res.json()).error ?? "Couldn't save that change.");
    } catch {
      setNotice("Couldn't reach the Seamwell server.");
    }
    refresh();
  }

  async function archive(id: string) {
    setArchiving({ id, busy: true });
    try {
      const res = await fetch(`/api/threads/${id}`, { method: "DELETE" });
      if (!res.ok) {
        setArchiving({ id, error: (await res.json()).error ?? "Couldn't archive." });
        return;
      }
      setArchiving(null);
      if (view === id) go(null);
      refresh();
    } catch {
      setArchiving({ id, error: "Couldn't reach the Seamwell server." });
    }
  }

  // ---------- Board data, for the palette's inbox and sheets opened from outside the board ----------

  async function loadBoard(force = false): Promise<BoardData | null> {
    if (!force && board && Date.now() - board.at < 60_000) return board.data;
    try {
      const res = await fetch(`/api/board${force ? "?refresh=1" : ""}`);
      if (!res.ok) return board?.data ?? null;
      const data = (await res.json()) as BoardData;
      setBoard({ data, at: Date.now() });
      return data;
    } catch {
      return board?.data ?? null;
    }
  }

  useEffect(() => {
    if (palette) void loadBoard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette]);

  // ---------- Commands ----------

  async function run(id: CommandId, ctx: { binding?: string; approvalId?: string; card?: HTMLElement } = {}) {
    const tid = threadId ?? undefined;
    switch (id) {
      case "palette.open":
        return setPalette((p) => !p);
      case "shortcuts.open":
        return setShortcuts(true);
      case "settings.open":
        return setSettings(true);
      case "thread.new":
        return setShowNew(true);
      case "sheet.close":
      case "thread.send":
        return;
      case "go.board":
        return go(null);
      case "go.usage":
        return go(USAGE);
      case "thread.jump": {
        const n = Number(ctx.binding?.slice(-1));
        const t = order[n - 1];
        if (t) go(t.id);
        return;
      }
      case "thread.prev":
      case "thread.next": {
        if (!order.length) return;
        const at = order.findIndex((t) => t.id === threadId);
        const next = at < 0 ? (id === "thread.next" ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + (id === "thread.next" ? 1 : -1)));
        go(order[next].id);
        return;
      }
      case "sidebar.filter":
        filterRef.current?.focus();
        filterRef.current?.select();
        return;
      case "thread.toggleChanges":
        if (tid) dispatchCommand({ id, threadId: tid });
        return;
      case "thread.stop":
        if (!tid || dispatchCommand({ id, threadId: tid })) return;
        await fetch(`/api/threads/${tid}/stop`, { method: "POST" }).catch(() => {});
        return;
      case "thread.archive":
        if (!current || current.archived) return;
        if (current.running) return setNotice("Stop the agent before archiving this thread.");
        if (!dispatchCommand({ id, threadId: current.id })) setArchiving({ id: current.id });
        return;
      case "thread.rename":
        if (!current || current.archived) return;
        if (!order.some((t) => t.id === current.id)) {
          setFilter("");
          if (collapsed.has(current.repoPath)) toggleGroup(current.repoPath);
        }
        return setRenaming(current.id);
      case "thread.pin":
        if (current) void patchThread(current.id, { pinned: !current.pinned });
        return;
      case "approval.approve":
      case "approval.deny": {
        if (!tid || !ctx.approvalId) return;
        if (dispatchCommand({ id, threadId: tid, approvalId: ctx.approvalId })) return;
        const message = id === "approval.deny" ? ctx.card?.querySelector<HTMLInputElement>('input[type="text"]')?.value : undefined;
        const res = await fetch(`/api/threads/${tid}/approvals`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: ctx.approvalId, answer: id === "approval.approve" ? "allow" : "deny", message }),
        }).catch(() => null);
        if (!res?.ok) setNotice("Couldn't send your answer.");
        return;
      }
      case "board.refresh":
        if (dispatchCommand({ id })) return;
        setNotice("Refreshing the board…");
        await loadBoard(true);
        setBoardKey((k) => k + 1);
        setNotice("Board refreshed.");
        return;
      case "board.fixTop": {
        if (dispatchCommand({ id })) return;
        const data = await loadBoard(true);
        const top = data?.inbox.find(urgent);
        if (top) setFixing(top);
        else setNotice(data ? "Nothing in the inbox needs fixing." : "Couldn't load the board.");
        return;
      }
      case "board.connections":
        if (!dispatchCommand({ id })) setConn({ open: true });
        return;
      case "board.customize":
        if (dispatchCommand({ id })) return;
        await loadBoard();
        setCustomize(true);
        return;
    }
  }

  // One key handler for the whole app, driven by the registry in lib/shortcuts.ts.
  const runRef = useRef(run);
  runRef.current = run;
  const stateRef = useRef({ view, palette });
  stateRef.current = { view, palette };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const { view: v, palette: p } = stateRef.current;
      // A sheet or the palette is open: it owns the keyboard. ⌘K still closes the palette.
      if (document.querySelector('[aria-modal="true"]')) {
        if (p && matches("mod+k", e, mac)) {
          e.preventDefault();
          setPalette(false);
        }
        return;
      }
      const inField = isField(e.target);
      const scopes = new Set<Scope>(["global"]);
      const inThread = !!v && v !== USAGE;
      if (inThread) scopes.add("thread");
      if (v === null) scopes.add("board");
      const approval = inThread && !inField ? focusedApproval(e.target) : null;
      if (approval) scopes.add("approval");
      const hit = findShortcut(e, mac, scopes, inField);
      if (!hit) return;
      if (e.repeat && hit.shortcut.id !== "thread.prev" && hit.shortcut.id !== "thread.next") return;
      e.preventDefault();
      void runRef.current(hit.shortcut.id, { binding: hit.binding, approvalId: approval?.id, card: approval?.card });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  const archivingThread = archiving ? threads.find((t) => t.id === archiving.id) : undefined;

  return (
    <div className="shell">
      <aside className="sidebar glass">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 10 10">
              <circle cx="2.5" cy="5" r="1.6" fill="currentColor" />
              <circle cx="7.5" cy="5" r="1.6" fill="currentColor" />
            </svg>
          </span>
          Seamwell
          <span className="brand-acts">
            <button className="icon-btn sm plain-icon" aria-label="Search and commands" aria-keyshortcuts="Meta+K Control+K" title={`Search and commands (${formatBinding("mod+k", mac)})`} onClick={() => setPalette(true)}>
              <IconSearch size={14} />
            </button>
            <button className="icon-btn sm plain-icon" aria-label="Settings" title={`Settings (${formatBinding("mod+,", mac)})`} onClick={() => setSettings(true)}>
              <IconGear size={14} />
            </button>
          </span>
        </div>
        <button className="btn primary side-new" onClick={() => setShowNew(true)} title={`New thread (${formatBinding("mod+alt+n", mac)})`}>
          <IconPlus size={14} /> New thread
        </button>

        <div className="side-list side-nav">
          <button className={`side-item ${view === null ? "on" : ""}`} onClick={() => go(null)} aria-current={view === null ? "page" : undefined} title={`Board (${formatBinding("mod+b", mac)})`}>
            <span className="ic">
              <IconBoard />
            </span>
            <span className="t">Board</span>
          </button>
          <button className={`side-item ${view === USAGE ? "on" : ""}`} onClick={() => go(USAGE)} aria-current={view === USAGE ? "page" : undefined} title={`Usage (${formatBinding("mod+shift+u", mac)})`}>
            <span className="ic">
              <IconChart />
            </span>
            <span className="t">Usage</span>
          </button>
        </div>

        <AppsNav apps={apps} view={view} onGo={go} onAdd={() => setAddingApp(true)} />

        <Sidebar
          sections={sections}
          order={order}
          view={view}
          filter={filter}
          setFilter={setFilter}
          filterRef={filterRef}
          renaming={renaming}
          setRenaming={setRenaming}
          onToggleGroup={toggleGroup}
          onGo={go}
          onPin={(id, pinned) => void patchThread(id, { pinned })}
          onRename={(id, title) => void patchThread(id, { title })}
          agentLabel={agentLabel}
          ago={ago}
        />

        {offline && (
          <div className="offline" role="status">
            <span className="dot bad" /> Can&apos;t reach the Seamwell server. Start it with <span className="mono">npm run dev</span>.
          </div>
        )}
        <div className="side-foot" aria-label="Agent CLIs">
          {agents
            .filter((a) => a.installed || a.id === "claude")
            .map((a) => (
              <span key={a.id} title={a.version} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className={`dot ${a.installed ? "ok" : ""}`} />
                {a.label}
                {!a.installed && <span style={{ color: "var(--text-3)" }}>not installed</span>}
              </span>
            ))}
          {agents.some((a) => !a.installed && a.id !== "claude") && (
            <span style={{ color: "var(--text-3)" }} title={agents.filter((a) => !a.installed).map((a) => a.label).join(", ")}>
              {agents.filter((a) => !a.installed && a.id !== "claude").length} more agents available to install
            </span>
          )}
          <button className="side-keys" onClick={() => setShortcuts(true)}>
            Keyboard shortcuts <kbd>{formatBinding("mod+/", mac)}</kbd>
          </button>
        </div>
      </aside>

      <main className="main">
        {view === USAGE ? (
          <Usage onOpenThread={go} agentLabel={agentLabel} />
        ) : view?.startsWith(APP_VIEW) ? (
          <AppPane
            key={view}
            id={view.slice(APP_VIEW.length)}
            board={board && Date.now() - board.at < 60_000 ? board.data : null}
            onSuggest={suggestTask}
            onChanged={() => void loadApps()}
            onRemoved={() => {
              void loadApps();
              go(null);
            }}
          />
        ) : view ? (
          <ThreadPane
            key={view}
            id={view}
            agentLabel={agentLabel}
            onArchived={() => {
              go(null);
              refresh();
            }}
          />
        ) : (
          <Board key={boardKey} agents={agents} onThreadCreated={added} />
        )}
      </main>

      {notice && (
        <div className="toast glass" role="status">
          {notice}
        </div>
      )}

      {showNew && (
        <NewThread
          agents={agents}
          onClose={() => setShowNew(false)}
          onCreated={(t) => {
            setShowNew(false);
            added(t);
          }}
        />
      )}
      {addingApp && (
        <AppSheet
          onClose={() => setAddingApp(false)}
          onSaved={(a) => {
            setAddingApp(false);
            void loadApps();
            go(APP_VIEW + a.id);
          }}
        />
      )}
      {suggested && (
        <NewThread
          agents={agents}
          initialPrompt={suggested.prompt}
          subtitle={`Suggested by ${suggested.app}. Check the task: nothing starts until you click Start.`}
          onClose={() => {
            suggested.resolve({ started: false });
            setSuggested(null);
          }}
          onCreated={(t) => {
            suggested.resolve({ started: true, threadId: t.id });
            setSuggested(null);
            setThreads((prev) => [t, ...prev.filter((p) => p.id !== t.id)]);
            setNotice(`Started "${t.title}"`);
          }}
        />
      )}
      {palette && (
        <Palette
          threads={[...order, ...threads.filter((t) => !order.includes(t))]}
          current={current}
          inbox={board?.data.inbox ?? null}
          agentLabel={agentLabel}
          onClose={() => setPalette(false)}
          onCommand={(id) => void run(id)}
          onOpenThread={go}
          onFix={setFixing}
        />
      )}
      {shortcuts && <ShortcutsSheet onClose={() => setShortcuts(false)} />}
      {settings && (
        <SettingsSheet
          onClose={() => setSettings(false)}
          onShortcuts={() => {
            setSettings(false);
            setShortcuts(true);
          }}
        />
      )}
      {fixing && (
        <FixDialog
          item={fixing}
          agents={agents}
          demoRepo={board?.data.demoRepo}
          onClose={() => setFixing(null)}
          onCreated={(t) => {
            setFixing(null);
            added(t);
          }}
        />
      )}
      {conn.open && (
        <Connections
          initial={conn.id}
          onClose={() => setConn({ open: false })}
          onChanged={() => {
            void loadBoard(true);
            setBoardKey((k) => k + 1);
          }}
        />
      )}
      {customize && (
        <StackSheet
          stack={board?.data.stack ?? []}
          snapshots={board?.data.snapshots ?? []}
          connected={board?.data.connected ?? []}
          onConnect={(id) => setConn({ open: true, id })}
          onClose={() => {
            setCustomize(false);
            setBoardKey((k) => k + 1);
          }}
        />
      )}
      {archiving && (
        <Sheet
          title="Archive this thread?"
          subtitle={archivingThread?.title}
          onClose={() => setArchiving(null)}
          footer={
            <>
              <button className="btn" onClick={() => setArchiving(null)}>
                Cancel
              </button>
              <button className="btn primary destructive-fill" autoFocus disabled={archiving.busy} onClick={() => archive(archiving.id)}>
                {archiving.busy ? "Archiving…" : "Archive"}
              </button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            Seamwell commits any uncommitted work to <span className="mono">{archivingThread?.branch}</span> and removes the worktree. The branch
            stays, so nothing is lost.
          </p>
          {archiving.error && <p className="form-error">{archiving.error}</p>}
        </Sheet>
      )}
    </div>
  );
}
