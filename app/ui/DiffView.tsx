"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { anchorOf, parsePatch, type PatchFile, type PatchLine } from "@/lib/diff/patch";
import { commentKey, composeReview, locationLabel, sortComments, type ReviewComment } from "@/lib/diff/review";
import type { DiffFile } from "@/lib/types";
import { IconPlus } from "./Icons";

/** Files longer than this start collapsed, and their lines aren't rendered until opened. */
const COLLAPSE_AT = 400;

/** Comments by file path, then by commentKey. Untouched files keep their object identity so their rows don't re-render. */
type Drafts = Record<string, Record<string, ReviewComment>>;

const storageKey = (id: string) => `seamwell:review:${id}`;

function loadDrafts(id: string): Drafts {
  const out: Drafts = {};
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(id)) ?? "[]") as ReviewComment[];
    if (Array.isArray(list))
      for (const c of list) if (c && typeof c.path === "string" && typeof c.body === "string") (out[c.path] ??= {})[commentKey(c)] = c;
  } catch {}
  return out;
}

function saveDrafts(id: string, drafts: Drafts) {
  try {
    const list = Object.values(drafts).flatMap((m) => Object.values(m));
    if (list.length) localStorage.setItem(storageKey(id), JSON.stringify(list));
    else localStorage.removeItem(storageKey(id));
  } catch {}
}

interface Actions {
  open(path: string, key: string): void;
  close(): void;
  save(c: ReviewComment): void;
  remove(path: string, key: string): void;
}

/** A turn the diff can be scoped to: the user message that started it. */
export interface DiffTurn {
  seq: number;
  label: string;
}

/** "thread": since the thread started. "last": since the latest checkpoint. "uncommitted": since HEAD. A number: that one turn. */
type Scope = "thread" | "last" | "uncommitted" | number;

const SCOPE_NOTE: Record<string, string> = {
  thread: "against the thread's starting commit",
  last: "since the start of the last turn",
  uncommitted: "not yet committed",
};

