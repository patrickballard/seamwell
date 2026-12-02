/** Shown without this launch's session cookie: the app only answers the browser it was opened in. */
export default function Locked() {
  return (
    <main className="locked">
      <div className="locked-card">
        <h1>Open Seamwell from your terminal</h1>
        <p className="muted">
          Seamwell can start coding agents on this computer, so it only answers the browser it was opened in. Use the link it printed when it
          started (<span className="mono">npx seamwell</span> opens it for you). The link changes each time Seamwell starts.
        </p>
      </div>
    </main>
  );
}
