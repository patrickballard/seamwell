"use client";

import { useEffect, useState } from "react";
import type { Draft, Manual } from "@/lib/pr";
import type { ThreadView } from "@/lib/types";
import { IconExternal } from "./Icons";
import Sheet from "./Sheet";

/**
 * Confirms before anything leaves this Mac: shows where the branch goes and the PR's title and
 * body (both editable). If Seamwell can't open the PR itself, it says why and how to finish.
 */
export default function PrSheet({ thread, onClose }: { thread: ThreadView; onClose: () => void }) {
  const update = !!thread.pr;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [manual, setManual] = useState<Manual | null>(null);
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/threads/${thread.id}/pr?draft=1`)
      .then(async (r) => {
        const d = await r.json();
        if (!live) return;
        if (!r.ok) throw new Error(d.error ?? "Couldn't prepare the pull request.");
        setDraft(d.draft);
        setTitle(d.draft.title);
        setBody(d.draft.body);
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [thread.id]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (done) return onClose();
    setBusy(true);
    setErr("");
    setManual(null);
    try {
      const res = await fetch(`/api/threads/${thread.id}/pr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Pushing to an open pull request: the server names the commit as a follow-up.
        body: JSON.stringify(update ? { title: "", body: "" } : { title, body }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error ?? "Couldn't push.");
        if (data.manual) setManual(data.manual);
      } else if (data.pr) onClose();
      else {
        setManual(data.manual ?? null);
        setDone(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  }

  const noRemote = draft && !draft.remote;
  const action = update ? "Push changes" : draft?.via === "gh" ? "Push and open pull request" : "Push branch";

  return (
    <Sheet
      title={done ? "Branch pushed" : update ? `Push to pull request #${thread.pr!.number}` : "Open a pull request"}
      subtitle={
        <span className="mono">
          {thread.branch}
          {draft?.base ? ` → ${draft.base}` : ""}
        </span>
      }
      wide={!update}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          {!done && (
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary" disabled={!done && (!draft || busy || !!noRemote || (!update && !title.trim()))}>
            {done ? "Done" : busy ? "Pushing…" : action}
          </button>
        </>
      }
    >
      {!draft && !err && <p className="muted">Getting the branch ready…</p>}

      {draft && !done && (
        <>
          <p className="notice">
            {update ? (
              <>
                Commits any uncommitted work and pushes <b className="mono">{thread.branch}</b> to origin, updating{" "}
                <a href={thread.pr!.url} target="_blank" rel="noreferrer">
                  #{thread.pr!.number}
                </a>
                .
              </>
            ) : (
              <>
                Commits any uncommitted work, pushes <b className="mono">{thread.branch}</b> to{" "}
                <span className="mono">{draft.remote ?? "origin"}</span>
                {draft.via === "gh" ? <> and opens a pull request with the GitHub CLI.</> : "."}
              </>
            )}{" "}
            Nothing is merged or force-pushed.
          </p>
          {draft.note && !update && <p className="hint">{draft.note}</p>}
          {!update && (
            <>
              <div className="field">
                <label htmlFor="pr-title">Title</label>
                <input id="pr-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="pr-body">
                  Description{draft.via === "manual" && <span className="opt"> · copy it into the pull request after pushing</span>}
                </label>
                <textarea id="pr-body" className="prompt" value={body} onChange={(e) => setBody(e.target.value)} />
              </div>
            </>
          )}
        </>
      )}

      {done && <p className="form-ok">Pushed {thread.branch} to origin.</p>}
      {manual && (
        <>
          <p>{manual.reason}</p>
          {manual.compareUrl && (
            <p style={{ display: "flex", gap: 8, margin: 0 }}>
              <a className="btn tinted" href={manual.compareUrl} target="_blank" rel="noreferrer">
                <IconExternal size={13} /> Open pull request on GitHub
              </a>
              {done && body.trim() && (
                <button type="button" className="btn" onClick={() => copy(body)}>
                  {copied ? "Copied" : "Copy description"}
                </button>
              )}
            </p>
          )}
          {err && (
            <div className="field">
              <span className="field-label">Push it yourself</span>
              <div className="cmd">
                <pre>{manual.pushCommand}</pre>
                <button type="button" className="btn sm" onClick={() => copy(manual.pushCommand)}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
