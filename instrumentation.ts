/** Runs once when the server starts: sets up the launch token, then starts the notifier (idle until a webhook URL is saved). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Windows: programs this server starts (git, gh, agents) don't look for executables in their
    // current folder, usually a worktree the agent writes. Seamwell itself starts everything by
    // absolute path on Windows (lib/platform.ts); this covers what those programs start in turn.
    if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";
    // Take the launch token out of the environment before anything starts a child process.
    const { launch } = await import("./lib/session");
    const { token, generated } = launch();
    if (generated) {
      // Run without `npx seamwell` (npm run dev): nobody opened the browser with the token, so say where.
      const port = process.env.PORT ?? "3100";
      console.log(`\n  Open Seamwell: http://127.0.0.1:${port}/api/session?t=${token}\n`);
    }
    // The launcher and the desktop app stop the server over IPC (Windows has no signals to send).
    const { listenForShutdown } = await import("./lib/shutdown");
    listenForShutdown();
    const { startNotifier } = await import("./lib/notify/service");
    startNotifier();
  }
}
