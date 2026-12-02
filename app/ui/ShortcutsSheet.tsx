"use client";

import { useSyncExternalStore } from "react";
import { formatBinding, isMac, keyCaps, SHORTCUTS, type Group } from "@/lib/shortcuts";
import Sheet from "./Sheet";

/** Whether this is a Mac, read once on the client. The server renders Mac glyphs. */
export function useMac(): boolean {
  return useSyncExternalStore(
    () => () => {},
    isMac,
    () => true,
  );
}

/** A binding as key caps: ⌘ K, or Ctrl + K. */
export function Keys({ binding, mac }: { binding: string; mac: boolean }) {
  const caps = keyCaps(binding, mac);
  return (
    <span className="keys" aria-label={formatBinding(binding, mac)}>
      {caps.map((c, i) => (
        <kbd key={i} aria-hidden="true">
          {c}
        </kbd>
      ))}
    </span>
  );
}

const GROUPS: Group[] = ["General", "Go to", "Thread", "Approvals", "Board"];

const WHERE: Record<string, string> = {
  thread: "In a thread",
  board: "On the board",
  approval: "With an approval card focused",
  field: "In a message box",
  sheet: "",
  global: "",
};

export default function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const mac = useMac();
  return (
    <Sheet title="Keyboard shortcuts" subtitle={`Everything else is in the command palette, ${formatBinding("mod+k", mac)}.`} wide onClose={onClose}>
      <div className="shortcut-cols">
        {GROUPS.map((g) => (
          <section key={g} aria-labelledby={`sc-${g}`}>
            <h3 id={`sc-${g}`} className="shortcut-group">
              {g}
            </h3>
            <dl className="shortcut-list">
              {SHORTCUTS.filter((s) => s.group === g && s.keys.length).map((s) => (
                <div key={s.id} className="shortcut-row">
                  <dt>
                    {s.label}
                    {WHERE[s.scope] && <small>{WHERE[s.scope]}</small>}
                  </dt>
                  <dd>
                    {(s.display ? [s.display] : s.keys).map((b, i) => (
                      <span key={b} className="shortcut-alt">
                        {i > 0 && <span className="muted"> or </span>}
                        <Keys binding={b} mac={mac} />
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        Single-key shortcuts don&apos;t fire while you&apos;re typing. {mac ? "⌘N" : "Ctrl+N"} opens a browser window, so New thread is{" "}
        {formatBinding("mod+alt+n", mac)}.
      </p>
    </Sheet>
  );
}
