"use client";

import { useState } from "react";
import type { MergeMethod, ThreadView } from "@/lib/types";
import Sheet from "./Sheet";
import { usePrefs } from "./usePrefs";

const METHODS: { id: MergeMethod; label: string; help: (base: string) => string }[] = [
  { id: "squash", label: "Squash and merge", help: (b) => `One commit on ${b}` },
  { id: "merge", label: "Merge commit", help: () => "Keeps every commit, plus a merge commit" },
  { id: "rebase", label: "Rebase and merge", help: (b) => `Every commit, replayed onto ${b}` },
];

/**
 * The confirmation before Seamwell merges: the PR number, the base branch and the method, chosen
 * here (squash by default, then whatever you last used in this repository). Merge needs passing
 * checks; Merge when ready turns on GitHub's auto-merge instead. Neither bypasses branch protection.
 */
export default function MergeSheet({
  thread,
  unpushed,
  onClose,
}: {
  thread: ThreadView;
  unpushed: boolean;
  onClose: () => void;
}) {
  const pr = thread.pr!;
  const base = pr.base ?? "the base branch";
  const prefs = usePrefs();
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const method = picked ?? prefs?.mergeMethods?.[pr.repo] ?? "squash";
  const [busy, setBusy] = useState<"" | "merge" | "auto" | "cancel">("");
  const [err, setErr] = useState("");

  const ci = pr.ci?.state;
  const failing = pr.ci?.checks.filter((c) => c.state === "fail").length ?? 0;
  const ready = ci === "passing" || ci === "none";
  const label = METHODS.find((m) => m.id === method)!.label.toLowerCase();

  async function call(kind: "merge" | "auto" | "cancel") {
    setBusy(kind);
    setErr("");
    try {
      const res = await fetch(`/api/threads/${thread.id}/pr/merge`, {
        method: kind === "cancel" ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: kind === "cancel" ? undefined : JSON.stringify({ method, auto: kind === "auto" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't merge.");
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  if (pr.autoMerge) {
    return (
      <Sheet
        title={`Pull request #${pr.number} merges when ready`}
        subtitle={<span className="mono">{`${thread.branch} → ${base}`}</span>}
        onClose={onClose}
        footer={
          <>
            {err && <p className="form-error grow">{err}</p>}
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn destructive" disabled={!!busy} onClick={() => call("cancel")}>
              {busy === "cancel" ? "Turning off…" : "Turn off auto-merge"}
            </button>
          </>
        }
      >
        <p className="notice">
          GitHub will merge #{pr.number} into <b className="mono">{base}</b>
          {pr.autoMerge.method ? ` (${pr.autoMerge.method})` : ""} once its checks and required reviews pass.
        </p>
      </Sheet>
    );
  }

  return (
    <Sheet
      title={`Merge pull request #${pr.number}`}
      subtitle={<span className="mono">{`${thread.branch} → ${base}`}</span>}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void call(ready ? "merge" : "auto");
      }}
      footer={
        <>
          {err && <p className="form-error grow">{err}</p>}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {ready ? (
            <button type="submit" className="btn primary" disabled={!!busy || unpushed || thread.running}>
              {busy === "merge" ? "Merging…" : `Merge #${pr.number}`}
            </button>
          ) : (
            <button type="submit" className="btn primary" disabled={!!busy || unpushed || thread.running}>
              {busy === "auto" ? "Turning on…" : "Merge when ready"}
            </button>
          )}
        </>
      }
    >
      <p className="notice">
        {ready ? "Merges" : "When its checks and required reviews pass, GitHub merges"} <b>#{pr.number}</b> into{" "}
        <b className="mono">{base}</b> using {label}. Seamwell never forces a merge or bypasses branch protection.
      </p>
      {ci === "pending" && <p className="hint">Checks are still running, so Merge isn&apos;t available yet. Merge when ready waits for them.</p>}
      {ci === "failing" && (
        <p className="hint">
          {failing === 1 ? "1 check is" : `${failing} checks are`} failing. Merge when ready only merges once they pass, so fix them first.
        </p>
      )}
      {!pr.ci && <p className="hint">Seamwell hasn&apos;t read the checks yet. Merge when ready waits for them.</p>}
      {unpushed && <p className="form-error">There&apos;s work that hasn&apos;t been pushed. Push it first, so the merge includes it.</p>}
      <div className="field">
        <span className="field-label">Method</span>
        <div className="options">
          {METHODS.map((m) => (
            <label key={m.id} className="option">
              <input type="radio" name="merge-method" checked={method === m.id} onChange={() => setPicked(m.id)} />
              <b>{m.label}</b>
              <small>{m.help(base)}</small>
            </label>
          ))}
        </div>
      </div>
    </Sheet>
  );
}
