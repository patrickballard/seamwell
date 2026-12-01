/** The message that continues a fix thread when the problem came back. Shared by the server and the fix dialog. */
export function reopenPrompt(reason: string | undefined, contextPrompt: string | undefined) {
  const head = [
    "The problem you fixed in this thread is happening again.",
    reason ? `Seamwell's check: ${reason}` : "",
    "Your earlier changes are already on this branch. Work out why they didn't hold, then fix it properly.",
  ]
    .filter(Boolean)
    .join(" ");
  return contextPrompt ? `${head}\n\nHere's the latest evidence.\n\n${contextPrompt}` : head;
}