/** Re-fetches whenever `version` changes, e.g. each time the agent finishes a turn. */
export default function DiffView({
  id,
  version,
  running,
  onSent,
  turns = [],
}: {
  id: string;
  version: number;
  running: boolean;
  onSent: () => void;
  /** Turns with a checkpoint, oldest first. */
  turns?: DiffTurn[];
}) {
  const [scope, setScope] = useState<Scope>("thread");
  // An earlier turn's diff ends at a later checkpoint, not the current files, so its line numbers can't anchor comments.
  const readOnly = typeof scope === "number" && scope !== turns[turns.length - 1]?.seq;
  const [stats, setStats] = useState<DiffFile[]>([]);
  const [files, setFiles] = useState<PatchFile[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "removed" | "error">("loading");
  const [err, setErr] = useState("");
  const [drafts, setDrafts] = useState<Drafts>(() => (typeof window === "undefined" ? {} : loadDrafts(id)));
  const [editing, setEditing] = useState<{ path: string; key: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState("");

  const load = useCallback(async () => {
    const q = typeof scope === "number" ? `scope=turn&seq=${scope}` : `scope=${scope}`;
    const res = await fetch(`/api/threads/${id}/diff?${q}`);
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error ?? "Couldn't read the diff.");
      setState("error");
      return;
    }
    setStats(data.files);
    setFiles(parsePatch(data.patch));
    setState(data.removed ? "removed" : "ready");
  }, [id, scope]);

  useEffect(() => {
    load();
  }, [load, version]);

  // ThreadPane is keyed by thread id, so `id` is fixed for this component's life.
  useEffect(() => saveDrafts(id, drafts), [id, drafts]);

  const actions = useMemo<Actions>(
    () => ({
      open: (path, key) => setEditing({ path, key }),
      close: () => setEditing(null),
      save: (c) => {
        const key = commentKey(c);
        setDrafts((d) => ({ ...d, [c.path]: { ...d[c.path], [key]: c } }));
        setEditing(null);
      },
      remove: (path, key) => {
        setDrafts((d) => {
          if (!d[path]?.[key]) return d;
          const { [key]: _gone, ...rest } = d[path];
          const next = { ...d, [path]: rest };
          if (!Object.keys(rest).length) delete next[path];
          return next;
        });
        setEditing((e) => (e?.path === path && e.key === key ? null : e));
      },
    }),
    [],
  );

  const all = useMemo(() => sortComments(Object.values(drafts).flatMap((m) => Object.values(m))), [drafts]);

  // Comments whose line isn't in the current diff (the agent changed it since) still get sent; list them so they can be removed.
  const orphans = useMemo(() => {
    const present = new Set<string>();
    for (const f of files)
      for (const l of f.lines) {
        const a = anchorOf(l);
        if (a) present.add(commentKey({ ...a, path: f.path }));
      }
    return state === "ready" && !readOnly ? all.filter((c) => !present.has(commentKey(c))) : [];
  }, [files, all, state, readOnly]);

  async function send() {
    const prompt = composeReview(all);
    if (!prompt) return;
    setSending(true);
    setSendErr("");
    try {
      const res = await fetch(`/api/threads/${id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      if (res.ok) {
        // Clear storage now: onSent switches tabs and unmounts this view before the save effect would run.
        saveDrafts(id, {});
        setDrafts({});
        setEditing(null);
        onSent();
      } else setSendErr((await res.json()).error ?? "Couldn't send the comments.");
    } catch {
      setSendErr("Couldn't reach Seamwell.");
    } finally {
      setSending(false);
    }
  }

  const turnIndex = typeof scope === "number" ? turns.findIndex((t) => t.seq === scope) : -1;
  const added = stats.reduce((n, f) => n + f.added, 0);
  const removed = stats.reduce((n, f) => n + f.removed, 0);
  const n = all.length;

  return (
    <div className="diff">
      <div className="diff-bar">
        <span className="muted diff-summary">
          {state === "loading" && "Reading the worktree…"}
          {state === "removed" && "This thread's worktree was removed."}
          {state === "error" && <span className="form-error">{err}</span>}
          {state === "ready" &&
            (files.length ? (
              <>
                {files.length} file{files.length === 1 ? "" : "s"} changed · <span className="add">+{added}</span>{" "}
                <span className="del">−{removed}</span>{" "}
                {typeof scope === "number" ? `in turn ${turnIndex + 1}` : SCOPE_NOTE[scope]}
              </>
            ) : scope === "thread" ? (
              "No changes yet."
            ) : (
              "No changes in this view."
            ))}
        </span>
        <div className="actions">
          <div className="seg" role="tablist" aria-label="Which changes to show">
            {(["thread", "last", "uncommitted"] as const).map((s) => (
              <button
                key={s}
                role="tab"
                aria-selected={scope === s}
                disabled={s === "last" && !turns.length}
                onClick={() => setScope(s)}
              >
                {s === "thread" ? "Whole thread" : s === "last" ? "Last turn" : "Uncommitted"}
              </button>
            ))}
          </div>
          {turns.length > 1 && (
            <select
              className="scope-turn"
              aria-label="Show one turn"
              value={typeof scope === "number" ? String(scope) : ""}
              onChange={(e) => e.target.value && setScope(Number(e.target.value))}
            >
              <option value="">One turn…</option>
              {turns.map((t, i) => (
                <option key={t.seq} value={t.seq}>
                  {`Turn ${i + 1}: ${t.label}`}
                </option>
              ))}
            </select>
          )}
          {sendErr && <span className="form-error">{sendErr}</span>}
          <button className="btn sm" onClick={load}>
            Refresh
          </button>
          {n > 0 && (
            <button
              className="btn sm primary"
              onClick={send}
              disabled={running || sending}
              title={running ? "The agent is working. Wait for it to finish, or stop it." : undefined}
            >
              {sending ? "Sending…" : `Send ${n} comment${n === 1 ? "" : "s"}`}
            </button>
          )}
        </div>
      </div>
      {state === "ready" && files.length > 0 && n === 0 && !readOnly && (
        <p className="diff-tip">Hover a line and click + to comment. Comments go to the agent together as one message.</p>
      )}
      {state === "ready" && readOnly && (
        <p className="diff-tip">An earlier turn&apos;s lines may have moved since, so comments are off here. Pick Whole thread or Last turn to comment.</p>
      )}

      {orphans.length > 0 && (
        <div className="diff-file orphans">
          <div className="orphans-head">
            {orphans.length === 1 ? "1 comment is" : `${orphans.length} comments are`} on lines no longer in the diff. They&apos;ll still be sent.
          </div>
          {orphans.map((c) => (
            <CommentCard key={commentKey(c)} comment={c} label={locationLabel(c)} actions={actions} />
          ))}
        </div>
      )}

      {files.map((f) => (
        <FileBlock
          key={f.path}
          file={f}
          stat={stats.find((s) => s.path === f.path)}
          comments={drafts[f.path]}
          editingKey={editing?.path === f.path ? editing.key : null}
          actions={actions}
          readOnly={readOnly}
        />
      ))}
    </div>
  );
}

const STATUS_BADGE: Record<string, string> = { added: "New", deleted: "Deleted", renamed: "Renamed" };

const FileBlock = memo(function FileBlock({
  file,
  stat,
  comments,
  editingKey,
  actions,
  readOnly,
}: {
  file: PatchFile;
  stat?: DiffFile;
  comments?: Record<string, ReviewComment>;
  editingKey: string | null;
  actions: Actions;
  /** Line numbers here aren't the current file's, so there are no comments. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(file.lines.length < COLLAPSE_AT);
  const count = comments && !readOnly ? Object.keys(comments).length : 0;
  return (
    <details className="diff-file" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="diff-path" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        </span>
        {STATUS_BADGE[file.status] && <span className="badge">{STATUS_BADGE[file.status]}</span>}
        {count > 0 && <span className="badge accent">{count}</span>}
        {stat && (
          <>
            <span className="add">+{stat.added}</span>
            <span className="del">−{stat.removed}</span>
          </>
        )}
      </summary>
      {open && (
        <div className="diff-lines">
          {file.lines.map((l, i) => {
            const a = readOnly ? null : anchorOf(l);
            const key = a ? commentKey({ ...a, path: file.path }) : "";
            return (
              <Line
                key={i}
                line={l}
                path={file.path}
                ckey={key}
                comment={key ? comments?.[key] : undefined}
                editing={key !== "" && key === editingKey}
                actions={actions}
              />
            );
          })}
        </div>
      )}
    </details>
  );
});

const KIND_CLASS: Record<string, string> = { hunk: "l-hunk", add: "l-add", del: "l-del", meta: "l-meta", ctx: "" };

const Line = memo(function Line({
  line,
  path,
  ckey,
  comment,
  editing,
  actions,
}: {
  line: PatchLine;
  path: string;
  ckey: string;
  comment?: ReviewComment;
  editing: boolean;
  actions: Actions;
}) {
  const a = ckey ? anchorOf(line) : null;
  return (
    <>
      <div className={`dl ${KIND_CLASS[line.kind]}${comment || editing ? " has-note" : ""}`}>
        <span className="dl-num">{line.oldLine ?? ""}</span>
        <span className="dl-num">{line.newLine ?? ""}</span>
        <span className="dl-gutter">
          {a && (
            <button
              className="dl-plus"
              aria-label={`Comment on ${path} line ${a.line}${a.side === "old" ? " (deleted)" : ""}`}
              onClick={() => actions.open(path, ckey)}
            >
              <IconPlus size={11} />
            </button>
          )}
        </span>
        <span className="dl-code">{line.raw || " "}</span>
      </div>
      {a && editing && (
        <CommentEditor
          initial={comment?.body ?? ""}
          onCancel={actions.close}
          onSave={(body) =>
            body.trim()
              ? actions.save({ path, side: a.side, line: a.line, quote: line.raw.slice(1), body: body.trim() })
              : comment
                ? actions.remove(path, ckey)
                : actions.close()
          }
        />
      )}
      {comment && !editing && <CommentCard comment={comment} actions={actions} />}
    </>
  );
});

function CommentEditor({ initial, onSave, onCancel }: { initial: string; onSave: (body: string) => void; onCancel: () => void }) {
  // Local state: typing re-renders only this box, never the diff around it.
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <form
      className="note-box"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text);
      }}
    >
      <textarea
        ref={ref}
        rows={3}
        aria-label="Comment for the agent"
        placeholder="Comment for the agent"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSave(text);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="note-actions">
        <span className="hint">{mac ? "⌘" : "Ctrl"}-Return to save · Esc to cancel</span>
        <span className="spacer" />
        <button type="button" className="btn sm plain" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn sm primary" disabled={!text.trim() && !initial}>
          {initial ? "Save" : "Add comment"}
        </button>
      </div>
    </form>
  );
}

function CommentCard({ comment, label, actions }: { comment: ReviewComment; label?: string; actions: Actions }) {
  const key = commentKey(comment);
  return (
    <div className="note-card">
      {label && <div className="note-where">{label}</div>}
      <div className="note-body">{comment.body}</div>
      <div className="note-actions">
        <span className="hint">Draft</span>
        <span className="spacer" />
        {!label && (
          <button className="btn sm plain" onClick={() => actions.open(comment.path, key)}>
            Edit
          </button>
        )}
        <button className="btn sm plain destructive" onClick={() => actions.remove(comment.path, key)}>
          Delete
        </button>
      </div>
    </div>
  );
}
