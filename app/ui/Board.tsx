"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { TOOL } from "@/lib/board/catalog";
import type { BoardData, InboxItem, Metric, ServiceId, ServiceSnapshot, WatchRow } from "@/lib/board/types";
import type { AgentInfo, ThreadView } from "@/lib/types";
import Connections from "./Connections";
import FixDialog from "./FixDialog";
import { IconCheck, IconChevronDown, IconCommit, IconExternal, IconPlug, IconPlus, IconRefresh, IconSliders, IconWrench, ToneGlyph } from "./Icons";
import { brandStyle, Logo, SERVICE_NAME } from "./ServiceChip";
import Spark from "./Spark";
import StackSheet, { ToolPicker } from "./StackSheet";
import { updatePrefs, usePrefs } from "./usePrefs";
import { FIX_LABEL } from "./VerifyBanner";

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const short = (t: number) => ago(t).replace(" ago", "");

const urgent = (i: InboxItem) => i.tone === "bad" || i.tone === "warn";

// ---------- Incident ----------

interface Incident {
  top: InboxItem;
  steps: InboxItem[];
  /** Every problem in the incident, including later ones from a tool already in `steps`. */
  all: InboxItem[];
  tools: ServiceId[];
  sha?: string;
  commit?: string;
  start: number;
}

/**
 * Problems in different tools that started together are usually one problem. The worst item anchors
 * it; anything urgent within three hours of it, or sharing its commit, joins it, along with the
 * production deploy that shipped just before. Shown only when at least two tools agree.
 */
function findIncident(inbox: InboxItem[]): Incident | null {
  const top = inbox.find((i) => i.tone === "bad");
  if (!top) return null;
  const WINDOW = 3 * 3_600_000;
  const shas = new Set(inbox.filter((i) => urgent(i) && Math.abs(i.at - top.at) <= WINDOW).flatMap((i) => (i.refs?.sha ? [i.refs.sha] : [])));
  // Serious problems in the window, plus anything pointing at the same commit. Warnings in the
  // window alone are usually unrelated noise, so they stay in the inbox but out of the story.
  const related = inbox.filter(
    (i) => (i.tone === "bad" && Math.abs(i.at - top.at) <= WINDOW) || (urgent(i) && !!i.refs?.sha && shas.has(i.refs.sha)),
  );
  const deploy = inbox
    .filter((i) => i.kind?.endsWith(".live") && i.at <= top.at + WINDOW && top.at - i.at <= 24 * 3_600_000)
    .sort((a, b) => b.at - a.at)[0];
  const all = [...(deploy ? [deploy] : []), ...related].sort((a, b) => a.at - b.at);
  const tools = [...new Set(all.map((s) => s.service))];
  if (tools.length < 2) return null;
  // One step per tool (its first sign of trouble), so the story reads as a sequence of tools.
  const seen = new Set<ServiceId>();
  const steps = all.filter((s) => !seen.has(s.service) && seen.add(s.service));
  const sha = deploy?.refs?.sha ?? related.find((i) => i.refs?.sha)?.refs?.sha;
  const commit = deploy?.detail?.split(" · ")[0];
  return { top, steps, all, tools, sha, commit, start: all[0].at };
}

function IncidentCard({ inc, onFix }: { inc: Incident; onFix: (i: InboxItem) => void }) {
  const problems = inc.all.filter(urgent);
  const MAX = 6;
  const shown = inc.steps.slice(0, MAX);
  const more = inc.steps.length - shown.length;
  const tools = new Set(problems.map((p) => p.service)).size;
  return (
    <section className="incident" aria-labelledby="incident-h">
      <div className="incident-main">
        <div className="incident-eyebrow">
          <span className="pulse" aria-hidden="true" />
          Live incident · started {ago(inc.start)}
        </div>
        <h2 id="incident-h">
          {problems.length} problems across {tools} tools, all starting{inc.sha ? " after one deploy" : " together"}
        </h2>
        <p className="incident-sub">
          Worst: <b>{inc.top.title}</b>
          {inc.top.impact?.reason && <span className="badge red">{inc.top.impact.reason}</span>}
        </p>
        <ol className="chain">
          {shown.map((s) => (
            <li key={`${s.service}-${s.id}`} className={`step tone-${s.tone}`} title={s.title}>
              <Logo id={s.service} size={22} tile />
              <span className="step-text">
                <span className="step-title">{s.kind?.endsWith(".live") ? "Deployed" : s.title}</span>
                <span className="step-when">
                  {SERVICE_NAME[s.service]} · {short(s.at)}
                </span>
              </span>
            </li>
          ))}
          {more > 0 && <li className="step more">+{more} more</li>}
        </ol>
      </div>
      <aside className="incident-side">
        {inc.sha && (
          <div className="suspect">
            <div className="suspect-label">
              <IconCommit size={13} /> Suspect commit
            </div>
            <div className="suspect-sha mono">{inc.sha.slice(0, 7)}</div>
            {inc.commit && <div className="suspect-msg">{inc.commit}</div>}
          </div>
        )}
        <button className="btn primary lg" onClick={() => onFix(inc.top)}>
          <IconWrench size={14} /> Fix with agent…
        </button>
        <span className="incident-note">
          {inc.top.draft === "ready" ? "Evidence from every tool is gathered. Nothing runs until you press Start." : "Seamwell gathers the evidence from every tool first."}
        </span>
      </aside>
    </section>
  );
}

