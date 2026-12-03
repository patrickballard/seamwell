"use client";

import { useEffect, useState } from "react";
import { AGENTS, agentLabel, caps, installFor } from "@/lib/agent-info";
import { cleanPastedPath, examplePath, onWindows } from "@/lib/paths";
import type { AgentId, AgentInfo, PermissionMode, ThreadView } from "@/lib/types";
import { AttachButton, AttachmentTray, dropTarget, useAttachments } from "./Attachments";
import { PlanNextChoice, RunOptions, useRunOptions } from "./RunOptions";
import { PluginChoices, usePlugins } from "./Plugins";
import Sheet from "./Sheet";

const REPO_KEY = "seamwell.lastRepo";

/** Ask once, from a click, so the browser allows it. Used when a thread may need approvals. */
export function requestNotifications() {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  } catch {}
}

/** Whether the browser runs on Windows. Set after mounting, so server and browser render the same first. */
export function useOnWindows(): boolean {
  const [windows, setWindows] = useState(false);
  useEffect(() => setWindows(onWindows()), []);
  return windows;
}

/** An example path in this OS's style, for the repository field. */
export function useRepoPlaceholder(): string {
  return examplePath(useOnWindows());
}

export function useLastRepo(fallback?: string): [string, (v: string) => void, () => void] {
  const [repo, setRepo] = useState("");
  // Load once. The parent re-renders on every poll, so this must not depend on props.
  useEffect(() => {
    try {
      setRepo(fallback || localStorage.getItem(REPO_KEY) || "");
    } catch {
      setRepo(fallback ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const remember = () => {
    try {
      localStorage.setItem(REPO_KEY, cleanPastedPath(repo));
    } catch {}
  };
  // A pasted path loses the quotes Windows' "Copy as path" adds.
  const set = (v: string) => setRepo(/^\s*["']/.test(v) && /["']\s*$/.test(v) ? cleanPastedPath(v) : v);
  return [repo, set, remember];
}

const SETUP_KEY = "seamwell.prepareWorktree";

/** Whether to set up new worktrees (env files, dependencies, setup script). On by default; remembered. */
export function usePrepare(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(SETUP_KEY) === "off") setOn(false);
    } catch {}
  }, []);
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(SETUP_KEY, v ? "on" : "off");
    } catch {}
  };
  return [on, set];
}

export function PrepareOption({ value, onChange, id }: { value: boolean; onChange: (v: boolean) => void; id: string }) {
  return (
    <label className="check-row" style={{ paddingBottom: 0 }}>
      <input type="checkbox" id={id} checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Prepare the worktree
        <small>
          Copy your ignored .env files and bring in dependencies before the agent starts. node_modules is cloned from your
          checkout when the lockfile matches, otherwise installed. Runs .seamwell/setup.sh if your repo has one.
        </small>
      </span>
    </label>
  );
}

