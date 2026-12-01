"use client";

import { useEffect, useRef, useState } from "react";
import type { InboxItem, ServiceId } from "@/lib/board/types";
import type { ContextPack } from "@/lib/fix/context";
import type { AgentId, AgentInfo, PermissionMode, ThreadView } from "@/lib/types";
import { PermissionChoices } from "./NewThread";
import { ServiceChip } from "./ServiceChip";

const REPO_KEY = "patchbay.lastRepo";

export default function FixDialog({
  item,
  agents,
  onClose,
  onCreated,
}: {
  item: InboxItem;
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (t: ThreadView) => void;
}) {
  const [pack, setPack] = useState<ContextPack | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [prompt, setPrompt] = useState("");
  const [mcp, setMcp] = useState<Set<ServiceId>>(new Set());
  const [repoPath, setRepoPath] = useState("");
  const [agent, setAgent] = useState<AgentId>(agents.find((a) => a.installed)?.id ?? "claude");
  const [permission, setPermission] = useState<PermissionMode>("ask");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    try {
      setRepoPath(localStorage.getItem(REPO_KEY) ?? "");
    } catch {}
    fetch("/api/fix/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: item.service, itemId: item.id }),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Couldn't gather the context.");
        return d as ContextPack;
      })
      .then((p) => {
        setPack(p);
        setPrompt(p.prompt);
        setMcp(new Set(p.mcp.filter((o) => o.available && (o.id === item.service || o.id === "github")).map((o) => o.id)));
      })
      .catch((e) => setLoadErr(e.message));
  }, [item]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!pack) return;
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoPath,
          agent,
          permission,
          prompt,
          title: pack.title,
          mcp: agent === "claude" ? [...mcp] : [],
          source: { service: item.service, itemId: item.id, title: item.title },
        }),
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
      <form className="dialog fix" onSubmit={start} aria-labelledby="fix-h">
        <div className="head-row">
          <div>
            <h2 id="fix-h">Fix with an agent</h2>
            <p className="muted" style={{ margin: "4px 0 0", display: "flex", gap: 8, alignItems: "center" }}>
              <ServiceChip id={item.service} />
              {item.title}
            </p>
          </div>
          <button type="button" className="btn small" onClick={onClose}>
            Close
          </button>
        </div>

        {loadErr && <p className="form-error">{loadErr}</p>}
        {!pack && !loadErr && <p className="muted">Gathering context from your services…</p>}

        {pack && (
          <>
            <div className="fix-grid">
              <div className="field">
                <span style={{ fontWeight: 600, fontSize: 13 }}>Related signals</span>
                {pack.related.length ? (
                  <ul className="related">
                    {pack.related.map((r) => (
                      <li key={`${r.service}-${r.id}`}>
                        <ServiceChip id={r.service} />
                        <span>
                          <span className={`dot tone-${r.tone}`} style={{ display: "inline-block", marginRight: 6 }} />
                          {r.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted" style={{ fontSize: 13 }}>Nothing else went wrong around the same time.</span>
                )}
                {pack.suspect && (
                  <span style={{ fontSize: 13 }}>
                    Suspect commit <span className="mono">{pack.suspect.sha.slice(0, 7)}</span>{" "}
                    <span className="muted">· {pack.suspect.why}</span>
                  </span>
                )}
                {pack.sections.some((s) => s.error) && (
                  <span className="form-error" style={{ fontSize: 12 }}>
                    Some details couldn&apos;t be fetched. They&apos;re noted in the task.
                  </span>
                )}
              </div>

              <fieldset>
                <legend style={{ fontWeight: 600, fontSize: 13 }}>Give the agent read access to</legend>
                {pack.mcp.map((o) => (
                  <label key={o.id} className="mcp-opt">
                    <input
                      type="checkbox"
                      id={`mcp-${o.id}`}
                      disabled={!o.available || agent !== "claude"}
                      checked={mcp.has(o.id) && agent === "claude"}
                      onChange={(e) =>
                        setMcp((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(o.id);
                          else n.delete(o.id);
                          return n;
                        })
                      }
                    />
                    <span>
                      {o.label}
                      <small>{agent !== "claude" ? "Tools are mounted for Claude Code threads only" : o.note}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>

            <div className="field">
              <label htmlFor="fix-repo">Repository</label>
              <input
                id="fix-repo"
                type="text"
                className="mono"
                placeholder="/Users/you/code/my-app"
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                required
              />
            </div>

            <fieldset>
              <legend style={{ fontWeight: 600, fontSize: 13 }}>Agent</legend>
              <div className="choices">
                {agents.map((a) => (
                  <label key={a.id} className="choice">
                    <input
                      type="radio"
                      name="fix-agent"
                      id={`fix-agent-${a.id}`}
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
              <label htmlFor="fix-prompt">Task and context</label>
              <textarea id="fix-prompt" className="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              <span className="muted" style={{ fontSize: 12 }}>
                This is exactly what the agent receives. Edit it freely.
              </span>
            </div>

            {err && <p className="form-error">{err}</p>}
            <div className="actions" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy || !agents.some((a) => a.installed)}>
                {busy ? "Creating worktree…" : "Start fix thread"}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
