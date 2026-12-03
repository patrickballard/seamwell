// Browser-safe. Builds the page an app runs in: your HTML or React artifact, the `window.seamwell`
// bridge, and the security policy that keeps it in its sandbox.

/** What an app may read or do through `window.seamwell`. Storage is always allowed (its own only). */
export type AppScope = "inbox" | "metrics" | "threads" | "usage" | "start";

export const SCOPES: { id: AppScope; label: string; help: string }[] = [
  { id: "inbox", label: "Problems", help: "The ranked inbox: errors, failed deploys, payment failures, and their fix status." },
  { id: "metrics", label: "Tool metrics", help: "The numbers on each tool's card, such as MRR, error rate and deploys." },
  { id: "threads", label: "Threads", help: "Agent threads: titles, agents, status and cost. Not their messages." },
  { id: "usage", label: "Usage and spend", help: "Tokens and cost by day, agent and thread." },
  { id: "start", label: "Start threads", help: "Suggest a task for an agent. Nothing starts until you click Start." },
];
export const SCOPE_IDS = new Set<string>(SCOPES.map((s) => s.id));

export type AppKind = "html" | "react" | "url";

/**
 * Code from public CDNs that artifacts load: Claude's artifact libraries, Tailwind, esm.sh for npm
 * imports. Apps can load code from these, but can't send requests anywhere else once they can read
 * your data.
 */
