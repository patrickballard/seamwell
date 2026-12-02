"use client";

import { useState } from "react";
import type { ThreadView } from "@/lib/types";
import Sheet from "./Sheet";

const MAX_ATTEMPTS = 3;

/** Turns Watch PR on or off for one thread, with the option to push the agent's fixes automatically. */
export default function WatchSheet({ thread, onClose }: { thread: ThreadView; onClose: () => void }) {
  const pr = thread.pr!;
  const w = thread.watch;
  const on = !!w?.on;
  const [autoPush, setAutoPush] = useState(w?.autoPush ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const full = thread.permission === "full";

  async function save(next: boolean) {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/threads/${thread.id}/pr/watch`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: next, autoPush }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't change watching.");
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={`Watch pull request #${pr.number}`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          {on ? (
            <button type="button" className="btn destructive" disabled={busy} onClick={() => save(false)}>
              Stop watching
            </button>
          ) : (
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy || full}>
            {on ? "Save" : "Start watching"}
          </button>
        </>
      }
    >
      <p className="notice">
        While #{pr.number} is open, Seamwell checks it every minute. When checks newly fail, or new review comments arrive, it sends
        them to the agent, just like Fix CI and Address comments. It stops after {MAX_ATTEMPTS} automatic attempts.
      </p>
      {full && <p className="form-error">Watching only runs in Ask me or Edits only mode. This thread runs in Full auto.</p>}
      {on && w && (
        <p className="hint">
          {w.attempts} of {MAX_ATTEMPTS} automatic attempts used.
        </p>
      )}
      {!on && w?.stopped && <p className="hint">Last time: {w.stopped}</p>}
      <label className="check-row">
        <input type="checkbox" checked={autoPush} onChange={(e) => setAutoPush(e.target.checked)} />
        <span>
          Push the agent&apos;s fixes automatically
          <small>Pushes the branch only, and never force-pushes. Otherwise Push changes waits for you, as usual.</small>
        </span>
      </label>
    </Sheet>
  );
}
