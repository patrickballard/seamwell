"use client";

import { useEffect, useRef, useState } from "react";
import { ACCEPT, IMAGE_TYPES, MAX_IMAGES, checkBatch, checkFile } from "@/lib/attachment-rules";
import type { Attachment } from "@/lib/types";
import "./runtime.css";

/** An image picked in a composer: uploading, ready (stored on the server), or refused. */
export interface Pending {
  key: string;
  name: string;
  size: number;
  /** A local object URL, for the thumbnail before sending. */
  preview: string;
  status: "uploading" | "ready" | "error";
  att?: Attachment;
  error?: string;
}

let seq = 0;

/**
 * Images attached to a message before it's sent. Each is checked here, then uploaded right away
 * (`/api/attachments`) so sending is quick; the server checks it again by its bytes.
 */
export function useAttachments() {
  const [items, setItems] = useState<Pending[]>([]);
  const [error, setError] = useState("");
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(
    () => () => {
      for (const i of itemsRef.current) URL.revokeObjectURL(i.preview);
    },
    [],
  );

  function add(files: File[]) {
    setError("");
    const kept = itemsRef.current.filter((i) => i.status !== "error");
    for (const f of files) {
      const problem = checkFile(f) ?? checkBatch([...kept, f]);
      if (problem) {
        setError(problem);
        continue;
      }
      const item: Pending = { key: `a${++seq}`, name: f.name || "Pasted image", size: f.size, preview: URL.createObjectURL(f), status: "uploading" };
      kept.push(item);
      setItems((prev) => [...prev, item]);
      void upload(item, f);
    }
  }

  async function upload(item: Pending, f: File) {
    const form = new FormData();
    form.append("file", f, item.name);
    try {
      const res = await fetch("/api/attachments", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't attach that image.");
      setItems((prev) => prev.map((i) => (i.key === item.key ? { ...i, status: "ready", att: data as Attachment } : i)));
    } catch (e) {
      setItems((prev) => prev.map((i) => (i.key === item.key ? { ...i, status: "error", error: e instanceof Error ? e.message : String(e) } : i)));
    }
  }

  function remove(key: string) {
    setItems((prev) => {
      const gone = prev.find((i) => i.key === key);
      if (gone) URL.revokeObjectURL(gone.preview);
      return prev.filter((i) => i.key !== key);
    });
    setError("");
  }

  function clear() {
    for (const i of itemsRef.current) URL.revokeObjectURL(i.preview);
    setItems([]);
    setError("");
  }

  const ready = items.filter((i) => i.status === "ready" && i.att).map((i) => i.att!);
  const uploading = items.some((i) => i.status === "uploading");
  const failed = items.some((i) => i.status === "error");
  return { items, ready, uploading, failed, error, add, remove, clear, full: items.length >= MAX_IMAGES };
}

export type AttachmentState = ReturnType<typeof useAttachments>;

/** Image files from a paste or drop. */
export function filesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  return [...data.files].filter((f) => f.type.startsWith("image/"));
}

/** Props that let a text box or form take pasted and dropped images. */
export function dropTarget(a: AttachmentState, setOver?: (v: boolean) => void) {
  return {
    onPaste: (e: React.ClipboardEvent) => {
      const files = filesFrom(e.clipboardData);
      if (files.length) {
        e.preventDefault();
        a.add(files);
      }
    },
    onDragOver: (e: React.DragEvent) => {
      if ([...e.dataTransfer.types].includes("Files")) {
        e.preventDefault();
        setOver?.(true);
      }
    },
    onDragLeave: () => setOver?.(false),
    onDrop: (e: React.DragEvent) => {
      setOver?.(false);
      const files = filesFrom(e.dataTransfer);
      if (files.length) {
        e.preventDefault();
        a.add(files);
      }
    },
  };
}

export function IconImage({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="14" height="12" rx="2.5" />
      <circle cx="7.5" cy="8.5" r="1.3" />
      <path d="M3.5 14.5l4-4 3 3 2-2 4 3.5" />
    </svg>
  );
}

/** A button that opens the file picker for images. */
export function AttachButton({ a, compact }: { a: AttachmentState; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          a.add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      {compact ? (
        <button type="button" className="tool-btn" aria-label="Attach images" title="Attach images (or paste or drop them)" disabled={a.full} onClick={() => input.current?.click()}>
          <IconImage size={15} />
        </button>
      ) : (
        <button type="button" className="btn sm" disabled={a.full} onClick={() => input.current?.click()}>
          <IconImage size={13} /> Attach images
        </button>
      )}
    </>
  );
}

function kb(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Thumbnails of the images waiting to be sent, each with a remove button. */
export function AttachmentTray({ a }: { a: AttachmentState }) {
  if (!a.items.length && !a.error) return null;
  return (
    <div className="attach-tray">
      {a.items.map((i) => (
        <figure key={i.key} className={`thumb ${i.status}`} title={i.error ?? `${i.name} · ${kb(i.size)}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={i.preview} alt={i.name} />
          {i.status === "uploading" && <span className="thumb-state">Uploading</span>}
          {i.status === "error" && <span className="thumb-state">Not attached</span>}
          <button type="button" className="thumb-x" aria-label={`Remove ${i.name}`} onClick={() => a.remove(i.key)}>
            ×
          </button>
        </figure>
      ))}
      {(a.error || a.failed) && <span className="form-error attach-err">{a.error || a.items.find((i) => i.error)?.error}</span>}
    </div>
  );
}

/** Images sent with a message, as shown in the thread. Each opens full size in a new tab. */
export function Thumbs({ threadId, attachments }: { threadId: string; attachments?: Attachment[] }) {
  if (!attachments?.length) return null;
  return (
    <div className="sent-thumbs">
      {attachments.map((a) => {
        const src = `/api/threads/${threadId}/attachments/${a.id}.${IMAGE_TYPES[a.type]}`;
        return (
          <a key={a.id} href={src} target="_blank" rel="noreferrer" title={`${a.name} · ${kb(a.size)}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={a.name} loading="lazy" />
          </a>
        );
      })}
    </div>
  );
}