export default function NewThread({
  agents,
  onClose,
  onCreated,
  initialPrompt,
  subtitle,
}: {
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (t: ThreadView) => void;
  /** A task suggested by an app; you can still edit it, and nothing starts until you click Start. */
  initialPrompt?: string;
  subtitle?: string;
}) {
  const [repoPath, setRepoPath, rememberRepo] = useLastRepo();
  const repoPlaceholder = useRepoPlaceholder();
  const [agent, setAgent] = useState<AgentId>(agents.find((a) => a.installed)?.id ?? "claude");
  const [permission, setPermission] = useState<PermissionMode>("ask");
  const [planNext, setPlanNext] = useState<PermissionMode>("ask");
  const [prepare, setPrepare] = usePrepare();
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const run = useRunOptions(agent);
  const images = useAttachments();
  const [plugins, setPlugins] = usePlugins();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!run.capValid) return setErr("Write the spend cap as a dollar amount of at least $0.01, like 5 or 2.50.");
    if (images.uploading) return setErr("Wait for the images to finish attaching.");
    if (images.failed) return setErr("Remove the images that weren't attached first.");
    setBusy(true);
    setErr("");
    if (permission === "ask" || permission === "plan") requestNotifications();
    try {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoPath, agent, permission, planNext, prompt, setup: prepare, attachments: images.ready, plugins, ...run.body }),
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
      subtitle={subtitle ?? "The agent works on its own branch, in its own copy of the repo."}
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
      <div className={`field drop-zone ${over ? "drop" : ""}`} {...dropTarget(images, setOver)}>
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
        <AttachmentTray a={images} />
        <div className="attach-row">
          {caps(agent).images && <AttachButton a={images} />}
          <span className="hint">Or paste or drop screenshots. Up to 10 images, 5 MB each.</span>
        </div>
      </div>

      <div className="field">
        <label htmlFor="repo">Repository</label>
        <input id="repo" type="text" className="mono" placeholder={repoPlaceholder} value={repoPath} onChange={(e) => setRepoPath(e.target.value)} required />
      </div>

      <AgentChoices agents={agents} value={agent} onChange={setAgent} name="agent" />

      <fieldset className="field">
        <legend className="field-label">Permissions</legend>
        <PermissionChoices value={permission} agent={agent} onChange={setPermission} />
        {permission === "plan" && <PlanNextChoice name="plan-next" agent={agent} value={planNext} onChange={setPlanNext} />}
      </fieldset>

      <RunOptions
        idPrefix="new"
        agent={agent}
        model={run.model}
        effort={run.effort}
        cap={run.cap}
        onModel={run.setModel}
        onEffort={run.setEffort}
        onCap={run.setCap}
      />

      <PluginChoices agent={agent} value={plugins} onChange={setPlugins} />
      <PrepareOption id="prepare" value={prepare} onChange={setPrepare} />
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
  const installed = agents.filter((a) => a.installed);
  const missing = agents.filter((a) => !a.installed);
  const windows = useOnWindows();
  return (
    <fieldset className="field">
      <legend className="field-label">Agent</legend>
      <div className="options">
        {installed.map((a) => (
          <label key={a.id} className="option">
            <input type="radio" name={name} id={`${name}-${a.id}`} checked={value === a.id} onChange={() => onChange(a.id)} />
            <b>{a.label}</b>
            <small>{a.version?.replace(/\s*\(.*\)$/, "")}</small>
          </label>
        ))}
      </div>
      {missing.length > 0 && (
        <details className="more-agents">
          <summary>
            {missing.length} more {missing.length === 1 ? "agent" : "agents"} you can install
          </summary>
          <ul>
            {missing.map((a) => (
              <li key={a.id}>
                <b>{a.label}</b> <small>{AGENTS[a.id].vendor}</small>
                <code>{installFor(a.id, windows).install}</code>
                {installFor(a.id, windows).note && <small className="agent-note">{installFor(a.id, windows).note}</small>}
              </li>
            ))}
          </ul>
          <small>Install one and sign in to it in a terminal, then reopen this sheet. Seamwell uses your own subscription or key for each.</small>
        </details>
      )}
    </fieldset>
  );
}

const PERMISSIONS: { id: PermissionMode; label: string; help: string }[] = [
  { id: "ask", label: "Ask me", help: "Edits freely. Commands wait for you." },
  { id: "edits", label: "Edits only", help: "Edits files. Commands are refused." },
  { id: "full", label: "Full auto", help: "No prompts, inside its worktree." },
  { id: "plan", label: "Plan first", help: "Writes a plan. Nothing changes until you approve it." },
];

/** Shared by the New thread and Fix sheets. */
export function PermissionChoices({
  value,
  agent,
  onChange,
}: {
  value: PermissionMode;
  agent: AgentId;
  onChange: (p: PermissionMode) => void;
}) {
  const c = caps(agent);
  const can = (p: PermissionMode) => (p === "ask" ? c.approvals : p === "plan" ? c.plan : true);
  useEffect(() => {
    if (!can(value)) onChange("edits");
  });
  return (
    <div className="options">
      {PERMISSIONS.map((p) => {
        const disabled = !can(p.id);
        return (
          <label key={p.id} className="option">
            <input type="radio" name="perm" id={`perm-${p.id}`} checked={value === p.id} disabled={disabled} onChange={() => onChange(p.id)} />
            <b>{p.label}</b>
            <small>{disabled ? `${agentLabel(agent)} can't ask for approval when run by Seamwell` : p.help}</small>
          </label>
        );
      })}
    </div>
  );
}
