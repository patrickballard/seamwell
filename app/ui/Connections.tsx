"use client";

import { useEffect, useRef, useState } from "react";
import type { ConnectionView, ServiceId } from "@/lib/board/types";
import { ServiceChip } from "./ServiceChip";

export default function Connections({
  initial,
  onClose,
  onChanged,
}: {
  initial?: ServiceId;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [list, setList] = useState<ConnectionView[]>([]);
  const [demo, setDemo] = useState(false);
  const [active, setActive] = useState<ServiceId | undefined>(initial);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    fetch("/api/connections")
      .then((r) => r.json())
      .then((d: { demo: boolean; connections: ConnectionView[] }) => {
        setList(d.connections);
        setDemo(d.demo);
        setActive((a) => a ?? d.connections.find((c) => !c.configured)?.id ?? d.connections[0]?.id);
      });
  }, []);

  const current = list.find((c) => c.id === active);
  const loaded = list.length > 0;
  // Reset the form when switching service, not when the list updates after a save.
  useEffect(() => {
    const c = list.find((x) => x.id === active);
    if (c) setValues(c.values);
    setMsg(null);
    setConfirmRemove(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, loaded]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function replace(c: ConnectionView) {
    setList((l) => l.map((x) => (x.id === c.id ? c : x)));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/connections/${current.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    });
    const data = await res.json();
    setBusy(false);
    if (!res.ok) {
      setMsg({ tone: "bad", text: data.error ?? "Couldn't connect." });
      return;
    }
    replace(data.connection);
    setValues(data.connection.values);
    setMsg({ tone: "ok", text: `Connected. ${data.snapshot.metrics.length} metrics and ${data.snapshot.items.length} inbox items.` });
    onChanged();
  }

  async function remove() {
    if (!current) return;
    const res = await fetch(`/api/connections/${current.id}`, { method: "DELETE" });
    const data = await res.json();
    if (res.ok) {
      replace(data.connection);
      setValues(data.connection.values);
      setMsg({ tone: "ok", text: "Disconnected. The saved token was deleted." });
      onChanged();
    } else setMsg({ tone: "bad", text: data.error });
    setConfirmRemove(false);
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" role="dialog" aria-labelledby="conn-h">
        <div className="head-row">
          <h2 id="conn-h">Connections</h2>
          <button className="btn small" onClick={onClose}>
            Close
          </button>
        </div>
        {demo && (
          <p className="notice">
            Demo mode: every service shows sample data. Run <span className="mono">npm run dev</span> to connect real accounts.
          </p>
        )}
        <div className="conn">
          <nav className="conn-list" aria-label="Services">
            {list.map((c) => (
              <button key={c.id} className={`item ${c.id === active ? "on" : ""}`} onClick={() => setActive(c.id)}>
                <span className="m" style={{ color: "var(--fg)", fontSize: 14 }}>
                  <ServiceChip id={c.id} />
                  {c.label}
                </span>
                <span className="m">
                  <span className={`dot ${c.configured || demo ? "idle" : ""}`} />
                  {demo ? "Demo data" : c.configured ? "Connected" : "Not connected"}
                </span>
              </button>
            ))}
          </nav>

          {current && (
            <form className="conn-form" onSubmit={save}>
              <p className="muted" style={{ margin: 0 }}>
                {current.setup}{" "}
                <a href={current.docsUrl} target="_blank" rel="noreferrer">
                  Create one ↗
                </a>
              </p>
              {current.fields.map((f) => (
                <div className="field" key={f.key}>
                  <label htmlFor={`f-${current.id}-${f.key}`}>
                    {f.label}
                    {f.optional && <span className="muted" style={{ fontWeight: 400 }}> · optional</span>}
                  </label>
                  <input
                    id={`f-${current.id}-${f.key}`}
                    type={f.secret ? "password" : "text"}
                    className="mono"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.placeholder ?? f.default}
                    value={values[f.key] ?? ""}
                    disabled={demo}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                    onFocus={(e) => f.secret && e.target.value.startsWith("••••") && e.target.select()}
                  />
                  {f.help && <span className="muted" style={{ fontSize: 12 }}>{f.help}</span>}
                </div>
              ))}
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                Tokens are saved on this computer only, readable by your user account alone, and never sent back to the browser.
              </p>
              {msg && <p className={msg.tone === "bad" ? "form-error" : "form-ok"}>{msg.text}</p>}
              <div className="actions" style={{ justifyContent: "space-between" }}>
                <span>
                  {current.configured &&
                    !demo &&
                    (confirmRemove ? (
                      <span className="actions">
                        <button type="button" className="btn small danger" onClick={remove}>
                          Disconnect {current.label}
                        </button>
                        <button type="button" className="btn small" onClick={() => setConfirmRemove(false)}>
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="btn small" onClick={() => setConfirmRemove(true)}>
                        Disconnect…
                      </button>
                    ))}
                </span>
                <button type="submit" className="btn primary" disabled={busy || demo}>
                  {busy ? "Testing…" : current.configured ? "Test and save" : "Connect"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
