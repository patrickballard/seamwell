"use client";

import { useEffect, useState } from "react";
import { NOTIFY_EVENTS, type NotifyEvents, type NotifySettingsView } from "@/lib/notify-types";
import { formatBinding } from "@/lib/shortcuts";
import Sheet from "./Sheet";
import { IconKeyboard } from "./ShellIcons";
import { useMac } from "./ShortcutsSheet";

/** Settings that aren't about the board: notifications to Slack or a webhook, and a way to the shortcuts. */
export default function SettingsSheet({ onClose, onShortcuts }: { onClose: () => void; onShortcuts: () => void }) {
  const mac = useMac();
  const [view, setView] = useState<NotifySettingsView | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<NotifyEvents | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test" | "remove">("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [loadErr, setLoadErr] = useState("");

  const apply = (v: NotifySettingsView) => {
    setView(v);
    setUrl(v.url);
    setEvents(v.events);
  };

  useEffect(() => {
    fetch("/api/notifications")
      .then(async (r) => {
        if (!r.ok) throw new Error();
        apply(await r.json());
      })
      .catch(() => setLoadErr("Couldn't load the settings. Is the Seamwell server running?"));
  }, []);

  async function call(kind: "save" | "test" | "remove") {
    setBusy(kind);
    setMsg(null);
    try {
      const res =
        kind === "test"
          ? await fetch("/api/notifications/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) })
          : kind === "remove"
            ? await fetch("/api/notifications", { method: "DELETE" })
            : await fetch("/api/notifications", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, events }) });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ tone: "bad", text: data.error ?? "That didn't work." });
        return;
      }
      if (kind === "test") setMsg({ tone: "ok", text: "Sent. Check the channel." });
      else {
        apply(data);
        setMsg({ tone: "ok", text: kind === "remove" ? "Removed. Nothing will be sent." : data.configured ? "Saved." : "Saved. Add a URL to start sending." });
      }
    } catch {
      setMsg({ tone: "bad", text: "Couldn't reach the Seamwell server." });
    } finally {
      setBusy("");
    }
  }

  const changed = !!view && (url !== view.url || JSON.stringify(events) !== JSON.stringify(view.events));
  const since = (ts: number) => {
    const m = Math.round((Date.now() - ts) / 60_000);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  };

  return (
    <Sheet
      title="Settings"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void call("save");
      }}
      footer={
        <>
          <button type="button" className="btn plain" onClick={onShortcuts}>
            <IconKeyboard size={14} /> Keyboard shortcuts <span className="muted">{formatBinding("mod+/", mac)}</span>
          </button>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button type="submit" className="btn primary" disabled={!view || busy !== "" || !changed}>
            {busy === "save" ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <section className="settings-section" aria-labelledby="notify-h">
        <h3 id="notify-h">Notifications</h3>
        <p className="hint" style={{ margin: 0, fontSize: 12.5 }}>
          Seamwell can post to Slack or any webhook when something needs you, even with this tab closed. Messages carry a title, the tools
          involved, the impact and a link back here. Never tokens, code, logs or stack traces.
        </p>
        {loadErr && <p className="form-error">{loadErr}</p>}
        <div className="field">
          <label htmlFor="notify-url">Slack or webhook URL</label>
          <input
            id="notify-url"
            type="password"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://hooks.slack.com/services/…"
            value={url}
            disabled={!view}
            onChange={(e) => setUrl(e.target.value)}
            onFocus={(e) => e.target.value.startsWith("••••") && e.target.select()}
          />
          <span className="hint">
            A Slack incoming-webhook URL gets formatted messages. Any other HTTPS URL gets JSON. It&apos;s stored in {view?.storage ?? "your keychain"}{" "}
            and never shown again in full.
            {view?.configured && url === view.url && (view.kind === "slack" ? " Sending to Slack." : " Sending to a webhook.")}
          </span>
        </div>
        <fieldset className="field">
          <legend className="field-label">Send a message when</legend>
          {NOTIFY_EVENTS.map((ev) => (
            <label key={ev.id} className="check-row">
              <input
                type="checkbox"
                checked={!!events?.[ev.id]}
                disabled={!events}
                onChange={(e) => setEvents((x) => (x ? { ...x, [ev.id]: e.target.checked } : x))}
              />
              <span>
                {ev.label}
                <small>{ev.hint}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="hint" style={{ margin: 0 }}>
          At most one message per problem or thread every 30 minutes, so a flapping board stays quiet.
        </p>
        {msg && (
          <p className={msg.tone === "bad" ? "form-error" : "form-ok"} role="status">
            {msg.text}
          </p>
        )}
        {view?.lastError && !msg && <p className="form-error">The last message didn&apos;t go through. {view.lastError}</p>}
        {view?.lastSentAt && !msg && !view.lastError && <p className="hint">Last message sent {since(view.lastSentAt)}.</p>}
        <div className="settings-actions">
          <button type="button" className="btn" disabled={!url || busy !== ""} onClick={() => call("test")}>
            {busy === "test" ? "Sending…" : "Send test"}
          </button>
          {view?.configured && (
            <button type="button" className="btn plain" style={{ color: "var(--red)" }} disabled={busy !== ""} onClick={() => call("remove")}>
              Remove URL
            </button>
          )}
        </div>
      </section>
    </Sheet>
  );
}