const CODE_HOSTS = [
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://esm.sh",
  "https://cdn.tailwindcss.com",
  "https://code.jquery.com",
  "https://cdn.plot.ly",
];
const STYLE_HOSTS = ["https://fonts.googleapis.com", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://esm.sh"];
const FONT_HOSTS = ["https://fonts.gstatic.com", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com"];

/**
 * The page's Content-Security-Policy. `sandbox` gives it an opaque origin, so it can't reach Seamwell's
 * API or cookies even if it's opened directly. An app that can read your data can't make requests
 * (fetch, images, forms, popups) to other sites, so it can't send the data anywhere.
 */
export function appCsp(scopes: AppScope[]): string {
  const reads = scopes.some((s) => s !== "start");
  const sandbox = ["allow-scripts", "allow-forms", "allow-modals", "allow-downloads", ...(reads ? [] : ["allow-popups", "allow-popups-to-escape-sandbox"])];
  return [
    `sandbox ${sandbox.join(" ")}`,
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${CODE_HOSTS.join(" ")}`,
    `style-src 'unsafe-inline' ${STYLE_HOSTS.join(" ")}`,
    `font-src data: ${FONT_HOSTS.join(" ")}`,
    `img-src data: blob:${reads ? "" : " https:"}`,
    `media-src data: blob:${reads ? "" : " https:"}`,
    `connect-src ${reads ? "'none'" : "https:"}`,
    "worker-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** HTML, or a React component (what Claude, ChatGPT and v0 usually produce for interactive artifacts). */
export function detectKind(source: string): "html" | "react" {
  const s = stripComments(source).trim();
  if (/^<(!doctype|html|head|body|meta|div|main|section|script|style|svg|canvas|link|title|p|h[1-6])\b/i.test(s)) return "html";
  if (/\bexport\s+default\b/.test(s) || /^\s*import\s[^;]+from\s+["']react["']/m.test(s)) return "react";
  return /<\/?[a-z][\s\S]*>/i.test(s) && !/=>|function\s*\w*\s*\(/.test(s.slice(0, 200)) ? "html" : "react";
}

function stripComments(s: string): string {
  return s.replace(/^\s*(\/\*[\s\S]*?\*\/|\/\/[^\n]*\n|<!--[\s\S]*?-->)\s*/g, "");
}

/** A name for the app from its <title>, or its React component's name. */
export function titleOf(source: string): string | undefined {
  const t = /<title>([^<]{1,80})<\/title>/i.exec(source)?.[1]?.trim();
  if (t) return t;
  const c = /export\s+default\s+(?:function|class)\s+([A-Z]\w*)/.exec(source)?.[1] ?? /export\s+default\s+([A-Z]\w*)\s*;?\s*$/m.exec(source)?.[1];
  return c ? c.replace(/([a-z])([A-Z])/g, "$1 $2") : undefined;
}

/** Bare imports in a React artifact (`react`, `lucide-react`, `recharts`…). */
export function importsOf(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?["']([^"'./][^"']*)["']/g)) out.add(m[1]);
  return [...out];
}

/** Imports Seamwell can't load: shadcn/ui's `@/components/...` and other path aliases. */
export function unsupportedImports(source: string): string[] {
  return importsOf(source).filter((i) => i.startsWith("@/") || i.startsWith("~/"));
}

const REACT = "18.3.1";
const BABEL = "7.29.14";

/** esm.sh URLs for a React artifact's imports. React itself is pinned; packages share that one copy. */
export function importMap(source: string): Record<string, string> {
  const map: Record<string, string> = {
    react: `https://esm.sh/react@${REACT}`,
    "react/jsx-runtime": `https://esm.sh/react@${REACT}/jsx-runtime`,
    "react-dom": `https://esm.sh/react-dom@${REACT}?external=react`,
    "react-dom/client": `https://esm.sh/react-dom@${REACT}/client?external=react`,
  };
  for (const i of importsOf(source)) {
    if (map[i] || i.startsWith("@/") || i.startsWith("~/") || i.startsWith("node:")) continue;
    map[i] = `https://esm.sh/${i}?external=react,react-dom`;
  }
  return map;
}

/** JSON for a <script>, safe from `</script>` in the content. */
function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * `window.seamwell`: calls go to Seamwell (the parent page) by postMessage, which checks them against
 * the scopes you granted. Defined before the app's own code runs.
 */
export function bridgeScript(o: { name: string; scopes: AppScope[] }): string {
  return `<script>(function(){
  var n = 0, waiting = {}, listeners = [];
  var info = ${scriptJson({ name: o.name, scopes: o.scopes })};
  function call(method, args) {
    return new Promise(function (resolve, reject) {
      var id = ++n;
      waiting[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ seamwell: 1, id: id, method: method, args: args === undefined ? null : args }, "*");
    });
  }
  window.addEventListener("message", function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || m.seamwell !== 1) return;
    if (m.event === "theme") {
      seamwell.theme = m.theme;
      document.documentElement.dataset.seamwellTheme = m.theme;
      listeners.forEach(function (f) { try { f(m.theme); } catch (_) {} });
      return;
    }
    var w = waiting[m.id];
    if (!w) return;
    delete waiting[m.id];
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
  });
  var seamwell = {
    app: info.name,
    scopes: info.scopes,
    theme: "light",
    can: function (scope) { return info.scopes.indexOf(scope) >= 0; },
    inbox: function () { return call("inbox"); },
    metrics: function () { return call("metrics"); },
    threads: function () { return call("threads"); },
    usage: function () { return call("usage"); },
    startThread: function (task) { return call("startThread", task); },
    storage: {
      get: function (key) { return call("storage.get", { key: key }); },
      set: function (key, value) { return call("storage.set", { key: key, value: value }); },
    },
    onTheme: function (f) { listeners.push(f); },
  };
  window.seamwell = seamwell;
  // Artifacts often save with localStorage, which a sandboxed page can't use: keep it in memory instead of crashing.
  try { window.localStorage.getItem("x"); } catch (_) {
    var mem = {};
    var store = { getItem: function (k) { return k in mem ? mem[k] : null; }, setItem: function (k, v) { mem[k] = String(v); }, removeItem: function (k) { delete mem[k]; }, clear: function () { mem = {}; }, key: function (i) { return Object.keys(mem)[i] || null; }, get length() { return Object.keys(mem).length; } };
    try { Object.defineProperty(window, "localStorage", { value: store }); Object.defineProperty(window, "sessionStorage", { value: store }); } catch (_) {}
  }
  parent.postMessage({ seamwell: 1, event: "ready" }, "*");
})();</script>`;
}

/** A page that runs a React artifact: Tailwind, the import map, Babel for JSX and TypeScript, then mounts the default export. */
export function reactPage(source: string, title: string): string {
  const bad = unsupportedImports(source);
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<script src="https://cdn.tailwindcss.com/3.4.16"></script>
<script type="importmap">${scriptJson({ imports: importMap(source) })}</script>
<script src="https://unpkg.com/@babel/standalone@${BABEL}/babel.min.js"></script>
<style>body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif}#seamwell-error{margin:16px;padding:12px 14px;border-radius:8px;background:#fef2f2;color:#991b1b;font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap}</style>
</head><body><div id="root"></div>
<script>
(function () {
  function fail(msg) {
    var el = document.getElementById("seamwell-error") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "seamwell-error" }));
    el.textContent = msg;
    try { parent.postMessage({ seamwell: 1, event: "error", message: String(msg).slice(0, 2000) }, "*"); } catch (_) {}
  }
  window.addEventListener("error", function (e) { fail("This app hit an error: " + (e.message || e)); });
  window.addEventListener("unhandledrejection", function (e) { fail("This app hit an error: " + ((e.reason && e.reason.message) || e.reason)); });
  var bad = ${scriptJson(bad)};
  if (bad.length) return fail("This artifact imports " + bad.join(", ") + ". Those are files from the project it was made in (often shadcn/ui components), which Seamwell can't load. Ask the AI that made it to rewrite it without them, using plain elements and Tailwind classes.");
  var source = ${scriptJson(source)};
  var code;
  try {
    code = Babel.transform(source, { filename: "App.tsx", presets: [["react", { runtime: "automatic" }], ["typescript", { isTSX: true, allExtensions: true }]] }).code;
  } catch (e) { return fail("Couldn't read this app's code: " + e.message); }
  var app = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  var mount = 'import App from "' + app + '"; import { createElement } from "react"; import { createRoot } from "react-dom/client";' +
    'if (typeof App !== "function" && typeof App !== "object") throw new Error("The code has no default export to show. Add export default to its main component.");' +
    'createRoot(document.getElementById("root")).render(createElement(App));';
  import(URL.createObjectURL(new Blob([mount], { type: "text/javascript" }))).catch(function (e) { fail("Couldn't start this app: " + e.message); });
})();
</script></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** The full page for an app: its HTML (or the React wrapper), with the bridge inserted first thing in <head>. */
export function framePage(o: { kind: "html" | "react"; source: string; name: string; scopes: AppScope[] }): string {
  const page = o.kind === "react" ? reactPage(o.source, o.name) : o.source;
  const bridge = bridgeScript({ name: o.name, scopes: o.scopes });
  const head = /<head(\s[^>]*)?>/i.exec(page);
  if (head) return page.slice(0, head.index + head[0].length) + bridge + page.slice(head.index + head[0].length);
  const html = /<html(\s[^>]*)?>/i.exec(page);
  if (html) return page.slice(0, html.index + html[0].length) + `<head>${bridge}</head>` + page.slice(html.index + html[0].length);
  // A fragment: give it a document, so it renders in standards mode.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(page);
  const rest = doctype ? page.slice(doctype[0].length) : page;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${bridge}</head><body>${rest}</body></html>`;
}

/** Text to paste into Claude, ChatGPT or Gemini, so the app they build can use Seamwell's data. */
export const BUILD_PROMPT = `Build me a single-file app (one HTML file, or one React component with a default export, Tailwind for styling) that I'll run inside Seamwell, my production dashboard.

Seamwell gives the app a \`window.seamwell\` object. Every method returns a Promise, and each needs a permission I grant when I add the app, so check \`seamwell.can(scope)\` first and show a friendly message if it's missing:

- \`seamwell.inbox()\` (scope "inbox"): ranked production problems, most urgent first. Each: { id, service, tone: "bad"|"warn"|"info"|"good", title, detail?, at (ms), since?, href?, impact?: { users?, events?, revenue? }, fix?: { state, threadId, title } }.
- \`seamwell.metrics()\` (scope "metrics"): one entry per connected tool: { service, label, ok, metrics: [{ id, label, value (display string), sub?, tone?, series?: number[] }] }.
- \`seamwell.threads()\` (scope "threads"): coding-agent threads: { id, title, agent, status, running, waiting (approvals), costUsd, createdAt, updatedAt, branch, pr?: { number, url, state } }.
- \`seamwell.usage()\` (scope "usage"): the last 30 days: { days: [{ date, costUsd, tokens, turns }], totals: { costUsd, tokens, turns }, byModel: [{ agent, model, costUsd, tokens, turns }], byThread: [{ id, title, agent, costUsd, tokens, turns }] }.
- \`seamwell.startThread({ prompt, title? })\` (scope "start"): suggests a task for a coding agent. I confirm it in Seamwell before anything runs. Resolves to { started: boolean, threadId? }.
- \`seamwell.storage.get(key)\` / \`seamwell.storage.set(key, value)\`: saves JSON for this app. Use this instead of localStorage, which doesn't persist here.
- \`seamwell.theme\` is "light" or "dark"; \`seamwell.onTheme(fn)\` tells you when it changes.

When \`window.seamwell\` is missing (for example while previewing it here), fall back to realistic sample data so the preview works.

The app can load code from cdnjs, jsDelivr, unpkg and esm.sh, but it can't call other websites once it reads Seamwell's data, so don't fetch external APIs. Don't use shadcn/ui or other local imports.

What I want: `;

/**
 * The page Seamwell frames for each app. It holds the app's own frame and relays messages between it
 * and Seamwell. Its `frame-src` names the one page the app may show, so an app can't navigate its
 * frame to another site (taking your data with it in the URL): the browser refuses.
 */
export function hostPage(o: { src: string; title: string; sandbox?: string }): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(o.title)}</title>
<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body>
<iframe id="app" src="${escapeHtml(o.src)}" title="${escapeHtml(o.title)}" referrerpolicy="no-referrer" allow="clipboard-write"${o.sandbox ? ` sandbox="${escapeHtml(o.sandbox)}"` : ""}></iframe>
<script>(function () {
  var child = document.getElementById("app");
  window.addEventListener("message", function (e) {
    if (e.source === child.contentWindow) parent.postMessage({ relay: e.data }, location.origin);
    else if (e.source === parent && e.origin === location.origin && e.data && e.data.relay) child.contentWindow.postMessage(e.data.relay, "*");
  });
})();</script>
</body></html>`;
}

/** The host page's policy: its own relay script, and a frame for exactly one page (`frameSrc`). */
export function hostCsp(frameSrc: string): string {
  return ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", `frame-src ${frameSrc}`, "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'"].join("; ");
}
