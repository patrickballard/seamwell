"use client";

import { useEffect, useRef } from "react";
import type { CommandId } from "@/lib/shortcuts";

/**
 * How the app shell hands a command to the component that owns it. The shell (keyboard and
 * palette) dispatches a `seamwell:command` DOM event; a component that handles the command calls
 * `preventDefault()` on it. If nobody does, the shell falls back to doing it itself where it can.
 *
 *   useCommand("thread.toggleChanges", () => setTab((t) => (t === "activity" ? "changes" : "activity")));
 *
 * Without React: window.addEventListener("seamwell:command", (e) => { if (e.detail.id === "board.refresh") { e.preventDefault(); load(true); } });
 */
export const COMMAND_EVENT = "seamwell:command";

export interface CommandDetail {
  id: CommandId;
  /** The open thread, for thread and approval commands. */
  threadId?: string;
  /** Approval commands: the approval's id (its callId). */
  approvalId?: string;
  /** thread.jump: 1–9. */
  index?: number;
}

/** Returns true if a component handled it. */
export function dispatchCommand(detail: CommandDetail): boolean {
  const e = new CustomEvent<CommandDetail>(COMMAND_EVENT, { detail, cancelable: true });
  return !window.dispatchEvent(e);
}

/**
 * Handles one command while mounted. Return `false` from the handler to leave it to the shell's
 * fallback (for example when the command is for a different thread).
 */
export function useCommand(id: CommandId, handler: (detail: CommandDetail) => boolean | void, enabled = true) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<CommandDetail>).detail;
      if (d?.id !== id) return;
      if (ref.current(d) !== false) e.preventDefault();
    };
    window.addEventListener(COMMAND_EVENT, on);
    return () => window.removeEventListener(COMMAND_EVENT, on);
  }, [id, enabled]);
}
