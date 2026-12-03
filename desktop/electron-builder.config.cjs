// Builds Seamwell.app / Seamwell Setup.exe around the same server that `npx seamwell` runs.
// Build the server first (npm run server, which writes ../dist/app), then npm run dist:mac or dist:win.
// Artifact names are fixed: the website links to releases/latest/download/<name>.
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
if (!fs.existsSync(path.join(root, "dist/app/server.js"))) {
  throw new Error("The server isn't built. Run `npm run server` in desktop/ (or `npm run package` at the repo root) first.");
}

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "io.github.patrickballard.seamwell",
  productName: "Seamwell",
  copyright: "Copyright © 2026 Paddy",
  // The app's version is Seamwell's version.
  extraMetadata: { version },
  directories: { output: "out", buildResources: "build" },
  files: ["main.js", "preload.js", "pages/**", "package.json"],
  // The server stays outside the asar archive: it's run by Electron's own Node as a separate process.
  extraResources: [{ from: "../dist/app", to: "server", filter: ["**/*"] }],
  asar: true,
  mac: {
    target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    category: "public.app-category.developer-tools",
    icon: "build/icon.png",
    artifactName: "Seamwell-mac-${arch}.${ext}",
    // No Apple Developer ID yet: ad-hoc sign, which Apple Silicon needs to run the app at all.
    // People allow it once in System Settings → Privacy & Security → Open Anyway.
    identity: "-",
    hardenedRuntime: false,
    gatekeeperAssess: false,
    notarize: false,
  },
  dmg: {
    title: "Seamwell",
    artifactName: "Seamwell-mac-${arch}.${ext}",
    contents: [
      { x: 150, y: 190, type: "file" },
      { x: 390, y: 190, type: "link", path: "/Applications" },
    ],
    window: { width: 540, height: 380 },
  },
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "build/icon.png",
    artifactName: "Seamwell-windows-${arch}.${ext}",
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    shortcutName: "Seamwell",
    artifactName: "Seamwell-windows-${arch}.${ext}",
  },
  publish: null,
};
