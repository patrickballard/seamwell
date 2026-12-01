"use client";

import { useCallback, useEffect, useState } from "react";
import type { DiffFile } from "@/lib/types";

interface FilePatch {
  path: string;
  lines: string[];
}

function splitPatch(patch: string): FilePatch[] {
  return patch
    .split(/^diff --git /m)
    .filter(Boolean)
    .map((chunk) => {
      const lines = chunk.split("\n");
      const header = lines[0];
      const path = header.match(/ b\/(.+)$/)?.[1] ?? header;
      // Drop the git header lines; keep hunks.
      const start = lines.findIndex((l) => l.startsWith("@@"));
      return { path, lines: start === -1 ? lines.slice(1).filter(Boolean) : lines.slice(start) };
    });
}

function lineClass(l: string) {
  if (l.startsWith("@@")) return "l-hunk";
  if (l.startsWith("+")) return "l-add";
  if (l.startsWith("-")) return "l-del";
  if (l.startsWith("\\")) return "l-meta";
  return "";
}

/** Re-fetches whenever `version` changes, e.g. each time the agent finishes a turn. */
export default function DiffView({ id, version }: { id: string; version: number }) {
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [patches, setPatches] = useState<FilePatch[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "removed" | "error">("loading");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/threads/${id}/diff`);
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error ?? "Couldn't read the diff.");
      setState("error");
      return;
    }
    setFiles(data.files);
    setPatches(splitPatch(data.patch));
    setState(data.removed ? "removed" : "ready");
  }, [id]);

  useEffect(() => {
    load();
  }, [load, version]);

  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);

  return (
    <div className="diff">
      <div className="actions" style={{ justifyContent: "space-between" }}>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {state === "loading" && "Reading the worktree…"}
          {state === "removed" && "This thread's worktree was removed."}
          {state === "error" && <span className="form-error">{err}</span>}
          {state === "ready" &&
            (files.length ? (
              <>
                {files.length} file{files.length === 1 ? "" : "s"} changed · <span className="add">+{added}</span>{" "}
                <span className="del">−{removed}</span> against the thread&apos;s starting commit
              </>
            ) : (
              "No changes yet."
            ))}
        </span>
        <button className="btn sm" onClick={load}>
          Refresh
        </button>
      </div>
      {patches.map((p) => {
        const stat = files.find((f) => f.path === p.path);
        return (
          <details key={p.path} className="diff-file" open={p.lines.length < 400}>
            <summary>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.path}</span>
              {stat && (
                <>
                  <span className="add">+{stat.added}</span>
                  <span className="del">−{stat.removed}</span>
                </>
              )}
            </summary>
            <div className="diff-lines">
              {p.lines.map((l, i) => (
                <div key={i} className={lineClass(l)}>
                  {l || " "}
                </div>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
