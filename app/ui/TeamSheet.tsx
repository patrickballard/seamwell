"use client";

import { useState } from "react";
import { AGENTS, agentLabel, installFor } from "@/lib/agent-info";
import type { AgentId, ThreadView } from "@/lib/types";
import { PrepareOption, useOnWindows, usePrepare } from "./NewThread";
import { IconUsers } from "./Icons";
import Sheet from "./Sheet";
import { useAgents } from "./useAgents";

type Action = "handoff" | "review" | "race";

const ACTIONS: { id: Action; label: string; help: (from: string, to: string) => string; field: string; placeholder: string }[] = [
  {
    id: "handoff",
    label: "Hand off",
    help: (from, to) => `${to} carries on in this thread and worktree. It gets the task, what you've asked for since, and ${from}'s last message.`,
    field: "Message for it (optional)",
    placeholder: "Carry on from where it stopped.",
  },
  {
    id: "review",
    label: "Second opinion",
    help: (from, to) =>
      `${from === to ? `A fresh ${to} session, with none of this thread's reasoning,` : to} reviews this thread's changes in a read-only copy and reports what it would change. Nothing goes back to ${from} until you send it.`,
    field: "What to look at closely (optional)",
    placeholder: "Edge cases in the retry logic",
  },
  {
    id: "race",
    label: "Race",
    help: (_from, to) => `${to} does the same task from the same starting point, in its own worktree. Compare the two and keep the better one.`,
    field: "Task (optional, defaults to this thread's)",
    placeholder: "Same task as this thread",
  },
];

/**
 * Bring another agent in: hand the thread off, ask for a second opinion, or race on the same task.
 * Each is one step you start; nothing passes between agents on its own.
 */
export default function TeamSheet({ thread, onClose, initial = "handoff" }: { thread: ThreadView; onClose: () => void; initial?: Action }) {
  const agents = useAgents();
  const windows = useOnWindows();
  const [action, setAction] = useState<Action>(initial);
  const installed = agents.filter((a) => a.installed && (action !== "handoff" || a.id !== thread.agent));
  const [picked, setPicked] = useState<AgentId | "">("");
  const agent = (installed.find((a) => a.id === picked)?.id ?? installed.find((a) => a.id !== thread.agent)?.id ?? installed[0]?.id) as AgentId | undefined;
  const [prompt, setPrompt] = useState("");
  const [setup, setSetup] = usePrepare();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const a = ACTIONS.find((x) => x.id === action)!;
  const from = agentLabel(thread.agent);
  const missing = agents.filter((x) => !x.installed);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!agent) return;
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/threads/${thread.id}/team`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, agent, prompt, setup }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "That didn't work.");
      onClose();
      if (data.id && data.id !== thread.id) location.hash = data.id;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Bring in another agent"
      subtitle={<span>On {thread.title}</span>}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !agent || thread.running}>
            {busy ? "Starting…" : action === "handoff" ? `Hand off to ${agent ? agentLabel(agent) : "…"}` : action === "review" ? "Ask for a review" : "Start the race"}
          </button>
        </>
      }
    >
        <div className="seg" role="radiogroup" aria-label="How the other agent helps">
          {ACTIONS.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={action === x.id} aria-selected={action === x.id} onClick={() => setAction(x.id)}>
              {x.label}
            </button>
          ))}
        </div>

        <fieldset className="field">
          <legend className="field-label">Agent</legend>
          {installed.length ? (
            <div className="options">
              {installed.map((x) => (
                <label key={x.id} className="option">
                  <input type="radio" name="team-agent" checked={agent === x.id} onChange={() => setPicked(x.id)} />
                  <b>{x.label}</b>
                  <small>{x.id === thread.agent ? "Same agent, fresh session" : AGENTS[x.id].vendor}</small>
                </label>
              ))}
            </div>
          ) : (
            <p className="muted">
              No other agent is installed.{" "}
              {missing.length > 0 && (
                <>
                  Install one, such as {missing[0].label} (<code>{installFor(missing[0].id, windows).install}</code>), and sign in to it in a terminal.
                </>
              )}
            </p>
          )}
        </fieldset>

        <p className="hint">{a.help(from, agent ? agentLabel(agent) : "The other agent")}</p>

        <div className="field">
          <label htmlFor="team-prompt">{a.field}</label>
          <textarea id="team-prompt" rows={3} value={prompt} placeholder={a.placeholder} onChange={(e) => setPrompt(e.target.value)} />
        </div>

        {thread.running && <p className="form-error">Wait for the agent to finish, or stop it, first.</p>}
        {action !== "handoff" && <PrepareOption id="team-setup" value={setup} onChange={setSetup} />}
    </Sheet>
  );
}

/**
 * The line at the top of a helper thread: what it's for, and for a finished review, a button that
 * sends it back to the thread it reviewed.
 */
export function TeamLine({ thread }: { thread: ThreadView }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const team = thread.team!;
  const of = <a href={`#${team.of.id}`}>{team.of.title}</a>;
  async function send() {
    setBusy(true);
    setMsg("");
    const res = await fetch(`/api/threads/${thread.id}/team`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "send_review" }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMsg(data.error ?? "Couldn't send the review.");
    setMsg(data.running ? `Sent. ${agentLabel(team.of.agent)} is working on it.` : `Queued for ${agentLabel(team.of.agent)}'s next turn.`);
  }
  return (
    <div className="source-line">
      <IconUsers size={14} />
      {team.role === "review" ? (
        <span>
          Reviewing {agentLabel(team.of.agent)}&apos;s work on {of}. Read-only.
          {!thread.running && (
            <>
              {" "}
              <button type="button" className="btn sm tinted" disabled={busy} onClick={send}>
                {busy ? "Sending…" : `Send review to ${agentLabel(team.of.agent)}`}
              </button>
            </>
          )}
          {msg && <span className="muted"> {msg}</span>}
        </span>
      ) : (
        <span>
          Racing {agentLabel(team.of.agent)} on {of}, from the same starting point. Compare the two, then keep one.
        </span>
      )}
    </div>
  );
}
