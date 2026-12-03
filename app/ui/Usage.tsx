"use client";

import { AGENTS } from "@/lib/agent-info";
import { useEffect, useState } from "react";
import type { Bucket, UsageReport } from "@/lib/usage";
import { IconRefresh } from "./Icons";

const usd = (n: number) => (n >= 100 ? `$${n.toFixed(0)}` : n >= 0.005 || n === 0 ? `$${n.toFixed(2)}` : "under $0.01");

export function tokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

const AGENT: Record<string, string> = Object.fromEntries(Object.values(AGENTS).map((a) => [a.id, a.label]));

/** Cost when any of it was reported, else a plain note. */
function cost(b: Bucket) {
  if (b.turns && b.unpriced === b.turns) return <span className="muted">Not reported</span>;
  return (
    <>
      {usd(b.costUsd)}
      {b.unpriced > 0 && <span className="muted"> + {b.unpriced} unpriced</span>}
    </>
  );
}

function dayLabel(date: string, long = false) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, long ? { weekday: "short", month: "short", day: "numeric" } : { month: "short", day: "numeric" });
}

/** 30 bars in the Spark style: accent fill, rounded tops, today emphasised. */
function Bars({ days, by }: { days: UsageReport["days"]; by: "cost" | "tokens" }) {
  const w = 600;
  const h = 120;
  const gap = 4;
  const vals = days.map((d) => (by === "cost" ? d.costUsd : d.tokens));
  const max = Math.max(...vals, 0);
  const bw = (w - gap * (days.length - 1)) / days.length;
  const fmt = (v: number) => (by === "cost" ? usd(v) : `${tokens(v)} tokens`);
  const total = vals.reduce((a, b) => a + b, 0);
  return (
    <figure className="usage-chart">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${by === "cost" ? "Cost" : "Tokens"} per day for the last ${days.length} days. Total ${fmt(total)}, highest day ${fmt(max)}.`}>
        <line x1={0} x2={w} y1={h - 0.5} y2={h - 0.5} stroke="var(--separator)" vectorEffect="non-scaling-stroke" />
        {days.map((d, i) => {
          const v = vals[i];
          const bh = max ? Math.max(v > 0 ? 2 : 0, (v / max) * (h - 6)) : 0;
          const last = i === days.length - 1;
          return (
            <g key={d.date}>
              <title>{`${dayLabel(d.date, true)}: ${fmt(v)}${d.turns ? `, ${d.turns} turn${d.turns === 1 ? "" : "s"}` : ""}`}</title>
              {/* A full-height hit area, so empty days still show their tooltip. */}
              <rect x={i * (bw + gap)} y={0} width={bw} height={h} fill="transparent" />
              {bh > 0 && <rect x={i * (bw + gap)} y={h - bh} width={bw} height={bh} rx={Math.min(3, bw / 3)} fill="var(--accent)" opacity={last ? 1 : 0.55} />}
            </g>
          );
        })}
      </svg>
      <figcaption className="usage-axis">
        <span>{dayLabel(days[0].date)}</span>
        <span>{max ? `Highest day ${fmt(max)}` : "Nothing yet"}</span>
        <span>Today</span>
      </figcaption>
    </figure>
  );
}

export default function Usage({ onOpenThread, agentLabel }: { onOpenThread: (id: string) => void; agentLabel?: (id: string) => string }) {
  const name = (id: string) => agentLabel?.(id) ?? AGENT[id] ?? id;
  const [data, setData] = useState<UsageReport | null>(null);
  const [err, setErr] = useState("");
  const [by, setBy] = useState<"cost" | "tokens">("cost");
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/usage");
      if (!r.ok) throw new Error();
      setData(await r.json());
      setErr("");
    } catch {
      setErr("Couldn't read usage. Is the Seamwell server running?");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const t = data?.totals;
  return (
    <div className="scroll">
      <header className="toolbar">
        <div className="toolbar-row">
          <h1>Usage</h1>
          <div className="actions">
            <span className="muted hide-narrow" style={{ fontSize: 12 }}>
              Last 30 days
            </span>
            <button className="icon-btn" aria-label="Refresh" title="Refresh" onClick={load} disabled={loading}>
              <span className={loading ? "spin" : ""}>
                <IconRefresh size={15} />
              </span>
            </button>
          </div>
        </div>
      </header>

      <div className="usage">
        <p className="usage-note">
          Costs are what the agent reports for each turn. For a Claude subscription that&apos;s the API-equivalent cost: what the same tokens would
          cost on the API, not what you&apos;re billed. Agents that don&apos;t report cost (Codex, Gemini, Grok and others) show tokens only.
        </p>
        {err && <p className="form-error">{err}</p>}
        {!data && !err && <div className="empty muted">Loading…</div>}
        {data && t && (
          <>
            <div className="usage-stats">
              <div className="metric">
                <div className="m-label">Cost</div>
                <div className="m-value">{t.turns && t.unpriced === t.turns ? "–" : usd(t.costUsd)}</div>
                <div className="m-sub">{t.unpriced ? `${t.unpriced} turn${t.unpriced === 1 ? "" : "s"} without a reported cost` : "API-equivalent"}</div>
              </div>
              <div className="metric">
                <div className="m-label">Tokens</div>
                <div className="m-value">{tokens(t.tokens)}</div>
                <div className="m-sub">Input and output, cache included</div>
              </div>
              <div className="metric">
                <div className="m-label">Turns</div>
                <div className="m-value">{t.turns}</div>
                <div className="m-sub">Agent replies that finished</div>
              </div>
              <div className="metric">
                <div className="m-label">All time</div>
                <div className="m-value">{usd(data.allTime.costUsd)}</div>
                <div className="m-sub">
                  {tokens(data.allTime.tokens)} tokens, {data.allTime.turns} turns
                </div>
              </div>
            </div>

            <section className="group usage-card" aria-labelledby="by-day-h">
              <div className="section-head">
                <h2 id="by-day-h">By day</h2>
                <div className="seg" role="tablist" aria-label="Show">
                  <button role="tab" aria-selected={by === "cost"} onClick={() => setBy("cost")}>
                    Cost
                  </button>
                  <button role="tab" aria-selected={by === "tokens"} onClick={() => setBy("tokens")}>
                    Tokens
                  </button>
                </div>
              </div>
              <Bars days={data.days} by={by} />
            </section>

            <div className="usage-cols">
              <section aria-labelledby="by-model-h">
                <div className="section-head">
                  <h2 id="by-model-h">By agent and model</h2>
                </div>
                {data.byModel.length === 0 ? (
                  <p className="muted usage-none">No agent turns in the last 30 days.</p>
                ) : (
                  <table className="group usage-table">
                    <thead>
                      <tr>
                        <th scope="col">Agent and model</th>
                        <th scope="col">Turns</th>
                        <th scope="col">Tokens</th>
                        <th scope="col">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byModel.map((m) => (
                        <tr key={`${m.agent}/${m.model}`}>
                          <th scope="row">
                            {name(m.agent)}
                            <span className="mono usage-model">{m.model || "model not reported"}</span>
                          </th>
                          <td className="num">{m.turns}</td>
                          <td className="num">{tokens(m.tokens)}</td>
                          <td className="num">{cost(m)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <section aria-labelledby="by-thread-h">
                <div className="section-head">
                  <h2 id="by-thread-h">Top threads</h2>
                </div>
                {data.byThread.length === 0 ? (
                  <p className="muted usage-none">No threads have used anything yet.</p>
                ) : (
                  <table className="group usage-table">
                    <thead>
                      <tr>
                        <th scope="col">Thread</th>
                        <th scope="col">Turns</th>
                        <th scope="col">Tokens</th>
                        <th scope="col">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byThread.map((r) => (
                        <tr key={r.id}>
                          <th scope="row">
                            <a
                              href={`#${r.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                onOpenThread(r.id);
                              }}
                            >
                              {r.title}
                            </a>
                            <span className="usage-model">
                              {name(r.agent)}
                              {r.archived ? " · archived" : ""}
                            </span>
                          </th>
                          <td className="num">{r.turns}</td>
                          <td className="num">{tokens(r.tokens)}</td>
                          <td className="num">{cost(r)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
