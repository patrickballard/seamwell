"use client";

import { AGENTS } from "@/lib/agent-info";
import { useEffect, useMemo, useRef, useState } from "react";
import { effortLabel, modelLabel } from "@/lib/models";
import { capLabel } from "@/lib/spend";
import type { PullRequest, ThreadEvent, ThreadView } from "@/lib/types";
import { Thumbs } from "./Attachments";
import Composer from "./Composer";
import { useCommand } from "./commands";
import DiffView from "./DiffView";
import ForkSheet from "./ForkSheet";
import TeamSheet, { TeamLine } from "./TeamSheet";
import PlanCard, { planIsOpen } from "./PlanCard";
import { IconArchive, IconArrowUp, IconBranch, IconCheck, IconUsers, IconChevron, IconPullRequest, IconStop, IconWrench, ToneGlyph } from "./Icons";
import Markdown from "./Markdown";
import MergeSheet from "./MergeSheet";
import PrSheet from "./PrSheet";
import WatchSheet from "./WatchSheet";
import { Logo, SERVICE_NAME } from "./ServiceChip";
import VerifyBanner from "./VerifyBanner";

const AGENT_LABEL: Record<string, string> = Object.fromEntries(Object.values(AGENTS).map((a) => [a.id, a.label]));
const STATUS_LABEL: Record<string, string> = {
  preparing: "Setting up",
  running: "Working",
  waiting: "Needs you",
  idle: "Ready",
  error: "Failed",
  stopped: "Stopped",
  archived: "Archived",
};
const PERMISSION_LABEL: Record<string, string> = { edits: "Edits only", ask: "Ask me", full: "Full auto", plan: "Plan first" };
const MAX_OUTPUT = 6000;
const PR_POLL_MS = 60_000;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The PR chip's label plus what else is going on: review comments waiting, auto-merge. */
function prChip(pr: PullRequest): { cls: string; dot: string; label: string; title: string } {
  const c = ciChip(pr);
  if (pr.state !== "open") return c;
  const extra: string[] = [];
  const pending = pr.comments?.pending.length ?? 0;
  if (pending) extra.push(plural(pending, "comment"));
  if (pr.autoMerge) extra.push("merges when ready");
  const note = pr.comments?.error ? `\nCouldn't read review comments: ${pr.comments.error}` : "";
  return { ...c, label: [c.label, ...extra].join(" · "), title: c.title + note };
}

/** Watch PR's state, for its chip. */
function watchChip(t: ThreadView): { label: string; title: string; dot: string } {
  const w = t.watch;
  if (!w?.on) {
    return w?.stopped
      ? { label: "Watch stopped", title: w.stopped, dot: "warn" }
      : { label: "Watch PR", title: "Send new CI failures and review comments to the agent automatically", dot: "" };
  }
  const n = `${w.attempts} of 3 automatic attempts used`;
  if (w.busy) return { label: w.busy === "ci" ? "Watching · fixing CI" : "Watching · addressing comments", title: n, dot: "running" };
  return { label: "Watching", title: `${n}${w.autoPush ? ". Pushes fixes automatically." : ""}`, dot: "ok" };
}

