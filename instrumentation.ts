/** Runs once when the server starts. Starts the notifier, which does nothing until a webhook URL is saved. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startNotifier } = await import("./lib/notify/service");
    startNotifier();
  }
}
