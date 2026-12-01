"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ThreadEvent, ThreadView } from "@/lib/types";
import DiffView from "./DiffView";

const AGENT_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex" };
const STATUS_LABEL: Record<string, string> = {
  running: "Working",
  waiting: "Needs you",
  idle: "Ready",
  error: "Failed",
  stopped: "Stopped",
};
const PERMISSION_LABEL: Record<string, string> = { edits: "edits only", ask: "asks before commands", full: "full auto" };
const MAX_OUTPUT = 6000;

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

export default function ThreadPane({ id, onArchived }: { id: string; onArchived: () => void }) {
  const [thread, setThread] = useState<ThreadView | null>(null);
  const [events, setEvents] = useState<ThreadEvent[]>([]);
  const [tab, setTab] = useState<"activity" | "changes">("activity");
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [diffVersion, setDiffVersion] = useState(0);
  const [missing, setMissing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const es = new EventSource(`/api/threads/${id}/events`);
    es.addEventListener("thread", (e) => {
      const next = JSON.parse((e as MessageEvent).data) as ThreadView;
      setThread((prev) => {
        if (prev?.running && !next.running) setDiffVersion((v) => v + 1);
        return next;
      });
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
  const [denyNote, setDenyNote] = useState<Record<string, string>>({});

  async function answer(approvalId: string, answer: "allow" | "allow_always" | "deny") {
    const res = await fetch(`/api/threads/${id}/approvals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: approvalId, answer, message: denyNote[approvalId] }),
    });
    if (!res.ok) setErr((await res.json()).error ?? "Couldn't send your answer.");
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const prompt = draft.trim();
    if (!prompt) return;
    setErr("");
    const res = await fetch(`/api/threads/${id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    if (res.ok) {
      setDraft("");
      pinned.current = true;
    } else setErr((await res.json()).error ?? "Couldn't send.");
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

  if (missing && !thread) {
    return (
      <div className="empty">
        <h1>Thread not found</h1>
        <p className="muted">It may have been archived.</p>
      </div>
    );
  }
  if (!thread) return <div className="empty muted">Loading thread…</div>;

  const status = thread.waiting ? "waiting" : thread.running ? "running" : thread.status;

  return (
    <>
      <header className="head">
        <div className="head-row">
          <h1>{thread.title}</h1>
          <div className="actions" style={{ flex: "none" }}>
            {thread.running && (
              <button className="btn small danger" onClick={stop}>
                Stop
              </button>
            )}
            {confirmArchive ? (
              <>
                <span className="muted" style={{ fontSize: 12 }}>Commits the work to its branch, then removes the worktree.</span>
                <button className="btn small danger" onClick={archive}>
                  Archive
                </button>
                <button className="btn small" onClick={() => setConfirmArchive(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="btn small" disabled={thread.running} onClick={() => setConfirmArchive(true)}>
                Archive…
              </button>
            )}
          </div>
        </div>
        <div className="meta">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className={`dot ${status}`} />
            {STATUS_LABEL[status]}
          </span>
          <span>{AGENT_LABEL[thread.agent]} · {PERMISSION_LABEL[thread.permission]}</span>
          {thread.mcp?.length ? <span>Tools: {thread.mcp.join(", ")}</span> : null}
          {thread.source && <span>From the {thread.source.service} inbox</span>}
          <button className="chip" title="Copy branch name" onClick={() => copy(thread.branch)}>
            {thread.branch}
          </button>
          <button className="chip" title="Copy worktree path" onClick={() => copy(thread.worktreePath)}>
            worktree
          </button>
          {thread.costUsd > 0 && <span className="mono">${thread.costUsd.toFixed(4)}</span>}
        </div>
        <div className="tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")}>
            Activity
          </button>
          <button className="tab" role="tab" aria-selected={tab === "changes"} onClick={() => setTab("changes")}>
            Changes
          </button>
        </div>
      </header>

      <div
        className="scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {tab === "activity" ? (
          <div className="feed">
            {events.map((e) => {
              switch (e.kind) {
                case "user":
                  return <div key={e.seq} className="msg-user">{e.text}</div>;
                case "text":
                  return <div key={e.seq} className="msg-text">{e.text}</div>;
                case "reasoning":
                  return (
                    <details key={e.seq} className="think">
                      <summary className="muted">Thinking</summary>
                      <div className="tool-body"><pre>{e.text}</pre></div>
                    </details>
                  );
                case "tool_call": {
                  const r = e.callId ? results.get(e.callId) : undefined;
                  const dot = !r ? (thread.running ? "running" : "") : r.isError ? "error" : "idle";
                  return (
                    <details key={e.seq} className="tool">
                      <summary>
                        <span className={`dot ${dot}`} />
                        <span className="tool-name">{e.tool}</span>
                        <span className="tool-sum">{summarise(e.tool, e.input)}</span>
                      </summary>
                      <div className="tool-body">
                        <span className="label">Input</span>
                        <pre>{clip(JSON.stringify(e.input, null, 2))}</pre>
                        {r && (
                          <>
                            <span className="label">{r.isError ? "Error" : "Output"}</span>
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
                  return <div key={e.seq} className="msg-status">{e.text}</div>;
                case "error":
                  return <div key={e.seq} className="msg-error">{e.text}</div>;
                case "approval_request": {
                  const a = e.callId ? answers.get(e.callId) : undefined;
                  const sum = summarise(e.tool, e.input);
                  return (
                    <div key={e.seq} className={`approval ${a ? (a.isError ? "denied" : "approved") : "open"}`}>
                      <div className="approval-head">
                        <span className={`dot ${a ? (a.isError ? "error" : "idle") : "stopped"}`} />
                        <span>
                          {a ? (a.isError ? "Not allowed" : "Allowed") : "Wants to run"}{" "}
                          <span className="tool-name">{e.tool}</span>
                        </span>
                      </div>
                      {sum && <pre>{clip(sum)}</pre>}
                      {!sum && <pre>{clip(JSON.stringify(e.input, null, 2))}</pre>}
                      {a ? (
                        <div className="muted" style={{ fontSize: 12 }}>{a.text}</div>
                      ) : (
                        <>
                          <input
                            id={`deny-${e.callId}`}
                            type="text"
                            placeholder="Reason, if you deny (sent to the agent)"
                            value={denyNote[e.callId!] ?? ""}
                            onChange={(ev) => setDenyNote((d) => ({ ...d, [e.callId!]: ev.target.value }))}
                          />
                          <div className="actions">
                            <button className="btn primary small" onClick={() => answer(e.callId!, "allow")}>
                              Approve
                            </button>
                            <button className="btn small" onClick={() => answer(e.callId!, "allow_always")}>
                              {e.text}
                            </button>
                            <button className="btn small danger" onClick={() => answer(e.callId!, "deny")}>
                              Deny
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                }
                case "approval_result":
                  return null;
                case "result":
                  return (
                    <div key={e.seq} className="msg-result">
                      {e.isError ? "Turn failed" : "Turn finished"}
                      {e.durationMs ? ` · ${(e.durationMs / 1000).toFixed(0)}s` : ""}
                      {e.costUsd ? ` · $${e.costUsd.toFixed(4)}` : ""}
                    </div>
                  );
              }
            })}
            {thread.running && <div className="msg-status">{AGENT_LABEL[thread.agent]} is working…</div>}
          </div>
        ) : (
          <DiffView id={id} version={diffVersion} />
        )}
      </div>

      <div className="composer">
        <form onSubmit={send}>
          <textarea
            id="followup"
            rows={2}
            placeholder={thread.running ? "Wait for this turn to finish, or stop it." : "Reply to the agent…"}
            value={draft}
            disabled={thread.running}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }}
          />
          <button className="btn primary" type="submit" disabled={thread.running || !draft.trim()}>
            Send
          </button>
        </form>
        <p className="hint">{err ? <span className="form-error">{err}</span> : "⌘/Ctrl + Enter to send. The agent resumes its own session."}</p>
      </div>
    </>
  );
}
