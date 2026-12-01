"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentId, AgentInfo, PermissionMode, ThreadView } from "@/lib/types";

const REPO_KEY = "patchbay.lastRepo";

export default function NewThread({
  agents,
  onClose,
  onCreated,
}: {
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (t: ThreadView) => void;
}) {
  const firstInstalled = agents.find((a) => a.installed)?.id ?? "claude";
  const [repoPath, setRepoPath] = useState("");
  const [agent, setAgent] = useState<AgentId>(firstInstalled);
  const [permission, setPermission] = useState<PermissionMode>("ask");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // Load the remembered repo once. The parent re-renders on every poll, so this must not depend on props.
  useEffect(() => {
    try {
      setRepoPath(localStorage.getItem(REPO_KEY) ?? "");
    } catch {}
  }, []);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoPath, agent, permission, prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't start the thread.");
      try {
        localStorage.setItem(REPO_KEY, repoPath);
      } catch {}
      onCreated(data);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog" onSubmit={submit} aria-labelledby="new-h">
        <h2 id="new-h">New thread</h2>

        <div className="field">
          <label htmlFor="repo">Repository</label>
          <input
            id="repo"
            type="text"
            className="mono"
            placeholder="/Users/you/code/my-app"
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            required
          />
          <span className="muted" style={{ fontSize: 12 }}>
            Full path to a git repo. The agent works on a new branch in its own worktree, starting from the repo&apos;s
            current commit.
          </span>
        </div>

        <fieldset>
          <legend className="field" style={{ fontWeight: 600, fontSize: 13 }}>Agent</legend>
          <div className="choices">
            {agents.map((a) => (
              <label key={a.id} className="choice">
                <input
                  type="radio"
                  name="agent"
                  id={`agent-${a.id}`}
                  value={a.id}
                  checked={agent === a.id}
                  disabled={!a.installed}
                  onChange={() => setAgent(a.id)}
                />
                <span>
                  {a.label}
                  <small>{a.installed ? a.version : "Not installed or not on PATH"}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend style={{ fontWeight: 600, fontSize: 13 }}>Permissions</legend>
          <PermissionChoices value={permission} agent={agent} onChange={setPermission} />
        </fieldset>

        <div className="field">
          <label htmlFor="prompt">Task</label>
          <textarea
            id="prompt"
            rows={5}
            placeholder="Fix the TypeError in app/api/checkout/route.ts and add a regression test."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }}
            required
          />
        </div>

        {err && <p className="form-error">{err}</p>}

        <div className="actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !agents.some((a) => a.installed)}>
            {busy ? "Creating worktree…" : "Start thread"}
          </button>
        </div>
      </form>
    </div>
  );
}

const PERMISSIONS: { id: PermissionMode; label: string; help: string }[] = [
  { id: "ask", label: "Ask me", help: "Edits files freely. Commands and tool calls wait for your approval here." },
  { id: "edits", label: "Edits only", help: "Edits files. Anything needing approval is refused." },
  { id: "full", label: "Full auto", help: "No prompts. Runs commands, tests and installs in its worktree." },
];

/** Shared by the New thread and Fix dialogs. "Ask me" needs Claude Code's permission hook. */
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
    <div className="choices three">
      {PERMISSIONS.map((p) => {
        const disabled = p.id === "ask" && agent !== "claude";
        return (
          <label key={p.id} className="choice">
            <input
              type="radio"
              name="perm"
              id={`perm-${p.id}`}
              checked={value === p.id}
              disabled={disabled}
              onChange={() => onChange(p.id)}
            />
            <span>
              {p.label}
              <small>{disabled ? "Claude Code only" : p.help}</small>
            </span>
          </label>
        );
      })}
    </div>
  );
}
