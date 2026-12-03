// Seamwell website: pick the right download for this computer, and copy buttons.
// No network requests, no storage, no tracking. The pages work without this file
// (they default to the Apple Silicon Mac download with the others linked).
"use strict";

const BASE = "https://github.com/patrickballard/seamwell/releases/latest/download/";
const DOWNLOADS = {
  "mac-arm64": { href: BASE + "Seamwell-mac-arm64.dmg", label: "Download for Mac", note: "Apple Silicon", alt: "Apple Silicon Mac" },
  "mac-x64": { href: BASE + "Seamwell-mac-x64.dmg", label: "Download for Mac", note: "Intel", alt: "Intel Mac" },
  windows: { href: BASE + "Seamwell-windows-x64.exe", label: "Download for Windows", note: "Windows 10 or 11, 64-bit", alt: "Windows" },
};

function guessOS() {
  const uaData = navigator.userAgentData;
  const platform = (uaData && uaData.platform) || navigator.platform || "";
  const ua = navigator.userAgent || "";
  if (/android|iphone|ipad|ipod/i.test(ua) || (uaData && uaData.mobile)) return "mobile";
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  if (/mac/i.test(platform) && navigator.maxTouchPoints > 1) return "mobile";
  if (/win/i.test(platform) || /windows/i.test(ua)) return "windows";
  if (/mac/i.test(platform) || /mac os x/i.test(ua)) return "mac";
  if (/linux|x11|cros/i.test(platform + " " + ua)) return "linux";
  return "unknown";
}

// Browsers report Intel on every Mac, so Apple Silicon is the default.
// Chromium browsers can tell us the real architecture.
async function guessMacArch() {
  try {
    const uaData = navigator.userAgentData;
    if (uaData && uaData.getHighEntropyValues) {
      const { architecture } = await uaData.getHighEntropyValues(["architecture"]);
      if (architecture === "x86") return "mac-x64";
    }
  } catch {
    // Not available: keep the default.
  }
  return "mac-arm64";
}

function applyHome(key, os) {
  const order = ["mac-arm64", "mac-x64", "windows"];
  const others = order.filter((k) => k !== key);
  for (const get of document.querySelectorAll("[data-get]")) {
    const primary = get.querySelector("[data-primary]");
    const note = get.querySelector("[data-note]");
    if (!primary || !note) continue;
    const dl = DOWNLOADS[key];
    primary.href = dl.href;
    primary.querySelector("[data-label]").textContent = dl.label;
    const forEl = note.querySelector("[data-for]");
    const alts = note.querySelectorAll("[data-alt]");
    forEl.textContent = os === "linux" ? "On Linux, run npx seamwell instead" : dl.note;
    others.forEach((k, i) => {
      if (!alts[i]) return;
      alts[i].href = DOWNLOADS[k].href;
      alts[i].textContent = DOWNLOADS[k].alt;
      alts[i].dataset.alt = k;
    });
  }
}

function applyDownloadPage(key) {
  for (const card of document.querySelectorAll(".dl[data-os]")) {
    const mine = card.dataset.os === key;
    card.classList.toggle("mine", mine);
    const btn = card.querySelector(".btn");
    if (btn) {
      btn.classList.toggle("primary", mine);
      btn.classList.toggle("tinted", !mine);
    }
  }
}

async function pickDownload() {
  const os = guessOS();
  let key = "mac-arm64";
  if (os === "windows") key = "windows";
  else if (os === "mac") key = await guessMacArch();
  applyHome(key, os);
  // Only claim "For this computer" when we actually know it's a Mac or a Windows PC.
  if (os === "mac" || os === "windows") applyDownloadPage(key);
  else applyDownloadPage(null);
}

function setUpCopy() {
  for (const btn of document.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copy;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        // Older browsers, or no clipboard permission: select the command so it can be copied by hand.
        const code = btn.parentElement.querySelector("code");
        if (code) {
          const range = document.createRange();
          range.selectNodeContents(code);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      if (!ok) return;
      btn.classList.add("copied");
      btn.setAttribute("aria-label", "Copied");
      clearTimeout(btn._t);
      btn._t = setTimeout(() => {
        btn.classList.remove("copied");
        btn.setAttribute("aria-label", "Copy " + text);
      }, 1600);
    });
  }
}

pickDownload();
setUpCopy();
