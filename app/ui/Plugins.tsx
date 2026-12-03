"use client";

import { useEffect, useState } from "react";
import { agentLabel, caps } from "@/lib/agent-info";
import { defaultPlugins, PLUGIN_IDS, PLUGINS } from "@/lib/plugins";
import type { AgentId } from "@/lib/types";

const KEY = "seamwell.plugins";

/** The plugins you picked last time (or the defaults), remembered in this browser. */
export function usePlugins(): [string[], (ids: string[]) => void] {
  const [ids, setIds] = useState<string[]>(defaultPlugins);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (Array.isArray(saved)) setIds(saved.filter((x) => PLUGIN_IDS.has(x)));
    } catch {}
  }, []);
  const set = (next: string[]) => {
    setIds(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {}
  };
  return [ids, set];
}

/** Checkboxes for the built-in tool servers and skills. */
export function PluginChoices({ agent, value, onChange }: { agent: AgentId; value: string[]; onChange: (ids: string[]) => void }) {
  const mcp = caps(agent).mcp;
  const on = new Set(value);
  const toggle = (id: string, yes: boolean) => onChange(PLUGINS.map((p) => p.id).filter((x) => (x === id ? yes : on.has(x))));
  const count = PLUGINS.filter((p) => on.has(p.id) && (p.kind === "skill" || mcp)).length;
  return (
    <details className="field plugins">
      <summary className="field-label">
        Plugins <span className="muted">· {count ? `${count} on` : "none"}</span>
      </summary>
      {(["mcp", "skill"] as const).map((kind) => (
        <div key={kind} className="plugin-group">
          <span className="hint">{kind === "mcp" ? "Tools" : "Skills"}</span>
          {PLUGINS.filter((p) => p.kind === kind).map((p) => {
            const blocked = kind === "mcp" && !mcp;
            return (
              <label key={p.id} className="check-row" title={p.detail}>
                <input type="checkbox" id={`plugin-${p.id}`} disabled={blocked} checked={on.has(p.id) && !blocked} onChange={(e) => toggle(p.id, e.target.checked)} />
                <span>
                  {p.label}
                  <small>{blocked ? `${agentLabel(agent)} can't mount tool servers when run by Seamwell` : p.help}</small>
                </span>
              </label>
            );
          })}
        </div>
      ))}
    </details>
  );
}
