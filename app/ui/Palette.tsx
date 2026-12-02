"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { InboxItem } from "@/lib/board/types";
import { rank } from "@/lib/fuzzy";
import type { SearchHit } from "@/lib/search";
import { hint, SHORTCUTS, type CommandId } from "@/lib/shortcuts";
import type { ThreadView } from "@/lib/types";
import { IconBoard, IconThread, IconWrench, ToneGlyph } from "./Icons";
import { SERVICE_NAME } from "./ServiceChip";
import { IconReturn, IconSearch } from "./ShellIcons";
import { useMac } from "./ShortcutsSheet";

type Kind = "recent" | "thread" | "action" | "inbox" | "message";

interface Item {
  key: string;
  kind: Exclude<Kind, "recent">;
  label: string;
  sub?: string;
  /** Extra words that match but aren't shown. */
  also?: string[];
  keys?: string;
  icon: React.ReactNode;
  run: () => void;
}

const KIND_LABEL: Record<Kind, string> = { recent: "Recent", thread: "Threads", action: "Actions", inbox: "Inbox", message: "In messages" };
const RECENT_KEY = "seamwell.palette.recent";
const MAX_RECENT = 8;

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function saveRecent(key: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...loadRecent().filter((k) => k !== key)].slice(0, MAX_RECENT)));
  } catch {}
}

const repoName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

export interface PaletteProps {
  threads: ThreadView[];
  /** The open thread, if any. */
  current: ThreadView | undefined;
  /** Inbox items, once loaded. */
  inbox: InboxItem[] | null;
  agentLabel: (id: string) => string;
  onClose: () => void;
  onCommand: (id: CommandId) => void;
  onOpenThread: (id: string) => void;
  onFix: (item: InboxItem) => void;
}

/** Actions that make sense right now: thread actions only with a thread open, Stop only while it runs. */
function available(id: CommandId, t: ThreadView | undefined): boolean {
  switch (id) {
    case "thread.toggleChanges":
    case "thread.rename":
    case "thread.pin":
      return !!t;
    case "thread.stop":
      return !!t?.running;
    case "thread.archive":
      return !!t && !t.archived && !t.running;
    default:
      return true;
  }
}

function actionLabel(id: CommandId, label: string, t: ThreadView | undefined) {
  if (id === "thread.pin") return t?.pinned ? "Unpin this thread" : "Pin this thread";
  if (id === "go.board" || id === "go.usage") return `Go to ${label}`;
  return label;
}