function ciChip(pr: PullRequest): { cls: string; dot: string; label: string; title: string } {
  if (pr.state === "merged") return { cls: "ci-merged", dot: "info", label: "Merged", title: "Merged" };
  if (pr.state === "closed") return { cls: "", dot: "", label: "Closed", title: "Closed without merging" };
  const ci = pr.ci;
  const failing = ci?.checks.filter((c) => c.state === "fail") ?? [];
  const names = (ci?.checks ?? []).map((c) => `${c.state === "fail" ? "✕" : c.state === "pass" ? "✓" : c.state === "skip" ? "–" : "…"} ${c.name}`).join("\n");
  const note = ci?.error ? `\nLast refresh failed: ${ci.error}` : "";
  if (!ci) return { cls: "", dot: "", label: "Checking CI…", title: "Waiting for the first CI poll" };
  switch (ci.state) {
    case "failing":
      return { cls: "ci-failing", dot: "bad", label: `${failing.length} failing`, title: names + note };
    case "pending":
      return { cls: "", dot: "running", label: "Checks running", title: names + note };
    case "passing":
      return { cls: "", dot: "ok", label: "Checks passed", title: names + note };
    default:
      return { cls: "", dot: "", label: "No checks", title: `No CI checks reported${note}` };
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function summarise(tool: string | undefined, input: any): string {
  if (!input || typeof input !== "object") return "";
  if (tool === "apply_patch" && Array.isArray(input.changes)) return input.changes.map((c: any) => c.path).join(", ");
  const v = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return typeof v === "string" ? v : Array.isArray(v) ? v.join(" ") : "";
}

function clip(s: string | undefined) {
  if (!s) return "";
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n… ${s.length - MAX_OUTPUT} more characters` : s;
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {}
}

export default function ThreadPane({
  id,
  onArchived,
  agentLabel = (a) => AGENT_LABEL[a] ?? a,
}: {
  id: string;
  onArchived: () => void;
  agentLabel?: (agent: string) => string;
}) {
  const [thread, setThread] = useState<ThreadView | null>(null);
  const [events, setEvents] = useState<ThreadEvent[]>([]);
  const [tab, setTab] = useState<"activity" | "changes">("activity");
  const [err, setErr] = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [diffVersion, setDiffVersion] = useState(0);
  const [missing, setMissing] = useState(false);
  const [denyNote, setDenyNote] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState("");
  const [prSheet, setPrSheet] = useState(false);
  const [unpushed, setUnpushed] = useState(false);
  const [prVersion, setPrVersion] = useState(0);
  const [fixing, setFixing] = useState(false);
  const [addressing, setAddressing] = useState(false);
  const [sheet, setSheet] = useState<"" | "fork" | "merge" | "watch" | "team">("");
  /** The user message whose "Restore files" is waiting for confirmation, or "undo". */
  const [confirmRestore, setConfirmRestore] = useState<number | "undo" | null>(null);
  const [restoring, setRestoring] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const wasRunning = useRef(false);

  useEffect(() => {
    const es = new EventSource(`/api/threads/${id}/events`);
    es.addEventListener("thread", (e) => {
      const next = JSON.parse((e as MessageEvent).data) as ThreadView;
      if (wasRunning.current && !next.running) {
        setDiffVersion((v) => v + 1);
        setPrVersion((v) => v + 1);
      }
      wasRunning.current = next.running;
      setThread(next);
    });
    es.addEventListener("event", (e) => {
      const ev = JSON.parse((e as MessageEvent).data) as ThreadEvent;
      setEvents((prev) => (prev.length && prev[prev.length - 1].seq >= ev.seq ? prev : [...prev, ev]));
    });
    es.onerror = () => {
      // A 404 closes the stream for good; a dropped connection reconnects on its own.
      if (es.readyState === EventSource.CLOSED) setMissing(true);
    };
    return () => es.close();
  }, [id]);

  // While the thread is open: refresh the PR's CI every minute (the server pushes changes over the
  // stream) and learn whether there's work origin hasn't seen yet.
  const hasPr = !!thread?.pr;
  const prOpen = thread?.pr?.state === "open";
  useEffect(() => {
    if (!hasPr) return;
    let live = true;
    const poll = async () => {
      if (document.hidden && prOpen) return;
      try {
        const res = await fetch(`/api/threads/${id}/pr`);
        if (res.ok && live) setUnpushed(!!(await res.json()).unpushed);
      } catch {}
    };
    void poll();
    const timer = prOpen ? setInterval(poll, PR_POLL_MS) : undefined;
    return () => {
      live = false;
      if (timer) clearInterval(timer);
    };
  }, [id, hasPr, prOpen, prVersion]);

  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [events, tab]);

  const results = useMemo(() => {
    const m = new Map<string, ThreadEvent>();
    for (const e of events) if (e.kind === "tool_result" && e.callId) m.set(e.callId, e);
    return m;
  }, [events]);
  const callIds = useMemo(() => new Set(events.filter((e) => e.kind === "tool_call").map((e) => e.callId)), [events]);
  const answers = useMemo(() => {
    const m = new Map<string, ThreadEvent>();
    for (const e of events) if (e.kind === "approval_result" && e.callId) m.set(e.callId, e);
    return m;
  }, [events]);

  // Keyboard and palette commands from the app shell (lib/shortcuts.ts).
  useCommand("thread.toggleChanges", (d) => (d.threadId === id ? void setTab((t) => (t === "activity" ? "changes" : "activity")) : false));
  useCommand("approval.approve", (d) => (d.threadId === id && d.approvalId ? void answer(d.approvalId, "allow") : false));
  useCommand("approval.deny", (d) => (d.threadId === id && d.approvalId ? void answer(d.approvalId, "deny") : false));

  async function answer(approvalId: string, answer: "allow" | "allow_always" | "deny") {
    const res = await fetch(`/api/threads/${id}/approvals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: approvalId, answer, message: denyNote[approvalId] }),
    });
    if (!res.ok) setErr((await res.json()).error ?? "Couldn't send your answer.");
  }

  async function stop() {
    await fetch(`/api/threads/${id}/stop`, { method: "POST" });
  }

  async function archive() {
    const res = await fetch(`/api/threads/${id}`, { method: "DELETE" });
    if (res.ok) onArchived();
    else {
      setErr((await res.json()).error ?? "Couldn't archive.");
      setConfirmArchive(false);
    }
  }

  async function fixCi() {
    setErr("");
    setFixing(true);
    const res = await fetch(`/api/threads/${id}/pr/fix-ci`, { method: "POST" });
    setFixing(false);
    if (res.ok) {
      pinned.current = true;
      setTab("activity");
    } else setErr((await res.json()).error ?? "Couldn't send the CI failures to the agent.");
  }

  async function addressComments() {
    setErr("");
    setAddressing(true);
    const res = await fetch(`/api/threads/${id}/pr/comments`, { method: "POST" });
    setAddressing(false);
    if (res.ok) {
      pinned.current = true;
      setTab("activity");
    } else setErr((await res.json()).error ?? "Couldn't send the review comments to the agent.");
  }

  async function restore(target: number | "undo") {
    setErr("");
    setRestoring(true);
    const res = await fetch(`/api/threads/${id}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target === "undo" ? { undo: true } : { seq: target }),
    });
    setRestoring(false);
    setConfirmRestore(null);
    if (res.ok) {
      pinned.current = true;
      setDiffVersion((v) => v + 1);
      setPrVersion((v) => v + 1);
    } else setErr((await res.json()).error ?? "Couldn't restore the files.");
  }

  function copyChip(label: string, text: string) {
    void copy(text);
    setCopied(label);
    setTimeout(() => setCopied(""), 1200);
  }

  if (missing && !thread) {
    return (
      <div className="empty">
        <h1>Thread not found</h1>
        <p>It may have been archived.</p>
      </div>
    );
  }
  if (!thread) return <div className="empty muted">Loading…</div>;

  const status = thread.waiting
    ? "waiting"
    : thread.status === "preparing"
      ? "preparing"
      : thread.running
        ? "running"
        : thread.archived
          ? "archived"
          : thread.status;

  const checkpointSeqs = new Set((thread.checkpoints ?? []).map((c) => c.seq));
  const canRestore = !thread.archived && !thread.running;
  const pendingComments = thread.pr?.state === "open" ? (thread.pr.comments?.pending.length ?? 0) : 0;
  const diffTurns = (thread.checkpoints ?? []).map((c) => {
    const text = events.find((e) => e.seq === c.seq)?.text?.split("\n")[0].trim() ?? "";
    return { seq: c.seq, label: text.length > 48 ? `${text.slice(0, 48)}…` : text || "(no text)" };
  });

  return (
    <>
      {sheet === "team" && <TeamSheet thread={thread} onClose={() => setSheet("")} />}
      {sheet === "fork" && <ForkSheet thread={thread} agentLabel={agentLabel(thread.agent)} onClose={() => setSheet("")} />}
      {sheet === "merge" && thread.pr && (
        <MergeSheet
          thread={thread}
          unpushed={unpushed}
          onClose={() => {
            setSheet("");
            setPrVersion((v) => v + 1);
          }}
        />
      )}
      {sheet === "watch" && thread.pr && <WatchSheet thread={thread} onClose={() => setSheet("")} />}
      {prSheet && (
        <PrSheet
          thread={thread}
          onClose={() => {
            setPrSheet(false);
            setPrVersion((v) => v + 1);
          }}
        />
      )}
      <div
        className="scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <header className="toolbar">
          <div className="toolbar-row">
            <h1 title={thread.title}>{thread.title}</h1>
            <div className="actions">
              {thread.pr?.state === "open" && thread.pr.ci?.state === "failing" && !thread.running && (
                <button className="btn" onClick={fixCi} disabled={fixing} title="Send the failing checks and their logs to the agent">
                  <IconWrench size={13} /> {fixing ? "Reading logs…" : "Fix CI"}
                </button>
              )}
              {pendingComments > 0 && !thread.running && !thread.archived && (
                <button className="btn" onClick={addressComments} disabled={addressing} title="Send the review comments the agent hasn't seen to it as one message">
                  <IconWrench size={13} /> {addressing ? "Reading comments…" : "Address comments"}
                </button>
              )}
              {thread.pr?.state === "open" && !thread.archived && !(unpushed && !thread.pr.autoMerge) && (
                <button className="btn" disabled={thread.running} onClick={() => setSheet("merge")}>
                  <IconCheck size={13} /> {thread.pr.autoMerge ? "Merges when ready" : "Merge…"}
                </button>
              )}
              {thread.archived ? null : !thread.pr ? (
                <button className="btn tinted" disabled={thread.running} onClick={() => setPrSheet(true)}>
                  <IconPullRequest size={13} /> Open pull request
                </button>
              ) : (
                thread.pr.state === "open" &&
                unpushed && (
                  <button className="btn tinted" disabled={thread.running} onClick={() => setPrSheet(true)}>
                    <IconArrowUp size={13} /> Push changes
                  </button>
                )
              )}
              {!thread.archived && (
                <button className="btn" disabled={thread.running} onClick={() => setSheet("team")} title="Hand off, get a second opinion, or race another agent">
                  <IconUsers size={13} /> Team
                </button>
              )}
              {!thread.archived && (
                <button className="btn" disabled={thread.running} onClick={() => setSheet("fork")} title="Start a new thread from this one's files">
                  <IconBranch size={13} /> Fork
                </button>
              )}
              {thread.running && (
                <button className="btn destructive" onClick={stop}>
                  <IconStop size={13} /> Stop
                </button>
              )}
              {thread.archived ? null : confirmArchive ? (
                <span className="confirm">
                  Commit the work to its branch and remove the worktree?
                  <button className="btn sm destructive" onClick={archive}>
                    Archive
                  </button>
                  <button className="btn sm plain" onClick={() => setConfirmArchive(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button className="icon-btn" aria-label="Archive" title="Archive" disabled={thread.running} onClick={() => setConfirmArchive(true)}>
                  <IconArchive size={15} />
                </button>
              )}
            </div>
          </div>
          <div className="toolbar-row">
            <div className="meta" style={{ flex: 1 }}>
              <span className={`status ${status}`}>
                <span className={`dot ${status}`} />
                {STATUS_LABEL[status]}
              </span>
              <span>
                {agentLabel(thread.agent)} · {modelLabel(thread.agent, thread.model)}
                {thread.effort ? ` · ${effortLabel(thread.agent, thread.effort)} effort` : ""} · {thread.team?.role === "review" ? "Review, read-only" : PERMISSION_LABEL[thread.permission]}
              </span>
              {(thread.costUsd > 0 || !!thread.spendCap) && (
                <span className="num" title={thread.spendCap ? "Spent so far, and where the agent stops" : undefined}>
                  ${thread.costUsd.toFixed(2)}
                  {thread.spendCap ? ` of ${capLabel(thread.spendCap)}` : ""}
                </span>
              )}
              <button className="chip" title="Copy branch name" onClick={() => copyChip("branch", thread.branch)}>
                <IconBranch size={12} />
                {copied === "branch" ? "Copied" : thread.branch}
              </button>
              {thread.pr &&
                (() => {
                  const c = prChip(thread.pr);
                  return (
                    <a className={`chip ${c.cls}`} href={thread.pr.url} target="_blank" rel="noreferrer" title={c.title}>
                      <IconPullRequest size={12} />#{thread.pr.number}
                      <span className={`dot ${c.dot}`} />
                      {c.label}
                    </a>
                  );
                })()}
              {thread.pr?.state === "open" &&
                !thread.archived &&
                (() => {
                  const w = watchChip(thread);
                  return (
                    <button className="chip" title={w.title} onClick={() => setSheet("watch")} aria-pressed={!!thread.watch?.on}>
                      {w.dot && <span className={`dot ${w.dot}`} />}
                      {w.label}
                    </button>
                  );
                })()}
              <button className="chip" title="Copy worktree path" onClick={() => copyChip("path", thread.worktreePath)}>
                {copied === "path" ? "Copied" : "Copy path"}
              </button>
            </div>
            <div className="seg" role="tablist">
              <button role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")}>
                Activity
              </button>
              <button role="tab" aria-selected={tab === "changes"} onClick={() => setTab("changes")}>
                Changes
              </button>
            </div>
          </div>
        </header>

        {tab === "activity" ? (
          <div className="feed">
            <VerifyBanner thread={thread} />
            {thread.team && <TeamLine thread={thread} />}
            {thread.forkedFrom && (
              <div className="source-line">
                <IconBranch size={14} />
                <span>
                  Forked from <a href={`#${thread.forkedFrom.id}`}>{thread.forkedFrom.title}</a>
                </span>
              </div>
            )}
            {thread.source && (
              <div className="source-line">
                <Logo id={thread.source.service} size={18} tile />
                <span>
                  Started from {SERVICE_NAME[thread.source.service]}
                  {thread.mcp?.length ? ` · the agent can read ${thread.mcp.map((m) => SERVICE_NAME[m]).join(", ")}` : ""}
                </span>
              </div>
            )}
            {events.map((e) => {
              switch (e.kind) {
                case "user":
                  return (
                    <div key={e.seq} className="turn">
                      <div className={`bubble ${(e.text?.length ?? 0) > 600 ? "long" : ""}`}>
                        <Thumbs threadId={thread.id} attachments={e.attachments} />
                        <Markdown text={e.text ?? ""} />
                      </div>
                      {checkpointSeqs.has(e.seq) && canRestore && (
                        <div className={`turn-actions ${confirmRestore === e.seq ? "on" : ""}`}>
                          {confirmRestore === e.seq ? (
                            <span className="confirm">
                              Restore the files to before this message? Your current files are saved first, so you can undo it.
                              <button className="btn sm destructive" disabled={restoring} onClick={() => restore(e.seq)}>
                                {restoring ? "Restoring…" : "Restore"}
                              </button>
                              <button className="btn sm plain" onClick={() => setConfirmRestore(null)}>
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button className="btn sm plain" onClick={() => setConfirmRestore(e.seq)}>
                              Restore files to before this turn
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                case "plan":
                  return <PlanCard key={e.seq} thread={thread} event={e} open={planIsOpen(thread, events, e)} />;
                case "text":
                  return (
                    <div key={e.seq} className="msg">
                      <Markdown text={e.text ?? ""} />
                    </div>
                  );
                case "reasoning":
                  return (
                    <details key={e.seq} className="think">
                      <summary>
                        <IconChevron size={12} className="chev" />
                        <span className="muted">Thinking</span>
                      </summary>
                      <div className="tool-body">
                        <pre>{e.text}</pre>
                      </div>
                    </details>
                  );
                case "tool_call": {
                  const r = e.callId ? results.get(e.callId) : undefined;
                  const dot = !r ? (thread.running ? "running" : "") : r.isError ? "error" : "ok";
                  return (
                    <details key={e.seq} className="tool">
                      <summary>
                        <IconChevron size={12} className="chev" />
                        <span className="tool-name">{e.tool}</span>
                        <span className="tool-sum">{summarise(e.tool, e.input)}</span>
                        <span className={`dot ${dot}`} />
                      </summary>
                      <div className="tool-body">
                        <span className="tool-label">Input</span>
                        <pre>{clip(JSON.stringify(e.input, null, 2))}</pre>
                        {r && (
                          <>
                            <span className="tool-label">{r.isError ? "Error" : "Output"}</span>
                            <pre>{clip(r.output) || "(no output)"}</pre>
                          </>
                        )}
                      </div>
                    </details>
                  );
                }
                case "tool_result":
                  if (e.callId && callIds.has(e.callId)) return null;
                  return <pre key={e.seq}>{clip(e.output)}</pre>;
                case "status":
                  if (thread.restore?.eventSeq === e.seq && canRestore) {
                    return (
                      <div key={e.seq} className="note">
                        {e.text}
                        {confirmRestore === "undo" ? (
                          <span className="confirm">
                            Put the files back as they were just before this?
                            <button className="btn sm destructive" disabled={restoring} onClick={() => restore("undo")}>
                              {restoring ? "Restoring…" : "Undo restore"}
                            </button>
                            <button className="btn sm plain" onClick={() => setConfirmRestore(null)}>
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button className="btn sm plain" onClick={() => setConfirmRestore("undo")}>
                            Undo restore
                          </button>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div key={e.seq} className="note">
                      {e.text}
                    </div>
                  );
                case "error":
                  return (
                    <div key={e.seq} className="error-note">
                      {e.text}
                    </div>
                  );
                case "approval_request": {
                  const a = e.callId ? answers.get(e.callId) : undefined;
                  const sum = summarise(e.tool, e.input);
                  if (a) {
                    return (
                      <div key={e.seq} className="alert done">
                        <div className="alert-head">
                          <ToneGlyph tone={a.isError ? "bad" : "ok"} />
                          <span className="tool-name">{e.tool}</span>
                          <span className="tool-sum">{sum}</span>
                          <span className="muted" style={{ fontSize: 12, flex: "none" }}>
                            {a.text}
                          </span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={e.seq} className="alert open" data-approval-id={e.callId} tabIndex={0} aria-keyshortcuts="A D">
                      <div className="alert-head">
                        <ToneGlyph tone="warn" />
                        <div>
                          <div className="alert-title">Allow {e.tool === "Bash" ? "this command" : e.tool}?</div>
                          <div className="alert-sub">The agent is paused until you decide.</div>
                        </div>
                      </div>
                      <pre>{clip(sum || JSON.stringify(e.input, null, 2))}</pre>
                      <input
                        id={`deny-${e.callId}`}
                        type="text"
                        placeholder="Reason if you deny it (the agent sees this)"
                        value={denyNote[e.callId!] ?? ""}
                        onChange={(ev) => setDenyNote((d) => ({ ...d, [e.callId!]: ev.target.value }))}
                      />
                      <div className="alert-actions">
                        <button className="btn destructive" onClick={() => answer(e.callId!, "deny")}>
                          Deny
                        </button>
                        <span className="spacer" />
                        <button className="btn" onClick={() => answer(e.callId!, "allow_always")}>
                          {e.text}
                        </button>
                        <button className="btn primary" onClick={() => answer(e.callId!, "allow")}>
                          Allow
                        </button>
                      </div>
                    </div>
                  );
                }
                case "approval_result":
                  return null;
                case "result":
                  return (
                    <div key={e.seq} className="divider">
                      {e.reason === "budget" ? "Stopped at the spend cap" : e.isError ? "Turn failed" : "Done"}
                      {e.durationMs ? ` · ${Math.max(1, Math.round(e.durationMs / 1000))}s` : ""}
                      {e.costUsd ? ` · $${e.costUsd.toFixed(2)}` : ""}
                    </div>
                  );
              }
            })}
            {thread.running && !thread.waiting && (
              <div className="note">
                <span className="dot running" /> {thread.status === "preparing" ? "Setting up the worktree" : `${agentLabel(thread.agent)} is working`}
              </div>
            )}
          </div>
        ) : (
          <DiffView
            id={id}
            version={diffVersion}
            running={thread.running}
            turns={diffTurns}
            onSent={() => {
              pinned.current = true;
              setTab("activity");
            }}
          />
        )}
      </div>

      {tab === "activity" && !thread.archived && (
        <Composer
          thread={thread}
          error={err}
          onSent={() => {
            setErr("");
            pinned.current = true;
          }}
        />
      )}
    </>
  );
}
