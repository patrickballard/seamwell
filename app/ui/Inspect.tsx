"use client";

import { useCallback, useEffect, useState } from "react";
import { TOOL } from "@/lib/board/catalog";
import type { CallRecord, ErrorKind, RunRecord, ServiceId } from "@/lib/board/types";

const KIND: Record<ErrorKind, string> = {
  drift: "The API's response changed",
  auth: "Token rejected",
  rate: "Rate limited",
  network: "Couldn't reach the service",
  other: "Request failed",
};

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

function where(url: string) {
  try {
    const u = new URL(url);
    return { host: u.host, path: u.pathname, query: u.search };
  } catch {
    return { host: "", path: url, query: "" };
  }
}

/** Query parameter names only: values can hold names of repos, projects or customers. */
function bare(url: string) {
  const { host, path, query } = where(url);
  const names = [...new URLSearchParams(query).keys()];
  return `${host}${path}${names.length ? `?${names.join("&")}` : ""}`;
}

/** A report safe to paste into a public issue: structure only, no values, no query values. */
export function report(id: ServiceId, run: RunRecord, version: string) {
  const lines = [
    `### ${TOOL[id]?.name ?? id} connector report`,
    "",
    `- Seamwell ${version}${run.demo ? " (demo data)" : ""}`,
    `- Result: ${run.ok ? "worked" : `failed, ${run.errorKind ? KIND[run.errorKind].toLowerCase() : "error"}`}`,
    ...(run.error ? [`- Error: ${run.error}`] : []),
    `- ${run.calls.length} request${run.calls.length === 1 ? "" : "s"} in ${run.ms} ms`,
    "",
  ];
  for (const c of run.calls) {
    lines.push(`#### ${c.method} ${bare(c.url)}`, "", `Status ${c.status ?? "none"} · ${c.ms} ms${c.error ? ` · ${c.error}` : ""}`, "");
    if (c.outline !== undefined) lines.push("```json", JSON.stringify(c.outline, null, 2), "```", "");
  }
  lines.push("_Response structure only: every value is removed. Check names in the URLs before posting._");
  return lines.join("\n");
}

function Call({ c }: { c: CallRecord }) {
  const [open, setOpen] = useState<"none" | "outline" | "raw">("none");
  const { host, path, query } = where(c.url);
  return (
    <li className={`call ${c.ok ? "" : "bad"}`}>
      <div className="call-row">
        <span className="call-method mono">{c.method}</span>
        <span className="call-url mono" title={c.url}>
          <span className="muted">{host}</span>
          {path}
          {query && <span className="muted">{query.length > 48 ? `${query.slice(0, 48)}…` : query}</span>}
        </span>
        <span className={`call-status mono ${c.ok ? "ok" : "bad"}`}>{c.status ?? "—"}</span>
        <span className="call-ms mono">{c.ms} ms</span>
      </div>
      <div className="call-meta">
        {c.error && <span className="form-error">{c.error}</span>}
        {c.rate && (
          <span className={c.rate.limit && c.rate.remaining / c.rate.limit < 0.1 ? "warn-text" : ""}>
            {c.rate.remaining.toLocaleString()}
            {c.rate.limit ? ` of ${c.rate.limit.toLocaleString()}` : ""} requests left
            {c.rate.reset ? ` · resets ${new Date(c.rate.reset).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
        )}
        {c.bytes !== undefined && <span>{c.bytes < 1024 ? `${c.bytes} B` : `${(c.bytes / 1024).toFixed(1)} KB`}</span>}
        {c.outline !== undefined && (
          <button type="button" className="link-btn" aria-expanded={open === "outline"} onClick={() => setOpen(open === "outline" ? "none" : "outline")}>
            Structure
          </button>
        )}
        {c.preview && (
          <button type="button" className="link-btn" aria-expanded={open === "raw"} onClick={() => setOpen(open === "raw" ? "none" : "raw")}>
            Raw response
          </button>
        )}
      </div>
      {open === "outline" && <pre className="call-body">{JSON.stringify(c.outline, null, 2)}</pre>}
      {open === "raw" && (
        <pre className="call-body">
          {c.preview}
          {c.bytes && c.preview && c.bytes > c.preview.length ? "\n…" : ""}
        </pre>
      )}
    </li>
  );
}

/** What the connector last asked the service for, and what came back. */
export default function Inspect({ id, refreshKey }: { id: ServiceId; refreshKey?: number }) {
  const [run, setRun] = useState<RunRecord | null>(null);
  const [configured, setConfigured] = useState(false);
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(
    async (method: "GET" | "POST") => {
      setErr("");
      if (method === "POST") setBusy(true);
      try {
        const res = await fetch(`/api/connections/${id}/inspect`, { method });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error ?? "Couldn't check.");
        setRun(d.run);
        setConfigured(d.configured);
        setVersion(d.version);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [id],
  );

  useEffect(() => {
    setRun(null);
    setCopied(false);
    load("GET");
  }, [load, refreshKey]);

  if (!run && !configured) return null;

  async function copy() {
    if (!run) return;
    await navigator.clipboard.writeText(report(id, run, version));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="inspect" aria-label="Inspect">
      <header className="inspect-head">
        <h4>Inspect</h4>
        {run && (
          <span className="hint">
            <span className={`dot ${run.ok ? "ok" : "bad"}`} /> {run.ok ? "Worked" : "Failed"} {ago(run.at)} · {run.calls.length} request
            {run.calls.length === 1 ? "" : "s"} · {run.ms} ms{run.demo ? " · demo data" : ""}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {run && (
          <button type="button" className="btn sm plain" onClick={copy} title="Copies the response structure without any values, for a bug report">
            {copied ? "Copied" : "Copy report"}
          </button>
        )}
        {configured && (
          <button type="button" className="btn sm" onClick={() => load("POST")} disabled={busy}>
            {busy ? "Checking…" : "Check again"}
          </button>
        )}
      </header>
      {err && <p className="form-error">{err}</p>}
      {!run && configured && <p className="hint">Not checked since Seamwell started. Check again to see each request.</p>}
      {run && !run.ok && (
        <div className={`inspect-error ${run.errorKind ?? "other"}`}>
          <b>{KIND[run.errorKind ?? "other"]}</b>
          <span>{run.error}</span>
          {run.errorKind === "drift" && (
            <span className="hint">
              The service may have changed its API. Copy the report (it holds no values) and{" "}
              <a href="https://github.com/patrickballard/seamwell/issues/new" target="_blank" rel="noreferrer">
                open an issue
              </a>
              .
            </span>
          )}
        </div>
      )}
      {run && run.calls.length > 0 && (
        <ul className="calls">
          {run.calls.map((c, i) => (
            <Call key={i} c={c} />
          ))}
        </ul>
      )}
    </section>
  );
}
