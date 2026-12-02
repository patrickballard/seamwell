"use client";

import { useEffect, useState } from "react";
import type { ConnectionView } from "@/lib/board/types";
import { IconExternal } from "./Icons";

interface Repo {
  fullName: string;
  private: boolean;
}
interface Session {
  id: string;
  status: "waiting" | "done" | "denied" | "expired" | "error";
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  error?: string;
  login?: string;
  repos?: Repo[];
  installUrl?: string;
}

/**
 * Sign in with GitHub (device flow): show the code, open github.com, wait for approval, then pick a
 * repository. The token stays on the server; saving sends only the sign-in's id and the repository.
 */
export default function GitHubSignIn({ connection, onSaved }: { connection: ConnectionView; onSaved: (c: ConnectionView, snapshot: { metrics: unknown[]; items: unknown[] }) => void }) {
  const [s, setS] = useState<Session | null>(null);
  const [repo, setRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);

  // While waiting, ask Seamwell how it's going (Seamwell itself polls GitHub at GitHub's pace).
  useEffect(() => {
    if (!s || s.status !== "waiting") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/connections/github/signin/${s.id}`);
      if (r.ok) setS(await r.json());
      else setS((x) => x && { ...x, status: "error", error: "This sign-in has ended. Start again." });
    }, 2000);
    return () => clearInterval(t);
  }, [s?.id, s?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (s?.status === "done" && !repo && s.repos?.length) setRepo(s.repos.find((r) => r.fullName === connection.values.repo)?.fullName ?? s.repos[0].fullName);
  }, [s?.status, s?.repos]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setErr("");
    setBusy(true);
    const r = await fetch("/api/connections/github/signin", { method: "POST" });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) return setErr(d.error ?? "Couldn't start the sign-in.");
    setS(d);
  }

  async function openGitHub() {
    if (!s) return;
    try {
      await navigator.clipboard.writeText(s.userCode);
      setCopied(true);
    } catch {
      // Clipboard can be blocked; the code is on screen to type.
    }
    window.open(s.verificationUri, "_blank", "noopener,noreferrer");
  }

  async function reload() {
    if (!s) return;
    const r = await fetch(`/api/connections/github/signin/${s.id}?repos=1`);
    if (r.ok) setS(await r.json());
  }

  async function cancel() {
    if (s) await fetch(`/api/connections/github/signin/${s.id}`, { method: "DELETE" });
    setS(null);
    setErr("");
  }

  async function save() {
    if (!s || !repo) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/connections/github", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signin: s.id, values: { repo } }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) return setErr(d.error ?? "Couldn't connect.");
    setS(null);
    onSaved(d.connection, d.snapshot);
  }

  if (!s) {
    return (
      <div className="signin">
        <button type="button" className="btn primary" onClick={start} disabled={busy}>
          {busy ? "Starting…" : connection.values.account ? "Sign in with GitHub again" : "Sign in with GitHub"}
        </button>
        <span className="hint">
          {connection.values.account ? (
            <>
              Signed in as <b>@{connection.values.account}</b>. Read-only, and only the repositories you installed Seamwell on.
            </>
          ) : (
            "Read-only, and only the repositories you choose."
          )}
        </span>
        {err && <p className="form-error">{err}</p>}
      </div>
    );
  }

  if (s.status === "waiting") {
    return (
      <div className="signin">
        <span className="hint">Enter this code on GitHub:</span>
        <div className="signin-code mono" aria-label="Code to enter on GitHub">
          {s.userCode}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn primary" onClick={openGitHub}>
            {copied ? "Copied. Open GitHub again" : "Copy code and open GitHub"} <IconExternal size={11} />
          </button>
          <button type="button" className="btn plain" onClick={cancel}>
            Cancel
          </button>
        </div>
        <span className="hint">Waiting for you to approve on GitHub…</span>
      </div>
    );
  }

  if (s.status !== "done") {
    return (
      <div className="signin">
        <p className="form-error">{s.error ?? "The sign-in didn't finish."}</p>
        <button type="button" className="btn" onClick={() => setS(null)}>
          Start again
        </button>
      </div>
    );
  }

  const repos = s.repos ?? [];
  return (
    <div className="signin">
      <span className="hint">
        Signed in as <b>@{s.login}</b>.{" "}
        {repos.length ? "Pick the repository for the board." : "Seamwell can't see any repositories yet: install it on the ones you want, then list them again."}
      </span>
      {repos.length > 0 && (
        <select className="opt-select" aria-label="Repository" value={repo} onChange={(e) => setRepo(e.target.value)}>
          {repos.map((r) => (
            <option key={r.fullName} value={r.fullName}>
              {r.fullName}
              {r.private ? " (private)" : ""}
            </option>
          ))}
        </select>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {repos.length > 0 && (
          <button type="button" className="btn primary" onClick={save} disabled={busy || !repo}>
            {busy ? "Testing…" : "Connect"}
          </button>
        )}
        {s.installUrl && (
          <a className="btn" href={s.installUrl} target="_blank" rel="noreferrer">
            {repos.length ? "Add repositories" : "Install on repositories"} <IconExternal size={11} />
          </a>
        )}
        <button type="button" className="btn plain" onClick={reload}>
          List again
        </button>
        <button type="button" className="btn plain" onClick={cancel}>
          Cancel
        </button>
      </div>
      {(err || s.error) && <p className="form-error">{err || s.error}</p>}
    </div>
  );
}