// ---------- Inbox ----------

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
    <div role="region" aria-labelledby="fixes-h" style={{ marginTop: 22 }}>
      <div className="section-head">
        <h3 id="fixes-h">Fixes being checked</h3>
        <span className="muted" style={{ fontSize: 12 }}>
          Re-checked on every refresh
        </span>
      </div>
      <ul className="group plain-list">
        {rows.map((r) => (
          <li key={r.threadId} className="row">
            <span className="row-logo">
              <Logo id={r.service} size={28} tile />
              <span className="row-tone">
                <ToneGlyph tone={FIX_LABEL[r.state].tone} />
              </span>
            </span>
            <a className="row-title" href={`#${r.threadId}`}>
              {r.title}
            </a>
            <span className="row-when">{short(r.changedAt)}</span>
            <div className="row-detail">{r.reason}</div>
            <div className="row-foot">
              <span className={`badge ${FIX_LABEL[r.state].badge}`}>{FIX_LABEL[r.state].label}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Inbox({ items, watching, onFix }: { items: InboxItem[]; watching: WatchRow[]; onFix: (i: InboxItem) => void }) {
  const count = items.filter(urgent).length;
  return (
    <section className="inbox" aria-labelledby="inbox-h">
      <div className="section-head">
        <h2 id="inbox-h">Inbox</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {count ? `${count} need${count === 1 ? "s" : ""} attention` : "All clear"}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="group all-clear">
          <ToneGlyph tone="ok" />
          <div>
            <b>Nothing needs you right now.</b>
            <div className="muted">Problems from every tool on your board land here, worst first.</div>
          </div>
        </div>
      ) : (
        <ul className="group plain-list">
          {items.map((i) => (
            <li key={`${i.service}-${i.id}`} className={`row tone-${i.tone}`}>
              <span className="row-logo" title={SERVICE_NAME[i.service]}>
                <Logo id={i.service} size={28} tile />
                <span className="row-tone">
                  <ToneGlyph tone={i.tone} />
                </span>
              </span>
              <a className="row-title" href={i.href} target="_blank" rel="noreferrer">
                {i.title}
              </a>
              <span className="row-when">{short(i.at)}</span>
              {i.detail && <div className="row-detail">{i.detail}</div>}
              <div className="row-foot">
                <span className="row-src">
                  {SERVICE_NAME[i.service]}
                  {i.refs?.sha && <span className="mono"> · {i.refs.sha.slice(0, 7)}</span>}
                </span>
                {i.impact?.reason && urgent(i) && (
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
                {urgent(i) && (!i.fix || i.fix.state === "still") && (
                  <button className="btn tinted sm row-fix" onClick={() => onFix(i)}>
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

// ---------- Tools ----------

function MetricCell({ m }: { m: Metric }) {
  return (
    <div className={`metric ${m.tone === "bad" ? "bad" : ""}`}>
      <div className="m-label">
        {m.tone && m.tone !== "neutral" && m.tone !== "info" && <span className={`dot ${m.tone}`} />}
        {m.label}
      </div>
      <div className="m-value">
        {m.href ? (
          <a href={m.href} target="_blank" rel="noreferrer">
            {m.value}
          </a>
        ) : (
          m.value
        )}
      </div>
      {m.sub && <div className="m-sub">{m.sub}</div>}
      {m.series && <Spark values={m.series} tone={m.tone} />}
    </div>
  );
}

function Health({ items }: { items: InboxItem[] }) {
  const bad = items.filter((i) => i.tone === "bad").length;
  const warn = items.filter((i) => i.tone === "warn").length;
  if (bad) return <span className="health bad"><span className="dot bad" /> {bad} problem{bad === 1 ? "" : "s"}</span>;
  if (warn) return <span className="health warn"><span className="dot warn" /> {warn} to look at</span>;
  return <span className="health ok"><span className="dot ok" /> All good</span>;
}

function ToolCard({
  s,
  items,
  hidden,
  collapsed,
  tint,
  onToggle,
  onConnect,
}: {
  s: ServiceSnapshot;
  items: InboxItem[];
  hidden: string[];
  collapsed: boolean;
  tint: boolean;
  onToggle: () => void;
  onConnect: () => void;
}) {
  const metrics = s.metrics.filter((m) => !hidden.includes(m.id));
  const lead = metrics[0];
  return (
    <section className={`tool-card branded ${TOOL[s.service]?.mono ? "ink-flip" : ""} ${tint ? "tinted" : ""} ${collapsed ? "collapsed" : ""}`} style={brandStyle(s.service)} aria-label={s.label}>
      <header className="tool-head">
        <Logo id={s.service} size={32} tile />
        <div className="tool-title">
          <h3>
            {s.label}
            {s.badge && <span className="badge orange">{s.badge}</span>}
          </h3>
          {s.ok ? <Health items={items} /> : <span className="health bad"><span className="dot bad" /> Can&apos;t connect</span>}
        </div>
        {collapsed && lead && s.ok && (
          <div className="tool-peek">
            <span className="m-label">{lead.label}</span>
            <b className="num">{lead.value}</b>
          </div>
        )}
        <div className="tool-actions">
          {s.href && (
            <a className="icon-btn" href={s.href} target="_blank" rel="noreferrer" aria-label={`Open ${s.label}`} title={`Open ${s.label}`}>
              <IconExternal size={13} />
            </a>
          )}
          <button className="icon-btn" onClick={onToggle} aria-expanded={!collapsed} aria-label={collapsed ? "Expand" : "Collapse"} title={collapsed ? "Expand" : "Collapse"}>
            <span className={`chev-flip ${collapsed ? "" : "open"}`}>
              <IconChevronDown size={14} />
            </span>
          </button>
        </div>
      </header>
      {!collapsed &&
        (s.ok ? (
          <div className="tool-metrics">{metrics.length ? metrics.map((m) => <MetricCell key={m.id} m={m} />) : <p className="muted">All of this tool&apos;s numbers are hidden. Customize to bring them back.</p>}</div>
        ) : (
          <div className={`tool-error ${s.errorKind ?? ""}`}>
            {s.errorKind === "drift" && <b>The API&apos;s response changed</b>}
            <span>{s.error}</span>
            <button className="btn sm" onClick={onConnect}>
              {s.errorKind === "drift" ? "Inspect" : s.errorKind === "auth" ? "Update token" : "Check connection"}
            </button>
          </div>
        ))}
    </section>
  );
}

function ConnectCard({ id, onConnect }: { id: ServiceId; onConnect: () => void }) {
  const t = TOOL[id];
  return (
    <section className={`tool-card connect branded ${t.mono ? "ink-flip" : ""}`} style={brandStyle(id)}>
      <header className="tool-head">
        <Logo id={id} size={32} tile />
        <div className="tool-title">
          <h3>{t.name}</h3>
          <span className="health">{t.blurb}</span>
        </div>
        <button className="btn sm" onClick={onConnect}>
          <IconPlug size={13} /> Connect
        </button>
      </header>
    </section>
  );
}

// ---------- Board ----------

export default function Board({ agents, onThreadCreated }: { agents: AgentInfo[]; onThreadCreated: (t: ThreadView) => void }) {
  const [data, setData] = useState<BoardData | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [conn, setConn] = useState<{ open: boolean; id?: ServiceId }>({ open: false });
  const [fixing, setFixing] = useState<InboxItem | null>(null);
  const [customize, setCustomize] = useState(false);
  const [, tick] = useState(0);
  const prefs = usePrefs();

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

  // A change to the stack reshapes the board server-side.
  const stackKey = JSON.stringify(prefs?.stack ?? null);
  useEffect(() => {
    if (prefs) load();
  }, [stackKey, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const incident = useMemo(() => (data ? findIncident(data.inbox) : null), [data]);
  const updated = data?.snapshots.length ? Math.min(...data.snapshots.map((s) => s.fetchedAt)) : null;
  const stack = data?.stack ?? [];
  const bySvc = new Map(data?.snapshots.map((s) => [s.service, s]) ?? []);
  const collapsed = new Set(prefs?.collapsed ?? []);
  const toggle = (id: ServiceId) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updatePrefs({ collapsed: [...next] });
  };
  const firstRun = data && !data.demo && stack.length === 0 && !(data.connected ?? []).length && !prefs?.stack;

  return (
    <>
      <div className="scroll">
        <header className="toolbar">
          <div className="toolbar-row">
            <h1>Board</h1>
            <div className="actions">
              {data?.demo && <span className="badge orange">Demo data</span>}
              {updated && <span className="muted hide-narrow" style={{ fontSize: 12 }}>Updated {ago(updated)}</span>}
              <button className="icon-btn" aria-label="Refresh" title="Refresh" onClick={() => load(true)} disabled={refreshing}>
                <span className={refreshing ? "spin" : ""}>
                  <IconRefresh size={15} />
                </span>
              </button>
              <button className="btn" onClick={() => setCustomize(true)}>
                <IconSliders size={14} /> Customize
              </button>
              <button className="btn" onClick={() => setConn({ open: true })}>
                <IconPlug size={14} /> <span className="hide-narrow">Connections</span>
              </button>
            </div>
          </div>
        </header>

        {!data ? (
          <div className="empty muted">Loading…</div>
        ) : firstRun ? (
          <div className="onboard">
            <h1>What&apos;s in your stack?</h1>
            <p className="muted">
              Pick the tools you use. Seamwell puts their numbers on one board and their problems in one inbox, ranked by what they cost
              you, ready to hand to a coding agent.
            </p>
            <ToolPicker
              selected={[]}
              onChange={(ids) => {
                updatePrefs({ stack: ids });
                if (ids.length === 1) setConn({ open: true, id: ids[0] });
              }}
            />
            <p className="hint">
              Want a look first? Run <span className="mono">npx seamwell --demo</span>.
            </p>
          </div>
        ) : (
          <div className="board">
            {incident && <IncidentCard inc={incident} onFix={setFixing} />}
            <div className="board-cols">
              <Inbox items={data.inbox} watching={data.watching ?? []} onFix={setFixing} />
              <div className="tools">
                <div className="section-head">
                  <h2>Your stack</h2>
                  <button className="btn plain sm" onClick={() => setCustomize(true)}>
                    <IconPlus size={12} /> Add tools
                  </button>
                </div>
                {stack.map((id) => {
                  const s = bySvc.get(id);
                  return s ? (
                    <ToolCard
                      key={id}
                      s={s}
                      items={data.inbox.filter((i) => i.service === id)}
                      hidden={prefs?.hiddenMetrics?.[id] ?? []}
                      collapsed={collapsed.has(id)}
                      tint={prefs?.brandTint !== false}
                      onToggle={() => toggle(id)}
                      onConnect={() => setConn({ open: true, id })}
                    />
                  ) : (
                    <ConnectCard key={id} id={id} onConnect={() => setConn({ open: true, id })} />
                  );
                })}
                {stack.length === 0 && (
                  <button className="tool-card add" onClick={() => setCustomize(true)}>
                    <IconPlus size={16} /> Choose the tools on your board
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {fixing && (
        <FixDialog
          item={fixing}
          agents={agents}
          demoRepo={data?.demoRepo}
          onClose={() => setFixing(null)}
          onCreated={(t) => {
            setFixing(null);
            onThreadCreated(t);
          }}
        />
      )}
      {conn.open && <Connections initial={conn.id} onClose={() => setConn({ open: false })} onChanged={() => load(true)} />}
      {customize && (
        <StackSheet
          stack={stack}
          snapshots={data?.snapshots ?? []}
          connected={data?.connected ?? []}
          onConnect={(id) => setConn({ open: true, id })}
          onClose={() => setCustomize(false)}
        />
      )}
    </>
  );
}
