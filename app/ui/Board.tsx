"use client";

import { useCallback, useEffect, useState } from "react";
import type { BoardData, InboxItem, ServiceId, ServiceSnapshot, WatchRow } from "@/lib/board/types";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Connections from "./Connections";
import FixDialog from "./FixDialog";
import { IconBoard, IconCheck, IconExternal, IconPlug, IconRefresh, IconWrench, ToneGlyph } from "./Icons";
import { SERVICE_NAME, ServiceChip } from "./ServiceChip";
import Spark from "./Spark";
import { FIX_LABEL } from "./VerifyBanner";

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function FixBadge({ fix }: { fix: NonNullable<InboxItem["fix"]> }) {
  const f = FIX_LABEL[fix.state];
  return (
    <a className={`badge ${f.badge}`} href={`#${fix.threadId}`} title={fix.reason ?? fix.title}>
      {fix.state === "fixed" && <IconCheck size={11} />}
      {f.label}
    </a>
  );
}

function Fixes({ rows }: { rows: WatchRow[] }) {
  if (!rows.length) return null;
  return (
    <div role="region" aria-labelledby="fixes-h" style={{ marginTop: 18 }}>
      <div className="section-head">
        <h3 id="fixes-h">Fixes being checked</h3>
        <span className="muted" style={{ fontSize: 12 }}>
          Re-checked on every refresh
        </span>
      </div>
      <ul className="group" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rows.map((r) => (
          <li key={r.threadId} className="row">
            <ToneGlyph tone={FIX_LABEL[r.state].tone} />
            <a className="row-title" href={`#${r.threadId}`}>
              {r.title}
            </a>
            <span className="row-when">{ago(r.changedAt)}</span>
            <div className="row-detail">{r.reason}</div>
            <div className="row-foot">
              <ServiceChip id={r.service} />
              <span className={`badge ${FIX_LABEL[r.state].badge}`}>{FIX_LABEL[r.state].label}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Inbox({ items, watching, onFix }: { items: InboxItem[]; watching: WatchRow[]; onFix: (i: InboxItem) => void }) {
  const urgent = items.filter((i) => i.tone === "bad" || i.tone === "warn").length;
  return (
    <section className="inbox" aria-labelledby="inbox-h">
      <div className="section-head">
        <h2 id="inbox-h">Inbox</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {urgent ? `${urgent} need${urgent === 1 ? "s" : ""} attention` : "All clear"}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="group" style={{ padding: "28px 16px", textAlign: "center", color: "var(--text-2)" }}>
          Nothing needs you right now.
        </div>
      ) : (
        <ul className="group" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {items.map((i) => (
            <li key={`${i.service}-${i.id}`} className="row">
              <ToneGlyph tone={i.tone} />
              <a className="row-title" href={i.href} target="_blank" rel="noreferrer">
                {i.title}
              </a>
              <span className="row-when">{ago(i.at)}</span>
              {i.detail && <div className="row-detail">{i.detail}</div>}
              <div className="row-foot">
                <ServiceChip id={i.service} />
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {SERVICE_NAME[i.service]}
                  {i.refs?.sha && <span className="mono"> · {i.refs.sha.slice(0, 7)}</span>}
                </span>
                {i.impact?.reason && (i.tone === "bad" || i.tone === "warn") && (
                  <span className={`badge impact ${i.tone === "bad" ? "red" : "orange"}`} title="Why it ranks here">
                    {i.impact.reason}
                  </span>
                )}
                {i.fix && <FixBadge fix={i.fix} />}
                {!i.fix && i.draft === "ready" && (
                  <span className="badge green" title="The evidence is gathered. Nothing runs until you press Start.">
                    <IconCheck size={11} /> Ready to fix
                  </span>
                )}
                {!i.fix && i.draft === "drafting" && <span className="muted" style={{ fontSize: 11.5 }}>Drafting…</span>}
                {(i.tone === "bad" || i.tone === "warn") && (!i.fix || i.fix.state === "still") && (
                  <button className="btn tinted sm" style={{ marginLeft: "auto" }} onClick={() => onFix(i)}>
                    <IconWrench size={13} /> {i.fix ? "Continue fix…" : "Fix…"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Fixes rows={watching} />
    </section>
  );
}

function ServiceBlock({ s, onFix }: { s: ServiceSnapshot; onFix: () => void }) {
  return (
    <section aria-label={s.label}>
      <div className="section-head">
        <h3>
          <ServiceChip id={s.service} />
          {s.label}
          {s.badge && <span className="badge orange">{s.badge}</span>}
        </h3>
        {s.href && (
          <a href={s.href} target="_blank" rel="noreferrer" style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
            Open <IconExternal size={12} />
          </a>
        )}
      </div>
      {s.ok ? (
        <div className="widgets">
          {s.metrics.map((m) => (
            <div key={m.id} className={`widget ${m.tone === "bad" ? "bad" : ""}`}>
              <div className="w-label">
                {m.tone && m.tone !== "neutral" && <span className={`dot ${m.tone}`} />}
                {m.label}
              </div>
              <div className="w-value">
                {m.href ? (
                  <a href={m.href} target="_blank" rel="noreferrer">
                    {m.value}
                  </a>
                ) : (
                  m.value
                )}
              </div>
              {m.sub && <div className="w-sub">{m.sub}</div>}
              {m.series && <Spark values={m.series} tone={m.tone} />}
            </div>
          ))}
        </div>
      ) : (
        <div className="group svc-error">
          <span>{s.error}</span>
          <button className="btn sm" onClick={onFix}>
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
    } catch {
      // Offline: the sidebar says so; keep showing the last board.
    } finally {
      setRefreshing(false);
    }
  }, []);

  // A draft takes a second or two: check back soon instead of waiting a minute.
  const drafting = !!data?.inbox.some((i) => i.draft === "drafting");
  useEffect(() => {
    if (!drafting) return;
    const t = setTimeout(() => load(), 2000);
    return () => clearTimeout(t);
  }, [drafting, data, load]);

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
      <div className="scroll">
        <header className="toolbar">
          <div className="toolbar-row">
            <h1>Board</h1>
            <div className="actions">
              {data?.demo && <span className="badge orange">Demo data</span>}
              {updated && <span className="muted" style={{ fontSize: 12 }}>Updated {ago(updated)}</span>}
              <button className="icon-btn" aria-label="Refresh" title="Refresh" onClick={() => load(true)} disabled={refreshing}>
                <IconRefresh size={15} />
              </button>
              <button className="btn" onClick={() => setConn({ open: true })}>
                <IconPlug size={14} /> Connections
              </button>
            </div>
          </div>
        </header>

        {!data ? (
          <div className="empty muted">Loading…</div>
        ) : data.snapshots.length === 0 ? (
          <div className="empty">
            <div className="empty-mark">
              <IconBoard size={22} />
            </div>
            <h1>Connect your stack</h1>
            <p>
              Add read-only tokens and Seamwell shows deploys, CI, errors, revenue and usage in one place. Anything that needs
              attention lands in the inbox, ready to hand to an agent.
            </p>
            <div className="connect-grid">
              {(Object.keys(SERVICE_NAME) as ServiceId[]).map((id) => (
                <button key={id} className="btn" onClick={() => setConn({ open: true, id })}>
                  <ServiceChip id={id} /> {SERVICE_NAME[id]}
                </button>
              ))}
            </div>
            <p style={{ fontSize: 12 }}>
              Want a look first? Run <span className="mono">npm run dev:demo</span>.
            </p>
          </div>
        ) : (
          <div className="board">
            <Inbox items={data.inbox} watching={data.watching ?? []} onFix={setFixing} />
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
