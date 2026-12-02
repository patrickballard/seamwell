"use client";

import { useState } from "react";
import type { FixState } from "@/lib/board/types";
import type { ThreadView } from "@/lib/types";
import { ToneGlyph } from "./Icons";
import PostmortemSheet from "./PostmortemSheet";

/** How a fix thread's state reads on the board, in the sidebar and in the thread. */
export const FIX_LABEL: Record<FixState, { label: string; badge: string; tone: string; dot: string }> = {
  open: { label: "Fix in progress", badge: "blue", tone: "info", dot: "info" },
  watching: { label: "Watching", badge: "blue", tone: "info", dot: "info" },
  fixed: { label: "Fixed", badge: "green", tone: "ok", dot: "ok" },
  still: { label: "Still happening", badge: "red", tone: "bad", dot: "bad" },
};

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Whether the problem this thread was started from has cleared since the fix landed. */
export default function VerifyBanner({ thread }: { thread: ThreadView }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [postmortem, setPostmortem] = useState(false);
  const v = thread.verify;
  if (!v) return null;
  const f = FIX_LABEL[v.state];

  async function reopen() {
    setBusy(true);
    setErr("");
    const res = await fetch(`/api/threads/${thread.id}/reopen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (!res.ok) setErr((await res.json()).error ?? "Couldn't continue the thread.");
    setBusy(false);
  }

  return (
    <div className={`verify ${v.state}`} role="status">
      <ToneGlyph tone={f.tone} />
      <div>
        <b>{f.label}.</b> {v.reason}
        <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
          Watching since the {v.trigger === "merged" ? "branch was merged" : "thread was archived"} {ago(v.since)}
          {v.state !== "watching" && ` · ${f.label.toLowerCase()} ${ago(v.changedAt)}`}. Re-checked on every board refresh.
        </div>
        {err && <p className="form-error">{err}</p>}
      </div>
      {v.state === "still" && !thread.running && (
        <button className="btn tinted sm" onClick={reopen} disabled={busy}>
          {busy ? "Reopening…" : "Continue fix"}
        </button>
      )}
      {v.state === "fixed" && (
        <button className="btn tinted sm" onClick={() => setPostmortem(true)}>
          Write postmortem
        </button>
      )}
      {postmortem && <PostmortemSheet threadId={thread.id} onClose={() => setPostmortem(false)} />}
    </div>
  );
}
