"use client";

import { useEffect, useRef, useState } from "react";
import { scoreFields } from "@/lib/fuzzy";
import type { ThreadView } from "@/lib/types";
import { IconChevronDown, IconThread } from "./Icons";
import { IconPencil, IconPin } from "./ShellIcons";
import { FIX_LABEL } from "./VerifyBanner";

export interface Section {
  key: string;
  label: string;
  /** Full repository path, for the header's tooltip. */
  title?: string;
  items: ThreadView[];
  /** Repository groups fold; Pinned and Watching don't. */
  collapsible: boolean;
  collapsed: boolean;
}

export const repoName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

/**
 * The sidebar's sections, in order: Pinned, then one per repository (most recently active first),
 * then Watching. With a single repository its threads are just "Threads". `order` is every thread
 * a person can see, top to bottom, which ⌘1–9 and ⌥⌘↑/↓ walk.
 */
export function layout(threads: ThreadView[], filter: string, collapsed: ReadonlySet<string>): { sections: Section[]; order: ThreadView[] } {
  const q = filter.trim();
  const shown = q ? threads.filter((t) => scoreFields(q, [t.title, t.branch, repoName(t.repoPath)]) !== null) : threads;
  const open = shown.filter((t) => !t.archived);
  const pinned = open.filter((t) => t.pinned);
  const rest = open.filter((t) => !t.pinned);
  // Count repositories across all open threads, so filtering doesn't change the shape.
  const repos = new Set(threads.filter((t) => !t.archived).map((t) => t.repoPath));

  const sections: Section[] = [];
  if (pinned.length) sections.push({ key: "pinned", label: "Pinned", items: pinned, collapsible: false, collapsed: false });
  if (repos.size <= 1) {
    sections.push({ key: "threads", label: "Threads", items: rest, collapsible: false, collapsed: false });
  } else {
    const byRepo = new Map<string, ThreadView[]>();
    for (const t of rest) byRepo.set(t.repoPath, [...(byRepo.get(t.repoPath) ?? []), t]);
    const groups = [...byRepo.entries()].sort((a, b) => Math.max(...b[1].map((t) => t.updatedAt)) - Math.max(...a[1].map((t) => t.updatedAt)));
    // Two repos with the same folder name get their parent folder too.
    const names = new Map<string, number>();
    for (const [p] of groups) names.set(repoName(p), (names.get(repoName(p)) ?? 0) + 1);
    for (const [path, items] of groups) {
      const short = repoName(path);
      const label = (names.get(short) ?? 0) > 1 ? path.split("/").filter(Boolean).slice(-2).join("/") : short;
      sections.push({ key: `repo:${path}`, label, title: path, items, collapsible: true, collapsed: !q && collapsed.has(path) });
    }
  }
  const watched = shown.filter((t) => t.archived);
  if (watched.length) sections.push({ key: "watching", label: "Watching", items: watched, collapsible: false, collapsed: false });
  return { sections, order: sections.flatMap((s) => (s.collapsed ? [] : s.items)) };
}

const COLLAPSED_KEY = "seamwell.sidebar.collapsed";

/** Folded repository groups, remembered in this browser. */
export function useCollapsed(): [Set<string>, (repo: string) => void] {
  const [set, setSet] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      if (Array.isArray(v)) setSet(new Set(v.filter((x) => typeof x === "string")));
    } catch {}
  }, []);
  const toggle = (repo: string) =>
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(repo)) next.delete(repo);
      else next.add(repo);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  return [set, toggle];
}

