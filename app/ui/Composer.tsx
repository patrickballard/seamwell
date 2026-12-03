"use client";

import { caps } from "@/lib/agent-info";
import { useEffect, useRef, useState } from "react";
import { capLabel, parseCap } from "@/lib/spend";
import type { QueuedMessage, ThreadView } from "@/lib/types";
import { AttachButton, AttachmentTray, dropTarget, useAttachments } from "./Attachments";
import { IconArrowUp, IconX } from "./Icons";
import { EffortSelect, ModelSelect } from "./RunOptions";
import "./runtime.css";

async function call(url: string, method: string, body?: unknown): Promise<string> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.ok) return "";
  try {
    return (await res.json()).error ?? "Something went wrong.";
  } catch {
    return "Something went wrong.";
  }
}

/**
 * The follow-up composer under a thread: text, images, model and effort for the next turn, the
 * spend cap, and queued messages. While the agent works, Send becomes Queue.
 */
export default function Composer({ thread, onSent, error }: { thread: ThreadView; onSent: () => void; error?: string }) {
  const id = thread.id;
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const [sending, setSending] = useState(false);
  const a = useAttachments();
  const root = useRef<HTMLDivElement>(null);

  // The composer floats over the thread; keep the thread's last lines clear of it as it grows.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const set = () => document.documentElement.style.setProperty("--composer-h", `${el.offsetHeight}px`);
    const ro = new ResizeObserver(set);
    ro.observe(el);
    set();
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty("--composer-h");
    };
  }, []);

  const costs = caps(thread.agent).cost;
  const capped = !!thread.capped;
  const queueing = thread.running || capped;
  const queue = thread.queue ?? [];

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending || a.uploading) return;
    if (a.failed) {
      setErr("Remove the images that weren't attached first.");
      return;
    }
    setErr("");
    setSending(true);
    const problem = queueing
      ? await call(`/api/threads/${id}/queue`, "POST", { text, attachments: a.ready })
      : await call(`/api/threads/${id}/messages`, "POST", { prompt: text, attachments: a.ready });
    setSending(false);
    if (problem) return setErr(problem);
    setDraft("");
    a.clear();
    const box = document.getElementById("followup");
    if (box) box.style.height = "auto";
    onSent();
  }

  async function setting(patch: Record<string, unknown>) {
    setErr(await call(`/api/threads/${id}/settings`, "PATCH", patch));
  }

  const hint = error || err;
  return (
    <div className="composer" ref={root}>
      {capped && <CapBanner thread={thread} onError={setErr} />}
      {queue.length > 0 && <QueueList thread={thread} queue={queue} onError={setErr} />}
      <form className={`composer-bar rich glass ${over ? "drop" : ""}`} onSubmit={send} {...dropTarget(a, setOver)}>
        <AttachmentTray a={a} />
        <textarea
          id="followup"
          rows={1}
          aria-label="Reply to the agent"
          placeholder={
            capped
              ? "Raise the spend cap to continue. Messages you write now wait in the queue."
              : thread.running
                ? "The agent is working. Your message waits in the queue."
                : "Reply to the agent (Shift-Return for a new line)"
          }
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            e.currentTarget.style.height = "auto";
            e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }
          }}
        />
        <div className="composer-tools">
          {caps(thread.agent).images && <AttachButton a={a} compact />}
          <ModelSelect compact agent={thread.agent} id="next-model" value={thread.model ?? ""} onChange={(model) => setting({ model })} />
          <EffortSelect compact agent={thread.agent} id="next-effort" value={thread.effort ?? ""} onChange={(effort) => setting({ effort })} />
          {costs && <CapChip thread={thread} onSave={(spendCap) => setting({ spendCap })} />}
          <span className="spacer" />
          {queueing ? (
            <button className="btn sm primary queue-btn" type="submit" disabled={!draft.trim() || sending || a.uploading}>
              Queue
            </button>
          ) : (
            <button className="send" type="submit" aria-label="Send" disabled={!draft.trim() || sending || a.uploading}>
              <IconArrowUp size={16} />
            </button>
          )}
        </div>
      </form>
      {hint && (
        <p className="composer-hint">
          <span className="err">{hint}</span>
        </p>
      )}
    </div>
  );
}

/** "Stop at $5" in the composer: shows the cap, and edits it in place. */
function CapChip({ thread, onSave }: { thread: ThreadView; onSave: (cap: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const parsed = parseCap(value);
  if (!editing) {
    return (
      <button
        type="button"
        className="tool-chip"
        title="Stop the agent once this thread has spent this much"
        onClick={() => {
          setValue(thread.spendCap ? String(thread.spendCap) : "");
          setEditing(true);
        }}
      >
        {thread.spendCap ? `Stop at ${capLabel(thread.spendCap)}` : "No spend cap"}
      </button>
    );
  }
  const save = () => {
    if (parsed === undefined) return;
    onSave(parsed);
    setEditing(false);
  };
  return (
    <span className="cap-edit">
      <span className="cap-input sm">
        <span aria-hidden="true">$</span>
        <input
          type="text"
          inputMode="decimal"
          aria-label="Spend cap in dollars"
          placeholder="No cap"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
            if (e.key === "Escape") setEditing(false);
          }}
        />
      </span>
      <button type="button" className="btn sm plain" disabled={parsed === undefined} onClick={save}>
        Save
      </button>
      <button type="button" className="tool-btn" aria-label="Cancel" onClick={() => setEditing(false)}>
        <IconX size={11} />
      </button>
    </span>
  );
}

