"use client";

import { useState } from "react";
import { CATEGORIES, TOOL, TOOLS } from "@/lib/board/catalog";
import type { ServiceId, ServiceSnapshot } from "@/lib/board/types";
import { ACCENTS, type Accent } from "@/lib/prefs-types";
import { IconCheck, IconChevronDown, IconGrip, IconPlug, IconX } from "./Icons";
import { brandStyle, Logo } from "./ServiceChip";
import Sheet from "./Sheet";
import { updatePrefs, usePrefs } from "./usePrefs";

/** The catalogue, grouped by category. Clicking a tool adds or removes it. */
export function ToolPicker({ selected, onChange }: { selected: ServiceId[]; onChange: (ids: ServiceId[]) => void }) {
  const on = new Set(selected);
  const flip = (id: ServiceId) => onChange(on.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="picker">
      {CATEGORIES.map((c) => (
        <div key={c.id} className="picker-group">
          <div className="picker-label">{c.label}</div>
          <div className="picker-grid">
            {TOOLS.filter((t) => t.category === c.id).map((t) => (
              <button
                key={t.id}
                type="button"
                className={`pick branded ${t.mono ? "ink-flip" : ""} ${on.has(t.id) ? "on" : ""}`}
                style={brandStyle(t.id)}
                aria-pressed={on.has(t.id)}
                onClick={() => flip(t.id)}
              >
                <Logo id={t.id} size={34} tile />
                <span className="pick-text">
                  <b>{t.name}</b>
                  <small>{t.blurb}</small>
                </span>
                <span className="pick-check" aria-hidden="true">
                  {on.has(t.id) && <IconCheck size={12} />}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const ACCENT_LABEL: Record<Accent, string> = {
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  red: "Red",
  orange: "Orange",
  green: "Green",
  graphite: "Graphite",
};

export default function StackSheet({
  stack,
  snapshots,
  connected,
  onConnect,
  onClose,
}: {
  stack: ServiceId[];
  snapshots: ServiceSnapshot[];
  connected: ServiceId[];
  onConnect: (id: ServiceId) => void;
  onClose: () => void;
}) {
  const prefs = usePrefs();
  const [tab, setTab] = useState<"tools" | "look">("tools");
  const [open, setOpen] = useState<ServiceId | null>(null);
  const [dragging, setDragging] = useState<ServiceId | null>(null);
  // Local order while editing, so drags feel instant; every change is saved straight away.
  const [order, setOrder] = useState<ServiceId[]>(prefs?.stack ?? stack);
  const save = (ids: ServiceId[]) => {
    setOrder(ids);
    updatePrefs({ stack: ids });
  };
  const moved = (id: ServiceId, to: number) => {
    const rest = order.filter((x) => x !== id);
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
    return rest;
  };
  const move = (id: ServiceId, to: number) => save(moved(id, to));
  const hidden = prefs?.hiddenMetrics ?? {};
  const collapsed = new Set(prefs?.collapsed ?? []);
  const metricsOf = (id: ServiceId) => snapshots.find((s) => s.service === id)?.metrics ?? [];

  return (
    <Sheet
      title="Customize your board"
      subtitle="Pick your tools, put them in the order you work, and keep the numbers you care about."
      wide
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="seg" role="tablist" style={{ alignSelf: "flex-start" }}>
        <button role="tab" aria-selected={tab === "tools"} onClick={() => setTab("tools")}>
          Tools
        </button>
        <button role="tab" aria-selected={tab === "look"} onClick={() => setTab("look")}>
          Appearance
        </button>
      </div>

      {tab === "tools" ? (
        <div className="stack-cols">
          <div>
            <div className="field-label" style={{ marginBottom: 8 }}>
              On your board <span className="opt">· drag to reorder</span>
            </div>
            {order.length === 0 && <p className="hint">Nothing yet. Pick tools from the list.</p>}
            <ol className="stack-list">
              {order.map((id, i) => {
                const t = TOOL[id];
                const ms = metricsOf(id);
                const off = new Set(hidden[id] ?? []);
                const isConnected = connected.includes(id);
                return (
                  <li
                    key={id}
                    className={`stack-item ${dragging === id ? "dragging" : ""}`}
                    draggable
                    onDragStart={(e) => {
                      setDragging(id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      updatePrefs({ stack: order }); // saved once, when the drag ends
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragging && dragging !== id && order.indexOf(dragging) !== i) setOrder(moved(dragging, i));
                    }}
                  >
                    <div className="stack-row">
                      <span className="grip" aria-hidden="true">
                        <IconGrip size={14} />
                      </span>
                      <Logo id={id} size={26} tile />
                      <span className="stack-name">
                        <b>{t.name}</b>
                        <small className={isConnected ? "ok" : ""}>{isConnected ? "Connected" : "Not connected"}</small>
                      </span>
                      {!isConnected && (
                        <button type="button" className="btn sm" onClick={() => onConnect(id)}>
                          <IconPlug size={12} /> Connect
                        </button>
                      )}
                      <span className="sr-only">
                        <button type="button" onClick={() => move(id, i - 1)} disabled={i === 0}>
                          Move {t.name} up
                        </button>
                        <button type="button" onClick={() => move(id, i + 1)} disabled={i === order.length - 1}>
                          Move {t.name} down
                        </button>
                      </span>
                      {ms.length > 0 && (
                        <button type="button" className="icon-btn sm" aria-expanded={open === id} aria-label={`${t.name} numbers`} title="Choose numbers" onClick={() => setOpen(open === id ? null : id)}>
                          <span className={`chev-flip ${open === id ? "open" : ""}`}>
                            <IconChevronDown size={13} />
                          </span>
                        </button>
                      )}
                      <button type="button" className="icon-btn sm" aria-label={`Remove ${t.name}`} title="Remove from board" onClick={() => save(order.filter((x) => x !== id))}>
                        <IconX size={12} />
                      </button>
                    </div>
                    {open === id && (
                      <div className="stack-detail">
                        {ms.map((m) => (
                          <label key={m.id} className="toggle-row">
                            <input
                              type="checkbox"
                              checked={!off.has(m.id)}
                              onChange={() => {
                                const next = new Set(off);
                                if (next.has(m.id)) next.delete(m.id);
                                else next.add(m.id);
                                updatePrefs({ hiddenMetrics: { ...hidden, [id]: [...next] } });
                              }}
                            />
                            {m.label}
                          </label>
                        ))}
                        <label className="toggle-row">
                          <input
                            type="checkbox"
                            checked={collapsed.has(id)}
                            onChange={() => {
                              const next = new Set(collapsed);
                              if (next.has(id)) next.delete(id);
                              else next.add(id);
                              updatePrefs({ collapsed: [...next] });
                            }}
                          />
                          Show as one line
                        </label>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
          <div>
            <div className="field-label" style={{ marginBottom: 8 }}>
              Add tools
            </div>
            <ToolPicker selected={order} onChange={save} />
          </div>
        </div>
      ) : (
        <div className="look">
          <div className="field">
            <span className="field-label">Accent colour</span>
            <div className="swatches" role="radiogroup" aria-label="Accent colour">
              {ACCENTS.map((a) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={(prefs?.accent ?? "blue") === a}
                  className={`swatch sw-${a}`}
                  title={ACCENT_LABEL[a]}
                  aria-label={ACCENT_LABEL[a]}
                  onClick={() => updatePrefs({ accent: a })}
                />
              ))}
            </div>
          </div>
          <div className="field">
            <span className="field-label">Density</span>
            <div className="seg" role="radiogroup" aria-label="Density" style={{ alignSelf: "flex-start" }}>
              {(["comfortable", "compact"] as const).map((d) => (
                <button key={d} type="button" role="radio" aria-checked={(prefs?.density ?? "comfortable") === d} aria-selected={(prefs?.density ?? "comfortable") === d} onClick={() => updatePrefs({ density: d })}>
                  {d === "comfortable" ? "Comfortable" : "Compact"}
                </button>
              ))}
            </div>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={prefs?.brandTint !== false} onChange={(e) => updatePrefs({ brandTint: e.target.checked })} />
            <span>
              Brand colours on tool cards
              <small>Each tool&apos;s card picks up a faint wash of its own colour, so you can find it at a glance.</small>
            </span>
          </label>
        </div>
      )}
    </Sheet>
  );
}
