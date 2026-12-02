"use client";

import { useEffect, useState } from "react";
import type { ConnectionView, ServiceId } from "@/lib/board/types";
import { BETA_NOTE, TOOL } from "@/lib/board/catalog";
import { IconExternal } from "./Icons";
import Inspect from "./Inspect";
import GitHubSignIn from "./SignIn";
import { ServiceChip } from "./ServiceChip";
import Sheet from "./Sheet";
import { usePrefs } from "./usePrefs";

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
  const [storage, setStorage] = useState("");
  const [active, setActive] = useState<ServiceId | undefined>(initial);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saves, setSaves] = useState(0);
  const [signin, setSignin] = useState<ServiceId[]>([]);

  useEffect(() => {
    fetch("/api/connections")
      .then((r) => r.json())
      .then((d: { demo: boolean; storage: string; signin?: ServiceId[]; connections: ConnectionView[] }) => {
        setList(d.connections);
        setSignin(d.signin ?? []);
        setStorage(d.storage);
        setDemo(d.demo);
        setActive((a) => a ?? d.connections.find((c) => !c.configured)?.id ?? d.connections[0]?.id);
      });
  }, []);

  // Tools on the board come first, in board order; the rest of the catalogue follows.
  const stack = usePrefs()?.stack;
  const onBoard = stack ? stack.flatMap((id) => list.filter((c) => c.id === id)) : list.filter((c) => c.configured);
  const groups = [
    { label: "On your board", items: onBoard },
    { label: "More tools", items: list.filter((c) => !onBoard.includes(c)) },
  ];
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
    setSaves((n) => n + 1);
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
    <Sheet title="Connections" subtitle="Read-only tokens for the board. They stay on this Mac." wide onClose={onClose}>
      {demo && (
        <p className="notice">
          Demo mode shows sample data for every service. Run <span className="mono">npm run dev</span> to connect real accounts.
        </p>
      )}
      <div className="conn">
        <nav className="conn-list" aria-label="Services">
          {groups.map(
            (g) =>
              g.items.length > 0 && (
                <div key={g.label} className="conn-group">
                  {groups.every((x) => x.items.length > 0) && <div className="side-label">{g.label}</div>}
                  {g.items.map((c) => (
                    <button key={c.id} className={`side-item ${c.id === active ? "on" : ""}`} onClick={() => setActive(c.id)}>
                      <ServiceChip id={c.id} />
                      <span className="t">{c.label}</span>
                      <span className="s">
                        <span className={`dot ${c.configured || demo ? "ok" : ""}`} />
                        {demo ? "Demo data" : c.configured ? "Connected" : "Not connected"}
                      </span>
                    </button>
                  ))}
                </div>
              ),
          )}
        </nav>

        {current && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18, minWidth: 0 }}>
          <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
            {!TOOL[current.id]?.verified && (
              <p className="beta-note">
                <span className="pill beta">Beta</span>
                <span>{BETA_NOTE}</span>
              </p>
            )}
            {current.id === "github" && signin.includes("github") && !demo && (
              <GitHubSignIn
                connection={current}
                onSaved={(c, snap) => {
                  replace(c);
                  setValues(c.values);
                  setSaves((n) => n + 1);
                  setMsg({ tone: "ok", text: `Connected. ${snap.metrics.length} metrics and ${snap.items.length} inbox items.` });
                  onChanged();
                }}
              />
            )}
            <p className="hint" style={{ margin: 0, fontSize: 12.5 }}>
              {current.id === "github" && signin.includes("github") && !demo && "Or paste a token: "}
              {current.setup}{" "}
              <a href={current.docsUrl} target="_blank" rel="noreferrer" style={{ whiteSpace: "nowrap" }}>
                Create one <IconExternal size={11} />
              </a>
            </p>
            {current.fields.filter((f) => !f.hidden).map((f) => (
              <div className="field" key={f.key}>
                <label htmlFor={`f-${current.id}-${f.key}`}>
                  {f.label}
                  {f.optional && <span className="opt" style={{ fontWeight: 400, color: "var(--text-3)" }}> · optional</span>}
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
                {f.help && <span className="hint">{f.help}</span>}
              </div>
            ))}
            <p className="hint" style={{ margin: 0 }}>
              Seamwell tests the token against the live API before saving it, then stores it in {storage || "your system keychain"}.
              Tokens never leave this computer and are never sent back to the browser.
            </p>
            {msg && <p className={msg.tone === "bad" ? "form-error" : "form-ok"}>{msg.text}</p>}
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {current.configured &&
                !demo &&
                (confirmRemove ? (
                  <>
                    <button type="button" className="btn destructive" onClick={remove}>
                      Disconnect {current.label}
                    </button>
                    <button type="button" className="btn plain" onClick={() => setConfirmRemove(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn plain" style={{ color: "var(--red)" }} onClick={() => setConfirmRemove(true)}>
                    Disconnect…
                  </button>
                ))}
              <span style={{ flex: 1 }} />
              <button type="submit" className="btn primary" disabled={busy || demo}>
                {busy ? "Testing…" : current.configured ? "Test and save" : "Connect"}
              </button>
            </div>
          </form>
          <Inspect id={current.id} refreshKey={saves} />
          </div>
        )}
      </div>
    </Sheet>
  );
}
