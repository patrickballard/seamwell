"use client";

import { useEffect, useState } from "react";
import type { InboxItem, ServiceId } from "@/lib/board/types";
import type { ContextPack } from "@/lib/fix/context";
import { agentLabel, caps } from "@/lib/agent-info";
import type { AgentId, AgentInfo, PermissionMode, ThreadView } from "@/lib/types";
import { IconBranch, IconChevron, IconDoc, ToneGlyph } from "./Icons";
import { AgentChoices, PermissionChoices, PrepareOption, requestNotifications, useLastRepo, usePrepare, useRepoPlaceholder } from "./NewThread";
import { PluginChoices, usePlugins } from "./Plugins";
import { PlanNextChoice, RunOptions, useRunOptions } from "./RunOptions";
import { ServiceChip } from "./ServiceChip";
import Sheet from "./Sheet";
import { reopenPrompt } from "@/lib/triage/prompt";

export default function FixDialog({
  item,
  agents,
  demoRepo,
  onClose,
  onCreated,
}: {
  item: InboxItem;
  agents: AgentInfo[];
  /** Demo mode's sample repo: filled in when no repo has been used yet. */
  demoRepo?: string;
  onClose: () => void;
  onCreated: (t: ThreadView) => void;
}) {
  // The fix didn't hold: carry on in the same thread instead of starting over.
  const cont = item.fix?.state === "still" ? item.fix : undefined;
  const [pack, setPack] = useState<(ContextPack & { drafted?: boolean }) | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [prompt, setPrompt] = useState("");
  const [mcp, setMcp] = useState<Set<ServiceId>>(new Set());
  const [repoPath, setRepoPath, rememberRepo] = useLastRepo(demoRepo);
  const repoPlaceholder = useRepoPlaceholder();
  const [agent, setAgent] = useState<AgentId>(agents.find((a) => a.installed)?.id ?? "claude");
  const [permission, setPermission] = useState<PermissionMode>("ask");
  const [planNext, setPlanNext] = useState<PermissionMode>("ask");
  const run = useRunOptions(agent);
  const [plugins, setPlugins] = usePlugins();
  const [prepare, setPrepare] = usePrepare();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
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
        setPrompt(cont ? reopenPrompt(cont.reason, p.prompt) : p.prompt);
        setMcp(new Set(p.mcp.filter((o) => o.available && (o.id === item.service || o.id === "github")).map((o) => o.id)));
      })
      .catch((e) => setLoadErr(e.message));
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!pack) return;
    if (!cont && !run.capValid) return setErr("Write the spend cap as a dollar amount of at least $0.01, like 5 or 2.50.");
    setBusy(true);
    setErr("");
    if (permission === "ask" || permission === "plan") requestNotifications();
    try {
      if (cont) {
        const res = await fetch(`/api/threads/${cont.threadId}/reopen`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Couldn't continue the thread.");
        onCreated(data);
        return;
      }
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoPath,
          setup: prepare,
          agent,
          permission,
          planNext,
          ...run.body,
          prompt,
          title: pack.title,
          mcp: caps(agent).mcp ? [...mcp] : [],
          plugins,
          source: { service: item.service, itemId: item.id, title: item.title },
        }),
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

  const evidence = pack?.sections.filter((s) => !s.error).map((s) => s.title.replace(/ \(.*\)$/, "")) ?? [];

  return (
    <Sheet
      title={cont ? "Continue the fix" : "Fix with an agent"}
      subtitle={
        <>
          <ToneGlyph tone={item.tone} />
          <span style={{ color: "var(--text)", fontWeight: 500 }}>{item.title}</span>
        </>
      }
      wide
      onClose={onClose}
      onSubmit={start}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!pack || busy || !agents.some((a) => a.installed)}>
            {busy ? (cont ? "Reopening…" : "Creating worktree…") : cont ? "Continue thread" : "Start fix"}
          </button>
        </>
      }
    >
      {loadErr && <p className="form-error">{loadErr}</p>}
      {!pack && !loadErr && <p className="muted">Gathering evidence from your services…</p>}

      {pack && (
        <>
          {cont && (
            <p className="notice">
              This came back after <a href={`#${cont.threadId}`}>{cont.title}</a>. Continuing sends the agent the new evidence in the same
              thread, on the same branch, with the same settings.
            </p>
          )}
          {!cont && pack.drafted && (
            <p className="notice">Drafted in the background when this appeared. Nothing has run yet: review it and press Start.</p>
          )}
          <div className="cols">
            <div className="field">
              <span className="field-label">What the agent will know</span>
              <ul className="related">
                {pack.related.map((r) => (
                  <li key={`${r.service}-${r.id}`}>
                    <ServiceChip id={r.service} />
                    <span>{r.title}</span>
                  </li>
                ))}
                {pack.suspect && (
                  <li>
                    <span className="svc-chip" aria-hidden="true">
                      <IconBranch size={12} />
                    </span>
                    <span>
                      Suspect commit <span className="mono">{pack.suspect.sha.slice(0, 7)}</span>
                      <span className="muted"> · {pack.suspect.why}</span>
                    </span>
                  </li>
                )}
                {evidence.length > 0 && (
                  <li>
                    <span className="svc-chip" aria-hidden="true">
                      <IconDoc size={12} />
                    </span>
                    <span className="muted">{evidence.join(" · ")}</span>
                  </li>
                )}
                {!pack.related.length && !pack.suspect && <li className="muted">No related signals around the same time.</li>}
              </ul>
              {pack.sections.some((s) => s.error) && <span className="form-error" style={{ fontSize: 12 }}>Some details couldn&apos;t be fetched. The task says which.</span>}
            </div>

            {!cont && (
              <fieldset className="field">
                <legend className="field-label">Read access for the agent</legend>
                <div>
                  {pack.mcp.map((o) => (
                    <label key={o.id} className="check-row">
                      <input
                        type="checkbox"
                        id={`mcp-${o.id}`}
                        disabled={!o.available || !caps(agent).mcp}
                        checked={mcp.has(o.id) && caps(agent).mcp}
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
                        <small>{!caps(agent).mcp ? `${agentLabel(agent)} can't mount tool servers when run by Seamwell` : o.note}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>

          {!cont && (
            <>
              <div className="field">
                <label htmlFor="fix-repo">Repository</label>
                <input id="fix-repo" type="text" className="mono" placeholder={repoPlaceholder} value={repoPath} onChange={(e) => setRepoPath(e.target.value)} required />
              </div>

              <AgentChoices agents={agents} value={agent} onChange={setAgent} name="fix-agent" />
              <fieldset className="field">
                <legend className="field-label">Permissions</legend>
                <PermissionChoices value={permission} agent={agent} onChange={setPermission} />
                {permission === "plan" && <PlanNextChoice name="fix-plan-next" agent={agent} value={planNext} onChange={setPlanNext} />}
              </fieldset>
              <RunOptions
                idPrefix="fix"
                agent={agent}
                model={run.model}
                effort={run.effort}
                cap={run.cap}
                onModel={run.setModel}
                onEffort={run.setEffort}
                onCap={run.setCap}
              />
              <PluginChoices agent={agent} value={plugins} onChange={setPlugins} />
              <PrepareOption id="fix-prepare" value={prepare} onChange={setPrepare} />
            </>
          )}

          <details className="think">
            <summary>
              <IconChevron size={12} className="chev" />
              <span>Review the full task</span>
              <span className="muted" style={{ marginLeft: "auto", fontSize: 12 }}>
                {prompt.split("\n").length} lines · edit freely
              </span>
            </summary>
            <div style={{ padding: "4px 10px 10px" }}>
              <textarea id="fix-prompt" className="prompt" aria-label="Task sent to the agent" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </div>
          </details>
        </>
      )}
    </Sheet>
  );
}
