"use client";

import { useCallback, useEffect, useState } from "react";
import type { BoardData, InboxItem, ServiceId, ServiceSnapshot } from "@/lib/board/types";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Connections from "./Connections";
import FixDialog from "./FixDialog";
import { SERVICE_NAME, ServiceChip } from "./ServiceChip";
import Spark from "./Spark";

const NAME = SERVICE_NAME;

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function Inbox({ items, onFix }: { items: InboxItem[]; onFix: (i: InboxItem) => void }) {
  return (
    <section className="inbox" aria-labelledby="inbox-h">
      <div className="section-h">
        <h2 id="inbox-h">Inbox</h2>
        <span className="muted">{items.filter((i) => i.tone === "bad" || i.tone === "warn").length} need attention</span>
      </div>
      {items.length === 0 ? (
        <p className="muted" style={{ padding: "12px 0" }}>Nothing needs you right now.</p>
      ) : (
        <ul className="inbox-list">
          {items.map((i) => (
            <li key={`${i.service}-${i.id}`} className="inbox-item">
              <span className={`stripe ${i.tone}`} />
              <ServiceChip id={i.service} />
              <div className="inbox-body">
                <a className="inbox-title" href={i.href} target="_blank" rel="noreferrer">
                  {i.title}
                </a>
                {i.detail && <div className="inbox-detail">{i.detail}</div>}
                {i.refs?.sha && <span className="ref mono">{i.refs.sha.slice(0, 7)}</span>}
                {(i.tone === "bad" || i.tone === "warn") && (
                  <button className="btn small fix-btn" onClick={() => onFix(i)}>
                    Fix with agent…
                  </button>
                )}
              </div>
              <span className="when mono">{ago(i.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ServiceBlock({ s, onFix }: { s: ServiceSnapshot; onFix: () => void }) {
  return (
    <section className="svc" aria-label={s.label}>
      <div className="section-h">
        <h3>
          <ServiceChip id={s.service} />
          {s.label}
          {s.badge && <span className="badge">{s.badge}</span>}
        </h3>
        <span className="muted mono" style={{ fontSize: 12 }}>
          {s.href && (
            <a href={s.href} target="_blank" rel="noreferrer">
              Open ↗
            </a>
          )}
        </span>
      </div>
      {s.ok ? (
        <div className="tiles">
          {s.metrics.map((m) => (
            <div key={m.id} className={`tile ${m.tone ?? ""}`}>
              <div className="tile-label">
                {m.tone && m.tone !== "neutral" && <span className={`dot tone-${m.tone}`} />}
                {m.label}
              </div>
              <div className="tile-value">
                {m.href ? (
                  <a href={m.href} target="_blank" rel="noreferrer">
                    {m.value}
                  </a>
                ) : (
                  m.value
                )}
              </div>
              {m.sub && <div className="tile-sub">{m.sub}</div>}
              {m.series && <Spark values={m.series} tone={m.tone} />}
            </div>
          ))}
        </div>
      ) : (
        <div className="svc-error">
          <span>{s.error}</span>
          <button className="btn small" onClick={onFix}>
            Check connection
          </button>
        </div>
      )}
    </section>
  );
}

export default function Board({ agents, onThreadCreated }: { agents: AgentInfo[]; onThreadCreated: (t: ThreadView) => void }) {
  const [data, setData] = useState<BoardData | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [conn, setConn] = useState<{ open: boolean; id?: ServiceId }>({ open: false });
  const [fixing, setFixing] = useState<InboxItem | null>(null);
  const [, tick] = useState(0);

  const load = useCallback(async (force = false) => {
    setRefreshing(true);
    try {
      const res = await fetch(`/api/board${force ? "?refresh=1" : ""}`);
      if (res.ok) setData(await res.json());
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load();
      tick((n) => n + 1);
    }, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const updated = data?.snapshots.length ? Math.min(...data.snapshots.map((s) => s.fetchedAt)) : null;

  return (
    <>
      <header className="head">
        <div className="head-row" style={{ paddingBottom: 12 }}>
          <div>
            <h1>Board</h1>
            <div className="meta">
              {data?.demo && <span className="badge">demo data</span>}
              {updated && <span>Updated {ago(updated)}</span>}
            </div>
          </div>
          <div className="actions">
            <button className="btn small" onClick={() => load(true)} disabled={refreshing}>
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <button className="btn small" onClick={() => setConn({ open: true })}>
              Connections
            </button>
          </div>
        </div>
      </header>

      <div className="scroll">
        {!data ? (
          <div className="empty muted">Loading the board…</div>
        ) : data.snapshots.length === 0 ? (
          <div className="empty">
            <h1>Connect your stack</h1>
            <p className="muted">
              Add read-only tokens and the board shows deploys, CI, errors, revenue and usage in one place. Problems land in the
              inbox.
            </p>
            <div className="connect-grid">
              {(Object.keys(NAME) as ServiceId[]).map((id) => (
                <button key={id} className="btn" onClick={() => setConn({ open: true, id })}>
                  <ServiceChip id={id} /> {NAME[id]}
                </button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 12 }}>
              Want to look first? Run <span className="mono">npm run dev:demo</span> for sample data.
            </p>
          </div>
        ) : (
          <div className="board">
            <Inbox items={data.inbox} onFix={setFixing} />
            <div className="services">
              {data.snapshots.map((s) => (
                <ServiceBlock key={s.service} s={s} onFix={() => setConn({ open: true, id: s.service })} />
              ))}
            </div>
          </div>
        )}
      </div>

      {fixing && (
        <FixDialog
          item={fixing}
          agents={agents}
          onClose={() => setFixing(null)}
          onCreated={(t) => {
            setFixing(null);
            onThreadCreated(t);
          }}
        />
      )}
      {conn.open && <Connections initial={conn.id} onClose={() => setConn({ open: false })} onChanged={() => load(true)} />}
    </>
  );
}
