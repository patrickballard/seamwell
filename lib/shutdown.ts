/**
 * Stopping the server cleanly: every running agent and setup command is stopped (with everything
 * it started) before the process exits. On macOS and Linux a signal does this too; Windows has no
 * signals to send a server, so the launcher (bin/seamwell.mjs) and the desktop app ask instead:
 *
 * - IPC: start the server with an IPC channel (`stdio: [..., "ipc"]`) and `SEAMWELL_IPC=1` in its
 *   environment, then send it `{ type: "seamwell:shutdown" }`. If the channel closes without that
 *   message (the parent died), the server shuts down the same way.
 * - HTTP: `POST /api/shutdown` with the launch token (`X-Seamwell-Token: <token>` or the session
 *   cookie), like every other API route. It answers `202 {"ok":true,"stopped":<n>}` and exits.
 *
 * Either way the server exits with code 0 within about a second. A caller should still force it
 * (taskkill /T /F, SIGKILL) if it hasn't exited after a few seconds.
 */
export const SHUTDOWN_MESSAGE = "seamwell:shutdown";

const g = globalThis as unknown as { __swShuttingDown?: boolean };

export async function shutdownServer(): Promise<{ stopped: number }> {
  if (g.__swShuttingDown) return { stopped: 0 };
  g.__swShuttingDown = true;
  const { stopAll } = await import("./runtime");
  // Waits for each kill (taskkill on Windows), so nothing is left running when the process exits.
  const stopped = stopAll({ sync: true });
  // A moment for the HTTP answer to go out.
  setTimeout(() => process.exit(0), 200).unref();
  return { stopped };
}

/** Listens for the launcher's shutdown message, when the server has an IPC channel. */
export function listenForShutdown() {
  // Opt-in: `next dev` runs the server in a worker with an IPC channel of its own.
  if (!process.send || process.env.SEAMWELL_IPC !== "1") return;
  process.on("message", (m: unknown) => {
    if (m && typeof m === "object" && (m as { type?: unknown }).type === SHUTDOWN_MESSAGE) void shutdownServer();
  });
  // The launcher went away without asking (killed, crashed): don't leave agents running unattended.
  process.on("disconnect", () => void shutdownServer());
}
