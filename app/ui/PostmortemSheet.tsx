"use client";

import { useEffect, useState } from "react";
import Sheet from "./Sheet";

/**
 * A postmortem draft for a fix thread or the current incident, written by Seamwell from local data.
 * Copy it or download it as Markdown; nothing is posted anywhere.
 */
export default function PostmortemSheet({ threadId, onClose }: { threadId?: string; onClose: () => void }) {
  const [doc, setDoc] = useState<{ markdown: string; filename: string } | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch("/api/postmortem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(threadId ? { threadId } : {}),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Couldn't write the postmortem.");
        setDoc(d);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [threadId]);

  async function copy() {
    if (!doc) return;
    try {
      await navigator.clipboard.writeText(doc.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  }

  function download() {
    if (!doc) return;
    const url = URL.createObjectURL(new Blob([doc.markdown], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = doc.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Sheet
      title="Postmortem draft"
      subtitle="Written from what Seamwell saw. Check the facts, then add what you learned."
      wide
      onClose={onClose}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn" onClick={download} disabled={!doc}>
            Download .md
          </button>
          <button type="button" className="btn primary" onClick={copy} disabled={!doc}>
            {copied ? "Copied" : "Copy"}
          </button>
        </>
      }
    >
      {!doc && !err && <p className="muted">Writing the draft…</p>}
      {doc && (
        <pre className="postmortem" aria-label="Postmortem in Markdown" tabIndex={0}>
          {doc.markdown}
        </pre>
      )}
    </Sheet>
  );
}