function RenameField({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (title: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(title);
  };
  return (
    <input
      ref={ref}
      type="text"
      className="side-rename"
      aria-label="Thread name"
      value={v}
      maxLength={120}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(v.trim() && v.trim() !== initial ? v.trim() : null);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={() => finish(v.trim() && v.trim() !== initial ? v.trim() : null)}
    />
  );
}

export default function Sidebar({
  sections,
  order,
  view,
  filter,
  setFilter,
  filterRef,
  renaming,
  setRenaming,
  onToggleGroup,
  onGo,
  onPin,
  onRename,
  agentLabel,
  ago,
}: {
  sections: Section[];
  order: ThreadView[];
  view: string | null;
  filter: string;
  setFilter: (v: string) => void;
  filterRef: React.RefObject<HTMLInputElement | null>;
  renaming: string | null;
  setRenaming: (id: string | null) => void;
  onToggleGroup: (repo: string) => void;
  onGo: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onRename: (id: string, title: string) => void;
  agentLabel: (id: string) => string;
  ago: (ts: number) => string;
}) {
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  const numbers = new Map(order.slice(0, 9).map((t, i) => [t.id, i + 1]));

  const item = (t: ThreadView) => {
    const v = t.verify ? FIX_LABEL[t.verify.state] : undefined;
    const state = t.waiting ? "waiting" : t.status === "preparing" ? "preparing" : t.running ? "running" : v ? v.dot : t.status;
    const n = numbers.get(t.id);
    return (
      <div key={t.id} className={`side-row ${t.id === view ? "on" : ""}`}>
        {renaming === t.id ? (
          <div className="side-item on editing">
            <span className="ic">
              <IconThread />
            </span>
            <RenameField
              initial={t.title}
              onDone={(title) => {
                setRenaming(null);
                if (title) onRename(t.id, title);
              }}
            />
          </div>
        ) : (
          <button
            className={`side-item ${t.id === view ? "on" : ""}`}
            onClick={() => onGo(t.id)}
            onDoubleClick={() => !t.archived && setRenaming(t.id)}
            title={t.title}
            aria-current={t.id === view ? "page" : undefined}
            aria-keyshortcuts={n ? `Meta+${n} Control+${n}` : undefined}
          >
            <span className="ic">{t.pinned ? <IconPin size={14} filled /> : <IconThread />}</span>
            <span className="t">{t.title}</span>
            <span className="s">
              <span className={`dot ${state}`} />
              {t.waiting ? "Needs you" : t.status === "preparing" ? "Setting up" : v && !t.running ? v.label : agentLabel(t.agent)}
              <span style={{ marginLeft: "auto" }}>{ago(t.updatedAt)}</span>
            </span>
          </button>
        )}
        {renaming !== t.id && !t.archived && (
          <span className="side-acts">
            <button className="icon-btn sm" aria-label={`Rename ${t.title}`} title="Rename (F2)" onClick={() => setRenaming(t.id)}>
              <IconPencil size={12} />
            </button>
            <button
              className={`icon-btn sm ${t.pinned ? "pinned" : ""}`}
              aria-label={t.pinned ? `Unpin ${t.title}` : `Pin ${t.title}`}
              aria-pressed={!!t.pinned}
              title={t.pinned ? "Unpin" : "Pin to the top"}
              onClick={() => onPin(t.id, !t.pinned)}
            >
              <IconPin size={12} filled={t.pinned} />
            </button>
          </span>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="side-filter">
        <input
          ref={filterRef}
          type="search"
          placeholder="Filter threads"
          aria-label="Filter threads"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && filter) {
              e.preventDefault();
              e.stopPropagation();
              setFilter("");
            } else if (e.key === "Escape") e.currentTarget.blur();
            else if (e.key === "Enter" && order[0]) onGo(order[0].id);
          }}
        />
      </div>
      <nav className="side-list grow" aria-label="Threads">
        {total === 0 && <p className="side-empty">{filter ? "No threads match" : "No threads yet"}</p>}
        {sections.map((s) =>
          s.items.length === 0 ? null : s.collapsible ? (
            <div key={s.key} className="side-section">
              <button className="side-label side-group" aria-expanded={!s.collapsed} title={s.title} onClick={() => onToggleGroup(s.title!)}>
                <span className={`chev-flip ${s.collapsed ? "" : "open"}`}>
                  <IconChevronDown size={11} />
                </span>
                <span className="side-group-name">{s.label}</span>
                <span className="side-count">{s.items.length}</span>
              </button>
              {!s.collapsed && s.items.map(item)}
            </div>
          ) : (
            <div key={s.key} className="side-section">
              <div className="side-label">{s.label}</div>
              {s.items.map(item)}
            </div>
          ),
        )}
      </nav>
    </>
  );
}
