"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BUILD_PROMPT, detectKind, SCOPES, titleOf, unsupportedImports, type AppScope } from "@/lib/app-frame";
import { EXAMPLE_APP } from "@/lib/app-examples";
import type { App } from "@/lib/apps";
import type { BoardData } from "@/lib/board/types";
import type { ThreadView } from "@/lib/types";
import { IconApps, IconPlus } from "./Icons";
import Sheet from "./Sheet";

export const APP_VIEW = "app:";

export function useApps(): [App[], () => Promise<void>] {
  const [apps, setApps] = useState<App[]>([]);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/apps");
      if (r.ok) setApps(await r.json());
    } catch {}
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return [apps, load];
}

/** The Apps list in the sidebar, under Board and Usage. */
export function AppsNav({ apps, view, onGo, onAdd }: { apps: App[]; view: string | null; onGo: (v: string) => void; onAdd: () => void }) {
  return (
    <div className="side-list side-apps">
      <div className="side-label side-apps-head">
        <span>Apps</span>
        <button className="icon-btn sm plain-icon" aria-label="Add an app" title="Add an app" onClick={onAdd}>
          <IconPlus size={13} />
        </button>
      </div>
      {apps.map((a) => {
        const v = APP_VIEW + a.id;
        return (
          <button key={a.id} className={`side-item ${view === v ? "on" : ""}`} onClick={() => onGo(v)} aria-current={view === v ? "page" : undefined} title={a.name}>
            <span className="ic app-badge" aria-hidden="true">
              {a.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="t">{a.name}</span>
          </button>
        );
      })}
      {!apps.length && (
        <button className="side-item muted-item" onClick={onAdd}>
          <span className="ic">
            <IconApps />
          </span>
          <span className="t">Add an app</span>
        </button>
      )}
    </div>
  );
}

type Mode = "paste" | "file" | "link";

/** Adds an app, or edits one: its code or link, its name, and what it may read. */
export function AppSheet({ app, source: initialSource, onClose, onSaved }: { app?: App; source?: string; onClose: () => void; onSaved: (a: App) => void }) {
  const [mode, setMode] = useState<Mode>(app?.kind === "url" ? "link" : "paste");
  const [source, setSource] = useState(initialSource ?? "");
  const [fileName, setFileName] = useState("");
  const [url, setUrl] = useState(app?.url ?? "");
  const [name, setName] = useState(app?.name ?? "");
  const [scopes, setScopes] = useState<AppScope[]>(app?.scopes ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const editing = !!app;
  const code = mode !== "link";
  const kind = code && source.trim() ? detectKind(source) : null;
  const missing = kind === "react" ? unsupportedImports(source) : [];
  const guess = code ? titleOf(source) : undefined;

  async function readFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 2_000_000) return setErr("That file is over 2 MB.");
    setErr("");
    setFileName(f.name);
    setSource(await f.text());
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(BUILD_PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setErr("Couldn't copy. Your browser blocked the clipboard.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (code && !source.trim()) return setErr(mode === "file" ? "Choose the app's file." : "Paste the app's code.");
    if (!code && !url.trim()) return setErr("Paste a link to the app.");
    setBusy(true);
    try {
      const payload = code ? { name: name || undefined, source, scopes } : { name: name || undefined, url };
      const res = await fetch(editing ? `/api/apps/${app.id}` : "/api/apps", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error ?? "Couldn't save the app.");
      onSaved(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const toggle = (id: AppScope, on: boolean) => setScopes(SCOPES.map((s) => s.id).filter((s) => (s === id ? on : scopes.includes(s))));
  const reads = scopes.some((s) => s !== "start");

  return (
    <Sheet
      title={editing ? `Edit ${app.name}` : "Add an app"}
      subtitle="A Claude artifact, a ChatGPT or Gemini canvas, a v0, Lovable or Bolt export: any single-file HTML or React app."
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? "Saving…" : editing ? "Save" : "Add app"}
          </button>
        </>
      }
    >
      {!editing || app.kind !== "url" ? (
        <div className="seg" role="radiogroup" aria-label="How to add it">
          {(
            [
              ["paste", "Paste code"],
              ["file", "Upload a file"],
              ...(editing ? [] : [["link", "Link"]]),
            ] as [Mode, string][]
          ).map(([m, l]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} aria-selected={mode === m} onClick={() => setMode(m)}>
              {l}
            </button>
          ))}
        </div>
      ) : null}

      {mode === "paste" && (
        <div className="field">
          <label htmlFor="app-source" className="field-label">
            Code
          </label>
          <textarea
            id="app-source"
            className="mono app-source"
            rows={10}
            spellCheck={false}
            placeholder={"Paste the whole file. In Claude, open the artifact and use Copy; in ChatGPT or Gemini, copy the canvas code."}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <small className="hint">
            {kind ? (kind === "react" ? "React component. Seamwell loads React, Tailwind and its npm imports for it." : "HTML page.") : " "}
            {!source && !editing && (
              <>
                {" "}
                <button type="button" className="link-btn" onClick={() => setSource(EXAMPLE_APP)}>
                  Try an example
                </button>
              </>
            )}
          </small>
        </div>
      )}

      {mode === "file" && (
        <div className="field">
          <label htmlFor="app-file" className="field-label">
            File
          </label>
          <input id="app-file" type="file" accept=".html,.htm,.jsx,.tsx,.js,text/html" onChange={(e) => void readFile(e.target.files?.[0])} />
          <small className="hint">{fileName ? `${fileName} · ${kind === "react" ? "React component" : "HTML page"}` : "An .html, .jsx or .tsx file. Claude's Download, or a v0 or Lovable export with everything in one file."}</small>
        </div>
      )}

      {mode === "link" && (
        <div className="field">
          <label htmlFor="app-url" className="field-label">
            Link
          </label>
          <input id="app-url" type="url" placeholder="https://my-app.vercel.app" value={url} onChange={(e) => setUrl(e.target.value)} />
          <small className="hint">
            A hosted app, such as one deployed from v0, Lovable, Bolt or Replit. It runs on its own site, so it can&apos;t read Seamwell&apos;s data. Claude and
            ChatGPT share links don&apos;t allow being shown inside another page: copy the artifact&apos;s code and paste it instead.
          </small>
        </div>
      )}

      {missing.length > 0 && (
        <p className="form-error">
          This code imports {missing.join(", ")}, which are files from the project it was made in (often shadcn/ui). Ask the AI that made it to rewrite it with plain
          elements and Tailwind classes.
        </p>
      )}

      <div className="field">
        <label htmlFor="app-name" className="field-label">
          Name
        </label>
        <input id="app-name" type="text" maxLength={60} placeholder={guess ?? (mode === "link" ? "From the link" : "Untitled app")} value={name} onChange={(e) => setName(e.target.value)} />
      </div>

      {code && (
        <fieldset className="field">
          <legend className="field-label">What it can use</legend>
          {SCOPES.map((s) => (
            <label key={s.id} className="check-row">
              <input type="checkbox" id={`scope-${s.id}`} checked={scopes.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
              <span>
                {s.label}
                <small>{s.help}</small>
              </span>
            </label>
          ))}
          <small className="hint">
            Apps run in a sandbox, away from Seamwell&apos;s sign-ins and settings. They can always save their own data with seamwell.storage.
            {reads ? " Because this one can read your data, it can't contact other websites, so it can't send the data anywhere." : " With no data, it can reach the web, like any page."}
          </small>
        </fieldset>
      )}

      {!editing && (
        <div className="build-help">
          <b>Build one with Claude, ChatGPT or Gemini</b>
          <span>Copy a prompt that tells it about Seamwell&apos;s data, add what you want, then paste the result here.</span>
          <button type="button" className="btn sm" onClick={() => void copyPrompt()}>
            {copied ? "Copied" : "Copy build prompt"}
          </button>
        </div>
      )}

      {err && <p className="form-error">{err}</p>}
    </Sheet>
  );
}

function themeNow(): "light" | "dark" {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const NEEDS: Record<string, AppScope | null> = {
  inbox: "inbox",
  metrics: "metrics",
  threads: "threads",
  usage: "usage",
  startThread: "start",
  "storage.get": null,
  "storage.set": null,
};

/* eslint-disable @typescript-eslint/no-explicit-any */
async function getJson(url: string): Promise<any> {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? `Seamwell answered ${r.status}`);
  return r.json();
}

/** What each method hands the app: plain data, nothing secret, nothing it didn't ask for. */
async function answer(method: string, args: any, ctx: { appId: string; board: BoardData | null; suggest: (t: { prompt: string; title?: string }) => Promise<any> }): Promise<any> {
  const board = async (): Promise<BoardData> => ctx.board ?? getJson("/api/board");
  switch (method) {
    case "inbox":
      return (await board()).inbox.map((i) => ({
        id: i.id,
        service: i.service,
        tone: i.tone,
        title: i.title,
        detail: i.detail,
        at: i.at,
        since: i.since,
        href: i.href,
        impact: i.impact,
        fix: i.fix ? { state: i.fix.state, threadId: i.fix.threadId, title: i.fix.title } : undefined,
      }));
    case "metrics":
      return (await board()).snapshots.map((s) => ({
        service: s.service,
        label: s.label,
        ok: s.ok,
        badge: s.badge,
        metrics: s.metrics.map((m) => ({ id: m.id, label: m.label, value: m.value, sub: m.sub, tone: m.tone, series: m.series })),
      }));
    case "threads":
      return ((await getJson("/api/threads")) as ThreadView[]).map((t) => ({
        id: t.id,
        title: t.title,
        agent: t.agent,
        status: t.status,
        running: t.running,
        waiting: t.waiting,
        costUsd: t.costUsd,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        branch: t.branch,
        pr: t.pr ? { number: t.pr.number, url: t.pr.url, state: t.pr.state } : undefined,
      }));
    case "usage":
      return getJson("/api/usage");
    case "startThread": {
      const prompt = typeof args?.prompt === "string" ? args.prompt.trim().slice(0, 20000) : "";
      if (!prompt) throw new Error("startThread needs { prompt }.");
      return ctx.suggest({ prompt, title: typeof args?.title === "string" ? args.title.slice(0, 120) : undefined });
    }
    case "storage.get": {
      const all = await getJson(`/api/apps/${ctx.appId}/storage`);
      return typeof args?.key === "string" ? (all[args.key] ?? null) : null;
    }
    case "storage.set": {
      const r = await fetch(`/api/apps/${ctx.appId}/storage`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: args?.key, value: args?.value ?? null }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "Couldn't save.");
      return true;
    }
    default:
      throw new Error(`Seamwell has no ${method}().`);
  }
}

/** An app, full size in the main pane, with its bridge to Seamwell's data. */
export function AppPane({
  id,
  board,
  onSuggest,
  onChanged,
  onRemoved,
}: {
  id: string;
  board: BoardData | null;
  /** Opens the new-thread sheet with the app's task; resolves when you start it or close the sheet. */
  onSuggest: (t: { prompt: string; title?: string; app: string }) => Promise<{ started: boolean; threadId?: string }>;
  onChanged: () => void;
  onRemoved: () => void;
}) {
  const [app, setApp] = useState<App | null>(null);
  const [source, setSource] = useState<string | undefined>();
  const [missing, setMissing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [reload, setReload] = useState(0);
  const [appError, setAppError] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const suggesting = useRef(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/apps/${id}`);
    if (!r.ok) return setMissing(true);
    const out = await r.json();
    setApp(out.app);
    setSource(out.source);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const scopes = app?.scopes;
  const name = app?.name;
  useEffect(() => {
    if (!scopes || !name) return;
    // The app sits inside Seamwell's host page, which relays messages both ways (hostPage).
    const post = (m: unknown) => frame.current?.contentWindow?.postMessage({ relay: m }, location.origin);
    const onMessage = async (e: MessageEvent) => {
      // Only this app's host page, which only relays its own app's frame.
      if (!frame.current || e.source !== frame.current.contentWindow || e.origin !== location.origin) return;
      const m = e.data?.relay;
      if (!m || m.seamwell !== 1) return;
      if (m.event === "ready") return post({ seamwell: 1, event: "theme", theme: themeNow() });
      if (m.event === "error") return setAppError(String(m.message ?? "").slice(0, 300));
      if (typeof m.id !== "number" || typeof m.method !== "string") return;
      const reply = (r: { result?: unknown; error?: string }) => post({ seamwell: 1, id: m.id, ...r });
      if (!(m.method in NEEDS)) return reply({ error: `Seamwell has no ${m.method}().` });
      const need = NEEDS[m.method];
      if (need && !scopes.includes(need)) {
        const label = SCOPES.find((s) => s.id === need)!.label;
        return reply({ error: `This app isn't allowed to use ${label}. Edit the app in Seamwell to allow it.` });
      }
      try {
        const result = await answer(m.method, m.args, {
          appId: id,
          board: boardRef.current,
          suggest: async (t) => {
            if (suggesting.current) throw new Error("Seamwell is already showing a task from this app.");
            suggesting.current = true;
            try {
              return await onSuggest({ ...t, app: name });
            } finally {
              suggesting.current = false;
            }
          },
        });
        reply({ result });
      } catch (err) {
        reply({ error: err instanceof Error ? err.message : String(err) });
      }
    };
    window.addEventListener("message", onMessage);
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onTheme = () => post({ seamwell: 1, event: "theme", theme: themeNow() });
    mq.addEventListener("change", onTheme);
    return () => {
      window.removeEventListener("message", onMessage);
      mq.removeEventListener("change", onTheme);
    };
  }, [id, scopes, name, onSuggest]);

  async function remove() {
    const r = await fetch(`/api/apps/${id}`, { method: "DELETE" });
    if (r.ok) onRemoved();
  }

  if (missing) return <div className="empty-pane">This app was removed.</div>;
  if (!app) return <div className="empty-pane">Loading…</div>;
  return (
    <div className="app-pane">
      <header className="app-head">
        <div className="app-title">
          <h1>{app.name}</h1>
          <span className="app-meta">
            {app.kind === "url"
              ? new URL(app.url!).host
              : app.scopes.length
                ? `Can use: ${app.scopes.map((s) => SCOPES.find((x) => x.id === s)?.label).join(", ")}`
                : "No access to Seamwell's data"}
          </span>
        </div>
        <div className="app-actions">
          {app.kind === "url" && (
            <a className="btn sm" href={app.url} target="_blank" rel="noopener noreferrer">
              Open in a new tab
            </a>
          )}
          <button
            className="btn sm"
            onClick={() => {
              setAppError("");
              setReload((n) => n + 1);
            }}
          >
            Reload
          </button>
          <button className="btn sm" onClick={() => setEditing(true)}>
            Edit
          </button>
          <button className="btn sm destructive" onClick={() => setRemoving(true)}>
            Remove
          </button>
        </div>
      </header>
      {appError && (
        <div className="app-error" role="status">
          {appError}
        </div>
      )}
      {app.kind === "url" && app.embeddable === false ? (
        <div className="empty-pane">
          <p>{new URL(app.url!).host} doesn&apos;t allow being shown inside another page.</p>
          <a className="btn primary" href={app.url} target="_blank" rel="noopener noreferrer">
            Open it in a new tab
          </a>
        </div>
      ) : (
        <iframe
          ref={frame}
          key={`${app.updatedAt}-${reload}`}
          className="app-frame"
          title={app.name}
          // Seamwell's host page for the app: it pins the app's frame to the app's own page (or site) and
          // relays its messages. The app's page is sandboxed by its own CSP.
          src={`/api/apps/${app.id}/host?v=${app.updatedAt}`}
          referrerPolicy="no-referrer"
          allow="clipboard-write"
        />
      )}
      {editing && (
        <AppSheet
          app={app}
          source={source}
          onClose={() => setEditing(false)}
          onSaved={(a) => {
            setEditing(false);
            setApp(a);
            void load();
            onChanged();
          }}
        />
      )}
      {removing && (
        <Sheet
          title={`Remove ${app.name}?`}
          onClose={() => setRemoving(false)}
          footer={
            <>
              <button className="btn" onClick={() => setRemoving(false)}>
                Cancel
              </button>
              <button className="btn primary destructive-fill" autoFocus onClick={() => void remove()}>
                Remove
              </button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            {app.kind === "url" ? "Seamwell forgets the link." : "Seamwell deletes its copy of the code and anything the app saved. Keep your own copy if you want it back."}
          </p>
        </Sheet>
      )}
    </div>
  );
}