/** Shown when the spend cap stopped the thread: raise it to carry on. */
function CapBanner({ thread, onError }: { thread: ThreadView; onError: (e: string) => void }) {
  const cap = thread.spendCap ?? 0;
  const [value, setValue] = useState(String(Math.max(Math.ceil(cap * 2), Math.ceil(thread.costUsd + 1))));
  const [busy, setBusy] = useState(false);
  const parsed = parseCap(value);
  const tooLow = typeof parsed === "number" && parsed <= thread.costUsd;

  async function raise(e: React.FormEvent) {
    e.preventDefault();
    if (typeof parsed !== "number" || tooLow) return;
    setBusy(true);
    onError(await call(`/api/threads/${thread.id}/settings`, "PATCH", { spendCap: parsed, continue: true }));
    setBusy(false);
  }

  return (
    <form className="cap-banner" onSubmit={raise}>
      <span className="cap-text">
        <b>Stopped at the {capLabel(cap)} spend cap.</b> This thread has spent ${thread.costUsd.toFixed(2)}.
        {thread.capped?.interrupted ? " The agent stopped mid-task." : ""}
      </span>
      <span className="cap-input sm">
        <span aria-hidden="true">$</span>
        <input type="text" inputMode="decimal" aria-label="New spend cap in dollars" value={value} onChange={(e) => setValue(e.target.value)} />
      </span>
      <button type="submit" className="btn sm primary" disabled={busy || typeof parsed !== "number" || tooLow} title={tooLow ? "Set the cap above what's been spent" : undefined}>
        {thread.capped?.interrupted || (thread.queue?.length ?? 0) > 0 ? "Raise and continue" : "Raise cap"}
      </button>
    </form>
  );
}

/** Messages waiting for the agent, oldest first. Each can be edited, removed or sent now. */
function QueueList({ thread, queue, onError }: { thread: ThreadView; queue: QueuedMessage[]; onError: (e: string) => void }) {
  const head = thread.capped
    ? "Queued until you raise the spend cap"
    : thread.running
      ? "Queued. Sent in order when this turn ends."
      : thread.status === "idle"
        ? "Queued"
        : "Queued. The last turn didn't finish, so these are waiting for you.";
  return (
    <div className="queue" aria-label="Queued messages">
      <span className="queue-head">{head}</span>
      {queue.map((q) => (
        <QueueChip key={q.id} thread={thread} q={q} onError={onError} />
      ))}
    </div>
  );
}

function QueueChip({ thread, q, onError }: { thread: ThreadView; q: QueuedMessage; onError: (e: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(q.text);
  const base = `/api/threads/${thread.id}/queue`;
  // Mid-turn sending needs an agent that takes messages while it works. Idle, any agent can send it as the next turn.
  const canSendNow = !thread.capped && (thread.running ? caps(thread.agent).steer && thread.status === "running" : true);

  if (editing) {
    return (
      <div className="qchip editing">
        <textarea
          aria-label="Edit queued message"
          rows={2}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.nextElementSibling?.querySelector("button.primary") as HTMLButtonElement)?.click();
          }}
        />
        <div className="qchip-actions">
          <button type="button" className="btn sm plain" onClick={() => setEditing(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={!text.trim()}
            onClick={async () => {
              const problem = await call(base, "PATCH", { id: q.id, text });
              onError(problem);
              if (!problem) setEditing(false);
            }}
          >
            Save
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="qchip">
      <button
        type="button"
        className="qchip-text"
        title="Edit"
        onClick={() => {
          setText(q.text);
          setEditing(true);
        }}
      >
        {q.text}
      </button>
      {q.attachments?.length ? <span className="qchip-meta">{q.attachments.length === 1 ? "1 image" : `${q.attachments.length} images`}</span> : null}
      {canSendNow && (
        <button
          type="button"
          className="btn sm plain"
          title={thread.running ? "Send it into the current turn. The agent reads it after its current step." : "Send it now"}
          onClick={async () => onError(await call(base, "POST", { send: q.id }))}
        >
          Send now
        </button>
      )}
      <button type="button" className="tool-btn" aria-label="Remove from queue" title="Remove" onClick={async () => onError(await call(`${base}?item=${q.id}`, "DELETE"))}>
        <IconX size={11} />
      </button>
    </div>
  );
}
