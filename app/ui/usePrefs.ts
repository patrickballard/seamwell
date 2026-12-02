"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Prefs } from "@/lib/prefs-types";

/**
 * Preferences live on the server (~/.seamwell/prefs.json). One copy is kept here for every
 * component, and changes are applied optimistically, then saved.
 */
let current: Prefs | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let loading: Promise<void> | null = null;

function load() {
  loading ??= fetch("/api/prefs")
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((p: Prefs) => {
      current = p;
      emit();
    });
  return loading;
}

/** Loads the saved preferences again, after the server changed them (connecting a tool adds it to the stack). */
export function reloadPrefs() {
  loading = null;
  return load();
}

export async function updatePrefs(patch: Prefs) {
  current = { ...(current ?? {}), ...patch };
  emit();
  try {
    const r = await fetch("/api/prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (r.ok) {
      current = await r.json();
      emit();
    }
  } catch {
    // Offline: keep the local change; the sidebar already says the server is unreachable.
  }
}

/** `null` until loaded. */
export function usePrefs(): Prefs | null {
  useEffect(() => {
    load();
  }, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}

/** Puts accent and density on <html>, where the stylesheet picks them up. */
export function useAppearance(p: Prefs | null) {
  useEffect(() => {
    const el = document.documentElement;
    if (p?.accent && p.accent !== "blue") el.dataset.accent = p.accent;
    else delete el.dataset.accent;
    if (p?.density === "compact") el.dataset.density = "compact";
    else delete el.dataset.density;
  }, [p?.accent, p?.density]);
}