export default function Palette({ threads, current, inbox, agentLabel, onClose, onCommand, onOpenThread, onFix }: PaletteProps) {
  const mac = useMac();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [recent] = useState(loadRecent);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();

  // Back to wherever focus was when the palette closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => {
      if (before && document.contains(before)) before.focus();
    };
  }, []);

  // Message text is searched on the server, a moment after typing stops.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    setSearching(true);
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}&limit=12`, { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : { hits: [] }))
        .then((d: { hits: SearchHit[] }) => setHits(d.hits))
        .catch(() => {})
        .finally(() => !ac.signal.aborted && setSearching(false));
    }, 140);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [query]);

  const done = (key: string, fn: () => void) => () => {
    saveRecent(key);
    onClose();
    fn();
  };

  const threadItems: Item[] = useMemo(
    () =>
      threads.map((t) => ({
        key: `thread:${t.id}`,
        kind: "thread",
        label: t.title,
        sub: `${repoName(t.repoPath)} · ${t.waiting ? "Needs you" : t.running ? "Working" : agentLabel(t.agent)}`,
        also: [t.branch, repoName(t.repoPath), t.pr ? `#${t.pr.number}` : undefined].filter((x): x is string => !!x),
        icon: <IconThread size={15} />,
        run: done(`thread:${t.id}`, () => onOpenThread(t.id)),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threads],
  );

  const actionItems: Item[] = SHORTCUTS.filter((s) => s.palette !== false && available(s.id, current)).map((s) => ({
    key: `action:${s.id}`,
    kind: "action",
    label: actionLabel(s.id, s.label, current),
    also: s.aliases,
    keys: hint(s.id, mac),
    icon: s.id === "go.board" ? <IconBoard size={15} /> : s.id === "board.fixTop" ? <IconWrench size={15} /> : <IconReturn size={15} />,
    run: done(`action:${s.id}`, () => onCommand(s.id)),
  }));

  const inboxItems: Item[] = (inbox ?? [])
    .filter((i) => (i.tone === "bad" || i.tone === "warn") && (!i.fix || i.fix.state === "still"))
    .map((i) => ({
      key: `inbox:${i.service}:${i.id}`,
      kind: "inbox",
      label: `${i.fix ? "Continue fix" : "Fix"}: ${i.title}`,
      sub: [SERVICE_NAME[i.service], i.impact?.reason].filter(Boolean).join(" · "),
      also: [SERVICE_NAME[i.service]],
      icon: <ToneGlyph tone={i.tone} />,
      run: done(`inbox:${i.service}:${i.id}`, () => onFix(i)),
    }));

  const all = [...threadItems, ...actionItems, ...inboxItems];
  const q = query.trim();

  let rows: { group: Kind; item: Item }[];
  if (!q) {
    const byKey = new Map(all.map((i) => [i.key, i]));
    const rec = recent.map((k) => byKey.get(k)).filter((i): i is Item => !!i).slice(0, 5);
    const shown = new Set(rec.map((i) => i.key));
    rows = [
      ...rec.map((item) => ({ group: "recent" as const, item })),
      ...threadItems.filter((i) => !shown.has(i.key)).slice(0, 9).map((item) => ({ group: "thread" as const, item })),
      ...actionItems.filter((i) => !shown.has(i.key)).map((item) => ({ group: "action" as const, item })),
      ...inboxItems.filter((i) => !shown.has(i.key)).slice(0, 6).map((item) => ({ group: "inbox" as const, item })),
    ];
  } else {
    const boost = (i: Item) => {
      const r = recent.indexOf(i.key);
      return r < 0 ? 0 : (MAX_RECENT - r) * 3;
    };
    const ranked = rank(q, all, (i) => [i.label, ...(i.also ?? []), i.sub], boost).slice(0, 30);
    const have = new Set(ranked.filter((i) => i.kind === "thread").map((i) => i.key));
    // The server finds what the list can't: message text, and archived threads.
    const extra: Item[] = hits
      .filter((h) => !have.has(`thread:${h.threadId}`))
      .map((h) => ({
        key: `thread:${h.threadId}`,
        kind: "message",
        label: h.title,
        sub:
          h.field === "message"
            ? `${h.from === "you" ? "You" : "Agent"}: ${h.snippet ?? ""}`
            : h.field === "pr"
              ? `Pull request · ${h.branch}`
              : `${h.branch}${h.archived ? " · archived" : ""}`,
        icon: <IconSearch size={15} />,
        run: done(`thread:${h.threadId}`, () => onOpenThread(h.threadId)),
      }));
    rows = [...ranked.map((item) => ({ group: item.kind, item })), ...extra.map((item) => ({ group: "message" as const, item }))];
  }

  const count = rows.length;
  const sel = count ? Math.min(active, count - 1) : -1;
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  function onKeyDown(e: React.KeyboardEvent) {
    const move = (to: number) => {
      e.preventDefault();
      if (count) setActive(((to % count) + count) % count);
    };
    switch (e.key) {
      case "ArrowDown":
        return move(sel + 1);
      case "ArrowUp":
        return move(sel - 1);
      case "PageDown":
        return move(Math.min(count - 1, sel + 8));
      case "PageUp":
        return move(Math.max(0, sel - 8));
      case "Enter":
        e.preventDefault();
        if (!e.nativeEvent.isComposing && sel >= 0) rows[sel].item.run();
        return;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      case "Tab":
        // The input is the only stop: keep focus inside the palette.
        e.preventDefault();
        input.current?.focus();
        return;
    }
  }

  const optId = (i: number) => `${id}-opt-${i}`;
  // Consecutive rows of one kind form a labelled group.
  const groups: { kind: Kind; rows: { item: Item; i: number }[] }[] = [];
  rows.forEach(({ group, item }, i) => {
    const last = groups[groups.length - 1];
    if (last && last.kind === group) last.rows.push({ item, i });
    else groups.push({ kind: group, rows: [{ item, i }] });
  });

  return (
    <div className="sheet-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKeyDown}>
        <div className="palette-field">
          <IconSearch size={16} />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={sel >= 0 ? optId(sel) : undefined}
            aria-label="Search threads, actions and the inbox"
            placeholder="Search threads, messages and actions"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searching && <span className="spin palette-spin" aria-hidden="true" />}
        </div>
        <div ref={list} id={`${id}-list`} className="palette-list" role="listbox" aria-label="Results">
          {count === 0 && <p className="palette-empty">{searching ? "Searching…" : `Nothing matches “${q}”.`}</p>}
          {groups.map((g, gi) => (
            <div key={`${g.kind}-${gi}`} role="group" aria-labelledby={`${id}-g${gi}`}>
              <div id={`${id}-g${gi}`} className="palette-group">
                {KIND_LABEL[g.kind]}
              </div>
              {g.rows.map(({ item, i }) => (
                <div
                  key={item.key}
                  id={optId(i)}
                  data-index={i}
                  role="option"
                  aria-selected={i === sel}
                  className={`palette-item ${i === sel ? "on" : ""}`}
                  onMouseMove={() => i !== sel && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => item.run()}
                >
                  <span className="palette-ic">{item.icon}</span>
                  <span className="palette-text">
                    <span className="palette-label">{item.label}</span>
                    {item.sub && <span className="palette-sub">{item.sub}</span>}
                  </span>
                  {item.keys && <span className="palette-keys">{item.keys}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="palette-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>↩</kbd> to open
          </span>
          <span>
            <kbd>esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  );
}
