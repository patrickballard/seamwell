"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Board from "./Board";
import { IconBoard, IconPlus, IconThread } from "./Icons";
import NewThread from "./NewThread";
import ThreadPane from "./ThreadPane";
import { useAppearance, usePrefs } from "./usePrefs";
import { FIX_LABEL } from "./VerifyBanner";

const AGENT_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

export function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** `null` is the board; any other value is a thread id. Mirrored in the URL hash. */
type View = string | null;

export default function App() {
  const [threads, setThreads] = useState<ThreadView[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [view, setView] = useState<View>(null);
  const [showNew, setShowNew] = useState(false);
  const waitingBefore = useRef(new Set<string>());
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

  // Archived fix threads stay in the sidebar while Seamwell checks whether the fix held.
  const open = threads.filter((t) => !t.archived);
  const watched = threads.filter((t) => t.archived);
  const item = (t: ThreadView) => {
    const v = t.verify ? FIX_LABEL[t.verify.state] : undefined;
    const state = t.waiting ? "waiting" : t.status === "preparing" ? "preparing" : t.running ? "running" : v ? v.dot : t.status;
    return (
      <button key={t.id} className={`side-item ${t.id === view ? "on" : ""}`} onClick={() => go(t.id)} title={t.title}>
        <span className="ic">
          <IconThread />
        </span>
        <span className="t">{t.title}</span>
        <span className="s">
          <span className={`dot ${state}`} />
          {t.waiting ? "Needs you" : t.status === "preparing" ? "Setting up" : v && !t.running ? v.label : agentLabel(t.agent)}
          <span style={{ marginLeft: "auto" }}>{ago(t.updatedAt)}</span>
        </span>
      </button>
    );
  };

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
        </div>
        <button className="btn primary side-new" onClick={() => setShowNew(true)}>
          <IconPlus size={14} /> New thread
        </button>

        <div className="side-list">
          <button className={`side-item ${view === null ? "on" : ""}`} onClick={() => go(null)}>
            <span className="ic">
              <IconBoard />
            </span>
            <span className="t">Board</span>
          </button>
        </div>

        <div className="side-label">Threads</div>
        <div className="side-list grow">
          {open.length === 0 && <p className="side-empty">No threads yet</p>}
          {open.map(item)}
          {watched.length > 0 && <div className="side-label">Watching</div>}
          {watched.map(item)}
        </div>

        {offline && (
          <div className="offline" role="status">
            <span className="dot bad" /> Can&apos;t reach the Seamwell server. Start it with <span className="mono">npm run dev</span>.
          </div>
        )}
        <div className="side-foot" aria-label="Agent CLIs">
          {agents.map((a) => (
            <span key={a.id} title={a.version} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className={`dot ${a.installed ? "ok" : ""}`} />
              {a.label}
              {!a.installed && <span style={{ color: "var(--text-3)" }}>not installed</span>}
            </span>
          ))}
        </div>
      </aside>

      <main className="main">
        {view ? (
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
          <Board agents={agents} onThreadCreated={added} />
        )}
      </main>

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
    </div>
  );
}
