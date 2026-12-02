"use client";

import { useState } from "react";
import type { PermissionMode, ThreadEvent, ThreadView } from "@/lib/types";
import Markdown from "./Markdown";
import { PLAN_NEXT_OPTIONS } from "./RunOptions";
import "./runtime.css";

/**
 * Whether a plan event still waits on you: it's the thread's latest plan, the thread is still in
 * Plan first, the agent has stopped, and you haven't replied since.
 */
export function planIsOpen(thread: ThreadView, events: ThreadEvent[], e: ThreadEvent): boolean {
  if (thread.permission !== "plan" || thread.running || thread.archived) return false;
  return !events.some((x) => x.seq > e.seq && (x.kind === "plan" || x.kind === "user"));
}

/** The agent's plan, with Approve plan and Revise while it waits on you. */
export default function PlanCard({ thread, event, open }: { thread: ThreadView; event: ThreadEvent; open: boolean }) {
  const [mode, setMode] = useState<PermissionMode>(thread.planNext ?? "ask");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function approve() {
    setBusy(true);
    setErr("");
    const res = await fetch(`/api/threads/${thread.id}/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    setBusy(false);
    if (!res.ok) setErr((await res.json().catch(() => ({}))).error ?? "Couldn't approve the plan.");
  }

  function revise() {
    const box = document.getElementById("followup") as HTMLTextAreaElement | null;
    if (!box) return;
    box.focus();
    box.scrollIntoView({ block: "nearest" });
  }

  return (
    <div className={`plan-card ${open ? "open" : ""}`}>
      <div className="plan-head">
        <span className="plan-badge">Plan</span>
        <span className="plan-title">{open ? "The agent has a plan. Nothing has been changed yet." : "The agent's plan"}</span>
      </div>
      {event.text ? (
        <div className="plan-body">
          <Markdown text={event.text} />
        </div>
      ) : (
        <p className="plan-body muted">The plan is in the agent&apos;s message above.</p>
      )}
      {open && (
        <div className="plan-actions">
          <label className="plan-mode">
            <span>Then work in</span>
            <select className="opt-select compact" value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)} aria-label="Mode after approving">
              {PLAN_NEXT_OPTIONS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <button type="button" className="btn" onClick={revise}>
            Revise
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={approve}>
            {busy ? "Starting…" : "Approve plan"}
          </button>
        </div>
      )}
      {open && err && <p className="form-error">{err}</p>}
    </div>
  );
}
