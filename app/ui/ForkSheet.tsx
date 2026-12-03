"use client";

import { caps } from "@/lib/agent-info";
import { useState } from "react";
import type { ThreadView } from "@/lib/types";
import { PrepareOption, usePrepare } from "./NewThread";
import Sheet from "./Sheet";

/**
 * Forks a thread: a new thread on its own branch, starting from this thread's files as they are
 * now. Opens the new thread when it's created.
 */
export default function ForkSheet({ thread, agentLabel, onClose }: { thread: ThreadView; agentLabel: string; onClose: () => void }) {
  const [title, setTitle] = useState(`${thread.title} (fork)`.slice(0, 80));
  const [prompt, setPrompt] = useState("");
  const [setup, setSetup] = usePrepare();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const carries = caps(thread.agent).forkSession && !!thread.sessionId;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/threads/${thread.id}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, prompt, setup }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't fork the thread.");
      onClose();
      location.hash = data.id;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Fork this thread"
      subtitle={<span className="mono">{thread.branch}</span>}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !prompt.trim() || thread.running}>
            {busy ? "Forking…" : "Fork and start"}
          </button>
        </>
      }
    >
      <p className="notice">
        Starts a new thread on its own branch, from this thread&apos;s files as they are now, uncommitted work included. This thread
        isn&apos;t changed.{" "}
        {carries
          ? `${agentLabel} carries the conversation over, so the new thread can pick up where this one is.`
          : `${agentLabel} can't carry the conversation over, so the first message includes this thread's task and the agent's last message.`}
      </p>
      {thread.running && <p className="form-error">Wait for the agent to finish, or stop it, before forking.</p>}
      <div className="field">
        <label htmlFor="fork-title">Title</label>
        <input id="fork-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="fork-prompt">First message</label>
        <textarea
          id="fork-prompt"
          className="prompt"
          placeholder="What should the agent try in this fork?"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          required
        />
      </div>
      <PrepareOption id="fork-setup" value={setup} onChange={setSetup} />
    </Sheet>
  );
}
