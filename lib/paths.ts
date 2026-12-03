/** Path text typed or pasted by a person. Safe in the browser: no Node imports. */

/**
 * A pasted folder path, cleaned up: surrounding whitespace and quotes removed. Windows Explorer's
 * "Copy as path" wraps the path in double quotes; macOS Finder and terminals sometimes use single.
 */
export function cleanPastedPath(p: string): string {
  const t = p.trim();
  const m = /^(["'])(.*)\1$/s.exec(t);
  return (m ? m[2] : t).trim();
}

/** An example repository path for this computer's OS (from the browser's user agent). */
export function examplePath(windows: boolean): string {
  return windows ? "C:\\Users\\you\\code\\my-app" : "/Users/you/code/my-app";
}

/** Whether the browser runs on Windows. */
export function onWindows(): boolean {
  return typeof navigator !== "undefined" && /Win/i.test((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent);
}
