"use client";

import { useEffect, useState } from "react";
import type { AgentId, AgentInfo, PermissionMode, ThreadView } from "@/lib/types";
import Sheet from "./Sheet";

const REPO_KEY = "patchbay.lastRepo";

/** Ask once, from a click, so the browser allows it. Used when a thread may need approvals. */
export function requestNotifications() {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  } catch {}
}

export function useLastRepo(): [string, (v: string) => void, () => void] {
  const [repo, setRepo] = useState("");
  // Load once. The parent re-renders on every poll, so this must not depend on props.
  useEffect(() => {
    try {
      setRepo(localStorage.getItem(REPO_KEY) ?? "");
    } catch {}
  }, []);
  const remember = () => {
    try {
      localStorage.setItem(REPO_KEY, repo);
    } catch {}
  };
  return [repo, setRepo, remember];
}

export default function NewThread({
  agents,
  onClose,
  onCreated,
}: {
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (t: ThreadView) => void;
}) {
  const [repoPath, setRepoPath, rememberRepo] = useLastRepo();
  const [agent, setAgent] = useState<AgentId>(agents.find((a) => a.installed)?.id ?? "claude");
  const [permission, setPermission] = useState<PermissionMode>("ask");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    if (permission === "ask") requestNotifications();
    try {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoPath, agent, permission, prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't start the thread.");
      rememberRepo();
      onCreated(data);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="New thread"
      subtitle="The agent works on its own branch, in its own copy of the repo."
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !agents.some((a) => a.installed)}>
            {busy ? "Creating worktree…" : "Start"}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="prompt">Task</label>
        <textarea
          id="prompt"
          rows={4}
          autoFocus
          placeholder="Fix the TypeError in app/api/checkout/route.ts and add a regression test."
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
          }}
          required
        />
      </div>

      <div className="field">
        <label htmlFor="repo">Repository</label>
        <input id="repo" type="text" className="mono" placeholder="/Users/you/code/my-app" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} required />
      </div>

      <AgentChoices agents={agents} value={agent} onChange={setAgent} name="agent" />

      <fieldset className="field">
        <legend className="field-label">Permissions</legend>
        <PermissionChoices value={permission} agent={agent} onChange={setPermission} />
      </fieldset>
    </Sheet>
  );
}

export function AgentChoices({
  agents,
  value,
  onChange,
  name,
}: {
  agents: AgentInfo[];
  value: AgentId;
  onChange: (a: AgentId) => void;
  name: string;
}) {
  return (
    <fieldset className="field">
      <legend className="field-label">Agent</legend>
      <div className="options">
        {agents.map((a) => (
          <label key={a.id} className="option">
            <input type="radio" name={name} id={`${name}-${a.id}`} checked={value === a.id} disabled={!a.installed} onChange={() => onChange(a.id)} />
            <b>{a.label}</b>
            <small>{a.installed ? a.version?.replace(/\s*\(.*\)$/, "") : "Not installed"}</small>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const PERMISSIONS: { id: PermissionMode; label: string; help: string }[] = [
  { id: "ask", label: "Ask me", help: "Edits freely. Commands wait for you." },
  { id: "edits", label: "Edits only", help: "Edits files. Commands are refused." },
  { id: "full", label: "Full auto", help: "No prompts, inside its worktree." },
];

/** Shared by the New thread and Fix sheets. "Ask me" needs Claude Code's permission hook. */
export function PermissionChoices({
  value,
  agent,
  onChange,
}: {
  value: PermissionMode;
  agent: AgentId;
  onChange: (p: PermissionMode) => void;
}) {
  useEffect(() => {
    if (agent !== "claude" && value === "ask") onChange("edits");
  }, [agent, value, onChange]);
  return (
    <div className="options">
      {PERMISSIONS.map((p) => {
        const disabled = p.id === "ask" && agent !== "claude";
        return (
          <label key={p.id} className="option">
            <input type="radio" name="perm" id={`perm-${p.id}`} checked={value === p.id} disabled={disabled} onChange={() => onChange(p.id)} />
            <b>{p.label}</b>
            <small>{disabled ? "Claude Code only" : p.help}</small>
          </label>
        );
      })}
    </div>
  );
}
