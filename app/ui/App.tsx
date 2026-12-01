"use client";

import { useCallback, useEffect, useState } from "react";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Board from "./Board";
import NewThread from "./NewThread";
import ThreadPane from "./ThreadPane";

const AGENT_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

export function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** `null` is the board; any other value is a thread id. Mirrored in the URL hash. */
type View = string | null;

export default function App() {
  const [threads, setThreads] = useState<ThreadView[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [view, setView] = useState<View>(null);
  const [showNew, setShowNew] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/threads");
    if (res.ok) setThreads(await res.json());
  }, []);

  useEffect(() => {
    fetch("/api/agents")
      .then((r) => (r.ok ? r.json() : []))
      .then(setAgents);
    const fromHash = location.hash.slice(1);
    if (fromHash && fromHash !== "board") setView(fromHash);
    refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [refresh]);

  const go = (v: View) => {
    setView(v);
    history.replaceState(null, "", v ? `#${v}` : location.pathname);
  };

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <span className="jack" aria-hidden="true" />
          Patchbay
        </div>
        <button className="btn primary new" onClick={() => setShowNew(true)}>
          New thread
        </button>
        <div className="list" style={{ flex: "none", paddingBottom: 0 }}>
          <button className={`item ${view === null ? "on" : ""}`} onClick={() => go(null)}>
            <span className="t">Board</span>
            <span className="m">Inbox, deploys, errors, revenue</span>
          </button>
        </div>
        <div className="list">
          <div className="list-label">Threads</div>
          {threads.length === 0 && <p className="muted" style={{ padding: "4px 8px", margin: 0 }}>No threads yet.</p>}
          {threads.map((t) => (
            <button key={t.id} className={`item ${t.id === view ? "on" : ""}`} onClick={() => go(t.id)}>
              <span className="t">{t.title}</span>
              <span className="m">
                <span className={`dot ${t.waiting ? "stopped" : t.running ? "running" : t.status}`} />
                {t.waiting ? "Needs you · " : ""}
                {AGENT_LABEL[t.agent]} · {ago(t.updatedAt)}
                {t.costUsd > 0 && ` · $${t.costUsd.toFixed(2)}`}
              </span>
            </button>
          ))}
        </div>
        <div className="agents" aria-label="Agent CLIs">
          {agents.map((a) => (
            <span key={a.id} className="muted" title={a.version}>
              <span className={`dot ${a.installed ? "idle" : ""}`} style={{ display: "inline-block", marginRight: 6 }} />
              {a.label} {a.installed ? "" : "· not installed"}
            </span>
          ))}
        </div>
      </aside>

      <main className="main">
        {view ? (
          <ThreadPane
            key={view}
            id={view}
            onArchived={() => {
              go(null);
              refresh();
            }}
          />
        ) : (
          <Board
            agents={agents}
            onThreadCreated={(t) => {
              setThreads((prev) => [t, ...prev]);
              go(t.id);
            }}
          />
        )}
      </main>

      {showNew && (
        <NewThread
          agents={agents}
          onClose={() => setShowNew(false)}
          onCreated={(t) => {
            setShowNew(false);
            setThreads((prev) => [t, ...prev]);
            go(t.id);
          }}
        />
      )}
    </div>
  );
}
