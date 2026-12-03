"use client";

import { useEffect, useState } from "react";
import { EFFORTS, MODELS } from "@/lib/models";
import { MAX_CAP_USD, parseCap } from "@/lib/spend";
import { AGENTS, caps } from "@/lib/agent-info";
import type { AgentId, PermissionMode } from "@/lib/types";
import "./runtime.css";

const OTHER = "__other__";

/**
 * A model picker: the agent's short list plus "Other…", which takes any model id. `value` is the
 * model id, "" for Default. Calls `onChange` when a list item is picked or a typed id is committed.
 */
export function ModelSelect({
  agent,
  value,
  onChange,
  id,
  compact,
}: {
  agent: AgentId;
  value: string;
  onChange: (model: string) => void;
  id: string;
  compact?: boolean;
}) {
  const listed = MODELS[agent].some((m) => m.id === value);
  const [other, setOther] = useState(!listed);
  const [typed, setTyped] = useState(listed ? "" : value);
  useEffect(() => {
    const inList = MODELS[agent].some((m) => m.id === value);
    setOther(!inList);
    if (!inList) setTyped(value);
  }, [agent, value]);

  const commit = () => {
    const v = typed.trim();
    if (v !== value) onChange(v);
    if (!v) setOther(false);
  };

  return (
    <span className="picker-wrap">
      <select
        id={id}
        className={`opt-select ${compact ? "compact" : ""}`}
        aria-label="Model"
        value={other ? OTHER : value}
        onChange={(e) => {
          if (e.target.value === OTHER) {
            setOther(true);
            setTyped("");
          } else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
      >
        {MODELS[agent].map((m) => (
          <option key={m.id || "default"} value={m.id}>
            {compact && !m.id ? "Default model" : m.label}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
      {other && (
        <input
          type="text"
          className={`mono picker-other ${compact ? "compact" : ""}`}
          aria-label="Model id"
          placeholder={AGENTS[agent].modelHint}
          value={typed}
          autoFocus={!value}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
      )}
    </span>
  );
}

export function EffortSelect({
  agent,
  value,
  onChange,
  id,
  compact,
}: {
  agent: AgentId;
  value: string;
  onChange: (effort: string) => void;
  id: string;
  compact?: boolean;
}) {
  return (
    <select id={id} className={`opt-select ${compact ? "compact" : ""}`} aria-label="Reasoning effort" value={value} onChange={(e) => onChange(e.target.value)}>
      {EFFORTS[agent].map((e) => (
        <option key={e.id || "default"} value={e.id}>
          {e.id ? (compact ? `${e.label} effort` : e.label) : compact ? "Default effort" : "Default"}
        </option>
      ))}
    </select>
  );
}

/** The spend cap as typed: "" for none. `valid` is false while it isn't a dollar amount. */
export function capError(v: string): string {
  return parseCap(v) === undefined ? `Write a dollar amount from $0.01 to $${MAX_CAP_USD.toLocaleString()}, like 5 or 2.50.` : "";
}

/** Model, effort and spend cap, for the New thread and Fix sheets. Values reset when the agent changes. */
export function RunOptions({
  agent,
  model,
  effort,
  cap,
  onModel,
  onEffort,
  onCap,
  idPrefix,
}: {
  agent: AgentId;
  model: string;
  effort: string;
  cap: string;
  onModel: (v: string) => void;
  onEffort: (v: string) => void;
  onCap: (v: string) => void;
  idPrefix: string;
}) {
  const capErr = cap ? capError(cap) : "";
  const costs = caps(agent).cost;
  return (
    <div className="run-options">
      <div className="field">
        <label htmlFor={`${idPrefix}-model`}>Model</label>
        <ModelSelect agent={agent} value={model} onChange={onModel} id={`${idPrefix}-model`} />
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-effort`}>Effort</label>
        <EffortSelect agent={agent} value={effort} onChange={onEffort} id={`${idPrefix}-effort`} />
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-cap`}>Stop at</label>
        <span className="cap-input">
          <span aria-hidden="true">$</span>
          <input
            id={`${idPrefix}-cap`}
            type="text"
            inputMode="decimal"
            placeholder={costs ? "No cap" : "Not available"}
            disabled={!costs}
            value={costs ? cap : ""}
            onChange={(e) => onCap(e.target.value)}
          />
        </span>
        {capErr ? <span className="form-error" style={{ fontSize: 11.5 }}>{capErr}</span> : !costs && <span className="hint">{AGENTS[agent].label} doesn&apos;t report cost, so it can&apos;t be capped.</span>}
      </div>
    </div>
  );
}

/** Model, effort and cap state for a sheet, reset when you switch agents (each agent has its own list). */
export function useRunOptions(agent: AgentId) {
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [cap, setCap] = useState("");
  useEffect(() => {
    setModel("");
    setEffort("");
  }, [agent]);
  const capValid = !cap || parseCap(cap) !== undefined;
  /** For the create request. */
  const body = { model, effort, spendCap: caps(agent).cost && cap ? parseCap(cap) : null };
  return { model, effort, cap, setModel, setEffort, setCap, capValid, body };
}

const NEXT: { id: PermissionMode; label: string }[] = [
  { id: "ask", label: "Ask me" },
  { id: "edits", label: "Edits only" },
  { id: "full", label: "Full auto" },
];

/** Plan first: which mode the thread switches to when you approve the plan. */
export function PlanNextChoice({ value, onChange, name, agent }: { value: PermissionMode; onChange: (p: PermissionMode) => void; name: string; agent: AgentId }) {
  const can = (m: PermissionMode) => m !== "ask" || caps(agent).approvals;
  useEffect(() => {
    if (!can(value)) onChange("edits");
  });
  return (
    <div className="plan-next">
      <span className="hint">After you approve the plan:</span>
      <div className="seg" role="radiogroup" aria-label="Mode after the plan is approved">
        {NEXT.filter((m) => can(m.id)).map((m) => (
          <button key={m.id} type="button" role="radio" name={name} aria-checked={value === m.id} aria-selected={value === m.id} onClick={() => onChange(m.id)}>
            {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const PLAN_NEXT_OPTIONS = NEXT;
