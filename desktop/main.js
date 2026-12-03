// Seamwell's desktop app: starts the same local server as `npx seamwell` (bin/seamwell.mjs) with
// Electron's own Node, then shows it in a window. Quitting the app stops the server.
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const REPO = "patrickballard/seamwell";
const SITE = "https://seamwell.vercel.app";
const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";

if (!app.requestSingleInstanceLock()) app.exit(0);

/** @type {BrowserWindow | null} */
let win = null;
/** @type {import("node:child_process").ChildProcess | null} */
let server = null;
let base = ""; // http://127.0.0.1:<port>
let token = "";
let quitting = false;
let logStream = null;
let logTail = "";
/** Set when the server stopped because another Seamwell has the data folder (lib/data-lock.ts). */
let alreadyRunning = null;
/** Servers being stopped on purpose (restart, quit), so their exit isn't reported as a crash. */
const stopping = new WeakSet();

// ---- where things are ----
const serverDir = app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(__dirname, "..", "dist", "app");
const page = (name, query = {}) => {
  const q = new URLSearchParams(query).toString();
  return `file://${path.join(__dirname, "pages", name)}${q ? `?${q}` : ""}`;
};

// ---- PATH ----
// Apps opened from Finder or the Dock get a minimal PATH, so git and agent CLIs (claude, codex…) installed
// by Homebrew, npm or a shell profile wouldn't be found. Ask the user's login shell once.
function shellPath() {
  const extra = [
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  let fromShell = "";
  if (!isWin) {
    const shellBin = process.env.SHELL || (isMac ? "/bin/zsh" : "/bin/bash");
    const r = spawnSync(shellBin, ["-ilc", 'printf "__SW_PATH__%s__SW_PATH__" "$PATH"'], {
      encoding: "utf8",
      timeout: 8000,
      env: { ...process.env, TERM: "dumb" },
    });
    const m = /__SW_PATH__(.*)__SW_PATH__/s.exec(r.stdout || "");
    if (m) fromShell = m[1].trim();
  }
  const parts = [...fromShell.split(path.delimiter), ...(process.env.PATH || "").split(path.delimiter), ...(isWin ? [] : [...extra, ...nodeManagerBins()])];
  return [...new Set(parts.filter(Boolean))].join(path.delimiter);
}

// Agent CLIs installed with npm often live under a Node version manager that the shell profile doesn't
// load (nvm set up by hand, Volta, Bun, pnpm). Add the folders that exist, newest nvm Node first.
function nodeManagerBins() {
  const home = os.homedir();
  const dirs = [path.join(home, ".volta", "bin"), path.join(home, ".bun", "bin"), path.join(home, "Library", "pnpm"), path.join(home, ".npm-global", "bin")];
  try {
    const nvm = path.join(home, ".nvm", "versions", "node");
    const versions = fs.readdirSync(nvm).filter((v) => /^v\d+\.\d+\.\d+$/.test(v));
    const num = (v) => v.slice(1).split(".").map(Number);
    versions.sort((a, b) => {
      const [x, y] = [num(a), num(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    });
    dirs.push(...versions.map((v) => path.join(nvm, v, "bin")));
  } catch {}
  return dirs.filter((d) => fs.existsSync(d));
}

const has = (cmd, env) => !spawnSync(cmd, ["--version"], { stdio: "ignore", env, windowsHide: true }).error;

// ---- port ----
function free(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}
async function pickPort() {
  for (let p = 3100; p < 3150; p++) if (await free(p)) return p;
  throw new Error("No free port between 3100 and 3149. Quit whatever is using them and try again.");
}

// ---- server ----
function log(chunk) {
  const s = String(chunk);
  logTail = (logTail + s).slice(-6000);
  logStream?.write(s);
}

async function startServer() {
  if (!fs.existsSync(path.join(serverDir, "server.js"))) throw new Error("This copy of Seamwell is incomplete (its server is missing). Download it again.");
  const env = { ...process.env, PATH: shellPath() };
  if (!has("git", env)) return { missing: "git" };

  const port = await pickPort();
  base = `http://127.0.0.1:${port}`;
  // A new token each launch: only this window, opened with it, can use Seamwell (lib/session.ts).
  token = randomBytes(24).toString("hex");
  fs.mkdirSync(app.getPath("logs"), { recursive: true });
  logStream = fs.createWriteStream(path.join(app.getPath("logs"), "server.log"), { flags: "w" });
  logTail = "";
  alreadyRunning = null;

  server = spawn(process.execPath, [path.join(serverDir, "server.js")], {
    cwd: serverDir,
    env: {
      ...env,
      // Electron's binary runs as plain Node for the server.
      ELECTRON_RUN_AS_NODE: "1",
      SEAMWELL_LAUNCH_TOKEN: token,
      SEAMWELL_DESKTOP: app.getVersion(),
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      NEXT_TELEMETRY_DISABLED: "1",
      // Bundled dependencies ship as _modules (see scripts/package.mjs).
      NODE_PATH: path.join(serverDir, "_modules"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server.stdout.on("data", log);
  server.stderr.on("data", log);
  const child = server;
  child.on("exit", (code, signal) => {
    if (server === child) server = null;
    // Exit code 3: another Seamwell (npx seamwell, or a second copy of the app) uses the same data folder.
    if (code === 3) alreadyRunning = logTail.match(/^seamwell: (.*)$/m)?.[1] ?? "Another Seamwell is using the same data folder.";
    if (quitting || stopping.has(child) || alreadyRunning) return;
    showProblem("Seamwell stopped", `Its server exited (${signal ?? `code ${code}`}). The log is below; Restart usually fixes it.`, logTail);
  });

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (!server) throw new Error(alreadyRunning ?? "Seamwell's server stopped while starting.");
    try {
      const r = await fetch(`${base}/api/agents`, { headers: { "X-Seamwell-Token": token }, signal: AbortSignal.timeout(2000) });
      if (r.ok) return { ok: true };
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Seamwell's server didn't start within 60 seconds.");
}

/** Asks the server to stop its agents and exit, then makes sure it has. */
async function stopServer() {
  const child = server;
  if (!child) return;
  stopping.add(child);
  server = null;
  try {
    // Lets the server stop running agents first (Windows has no SIGTERM to do it).
    await fetch(`${base}/api/shutdown`, { method: "POST", headers: { "X-Seamwell-Token": token }, signal: AbortSignal.timeout(1500) });
  } catch {}
  const exited = new Promise((r) => child.once("exit", r));
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  const timer = new Promise((r) => setTimeout(r, 5000));
  await Promise.race([exited, timer]);
  if (child.exitCode === null && child.signalCode === null) {
    if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGKILL");
  }
}

// ---- windows ----
function backdrop() {
  return nativeTheme.shouldUseDarkColors ? "#08090b" : "#e9ebf0"; // --backdrop in brand/tokens.css
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Seamwell",
    backgroundColor: backdrop(),
    // The app draws its own macOS-style window; keep the traffic lights over its sidebar.
    ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 } } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => (win = null));

  const wc = win.webContents;
  // Only Seamwell's own server and the app's bundled pages load in the window; every other link opens in
  // the real browser.
  const inside = (url) => (base && url.startsWith(`${base}/`)) || url === base || url.startsWith(`file://${path.join(__dirname, "pages")}`);
  const outside = (url) => {
    if (/^https?:\/\//.test(url) || url.startsWith("mailto:")) shell.openExternal(url);
  };
  wc.setWindowOpenHandler(({ url }) => {
    // Seamwell's own pages open in another app window (it shares the sign-in cookie); the rest in the browser.
    if (inside(url) && url.startsWith(`${base}/`)) return { action: "allow", overrideBrowserWindowOptions: { backgroundColor: backdrop() } };
    outside(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (inside(url)) return;
    e.preventDefault();
    outside(url);
  });
  wc.on("did-finish-load", () => {
    if (isMac && base && wc.getURL().startsWith(base)) wc.insertCSS(MAC_CHROME).catch(() => {});
  });
  return win;
}

// Room for the traffic lights, and the window can be dragged by its toolbars, as in a native app.
const MAC_CHROME = `
  .sidebar { padding-top: 40px !important; }
  .sidebar .brand, .toolbar { -webkit-app-region: drag; }
  .toolbar button, .toolbar a, .toolbar input, .toolbar select, .toolbar [role="button"], .toolbar .seg { -webkit-app-region: no-drag; }
`;

function showProblem(title, message, detail = "", action = "restart") {
  if (!win) createWindow();
  win.loadURL(page("status.html", { state: "problem", title, message, detail, action }));
  snapshotForTests();
}

async function launch() {
  if (!win) createWindow();
  win.loadURL(page("status.html", { state: "starting" }));
  try {
    const r = await startServer();
    if (r.missing === "git") {
      return showProblem(
        "Seamwell needs git",
        isWin ? "Install Git for Windows, then click Try again." : "Install git (on a Mac, run xcode-select --install in Terminal, or install it with Homebrew), then click Try again.",
        "",
        "git",
      );
    }
    await win.loadURL(`${base}/api/session?t=${token}`);
    snapshotForTests();
  } catch (err) {
    await stopServer();
    if (alreadyRunning) return showProblem("Seamwell is already running", alreadyRunning);
    showProblem("Seamwell couldn't start", err instanceof Error ? err.message : String(err), logTail);
  }
}

// For automated checks (CI and local testing): SEAMWELL_DESKTOP_SNAPSHOT=<file.png> saves the window (Seamwell, or a problem page) a few
// seconds after Seamwell loads, then quits.
let snapshotting = false;
function snapshotForTests() {
  const file = process.env.SEAMWELL_DESKTOP_SNAPSHOT;
  if (!file || snapshotting) return;
  snapshotting = true;
  setTimeout(async () => {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(file, img.toPNG());
      console.log(`snapshot: ${file} (${win.webContents.getURL().replace(/t=[0-9a-f]+/, "t=…")})`);
    } catch (err) {
      console.error("snapshot failed:", err);
    }
    app.quit();
  }, Number(process.env.SEAMWELL_DESKTOP_SNAPSHOT_DELAY || 4000));
}

async function restart() {
  await stopServer();
  await launch();
}

// ---- updates ----
// Unsigned apps can't update themselves, so say when there's a newer version and link to it.
function newer(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
async function checkForUpdate(manual = false) {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Seamwell-desktop" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const latest = String((await r.json()).tag_name || "").replace(/^v/, "");
    if (latest && newer(latest, app.getVersion())) {
      const { response } = await dialog.showMessageBox(win ?? undefined, {
        type: "info",
        message: `Seamwell ${latest} is available`,
        detail: `You have ${app.getVersion()}. Download the new version and replace this one; your connections and threads stay.`,
        buttons: ["Download", "Later"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) shell.openExternal(`${SITE}/download`);
    } else if (manual) {
      dialog.showMessageBox(win ?? undefined, { type: "info", message: "Seamwell is up to date", detail: `You have the latest version, ${app.getVersion()}.` });
    }
  } catch (err) {
    if (manual) dialog.showMessageBox(win ?? undefined, { type: "warning", message: "Couldn't check for updates", detail: String(err instanceof Error ? err.message : err) });
  }
}

// ---- menu ----
function buildMenu() {
  const help = {
    role: "help",
    submenu: [
      { label: "Seamwell Website", click: () => shell.openExternal(SITE) },
      { label: "Seamwell on GitHub", click: () => shell.openExternal(`https://github.com/${REPO}`) },
      { label: "Report a Problem", click: () => shell.openExternal(`https://github.com/${REPO}/issues/new`) },
      { type: "separator" },
      { label: "Show Server Log", click: () => shell.showItemInFolder(path.join(app.getPath("logs"), "server.log")) },
      { label: "Restart Server", click: () => restart() },
    ],
  };
  const update = { label: "Check for Updates…", click: () => checkForUpdate(true) };
  const template = [
    ...(isMac
      ? [{ label: app.name, submenu: [{ role: "about" }, update, { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }]
      : [{ label: "File", submenu: [update, { type: "separator" }, { role: "quit" }] }]),
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    help,
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- status page actions (pages/status.html via preload.js) ----
const fromStatusPage = (e) => e.senderFrame?.url?.startsWith(`file://${path.join(__dirname, "pages")}`);
ipcMain.on("seamwell:retry", (e) => fromStatusPage(e) && restart());
ipcMain.on("seamwell:quit", (e) => fromStatusPage(e) && app.quit());
ipcMain.on("seamwell:open", (e, url) => {
  const allowed = ["https://git-scm.com/", "https://github.com/", SITE];
  if (fromStatusPage(e) && typeof url === "string" && allowed.some((a) => url.startsWith(a))) shell.openExternal(url);
});
ipcMain.handle("seamwell:info", (e) => (fromStatusPage(e) ? { version: app.getVersion(), platform: process.platform, log: path.join(app.getPath("logs"), "server.log") } : null));

// ---- lifecycle ----
app.setAboutPanelOptions({ applicationName: "Seamwell", website: SITE, copyright: "Copyright © 2026 Paddy" });

app.on("second-instance", () => {
  if (!win) return launch();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  buildMenu();
  nativeTheme.on("updated", () => win?.setBackgroundColor(backdrop()));
  launch();
  setTimeout(() => checkForUpdate(false), 5000);
});

// On a Mac, closing the window keeps Seamwell running (agents keep working); the Dock icon reopens it.
app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
app.on("activate", () => {
  if (win) return;
  if (server && base) {
    createWindow();
    win.loadURL(`${base}/api/session?t=${token}`);
  } else launch();
});

app.on("before-quit", (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  quitting = true;
  stopServer().finally(() => app.quit());
});
