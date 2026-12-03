// Browser-safe. An example app to try, written the way the build prompt asks: it uses
// `window.seamwell` when it's there and sample data when it isn't.

export const EXAMPLE_APP = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Problems at a glance</title>
<style>
  :root { --bg:#fff; --card:#f5f5f7; --text:#1d1d1f; --muted:#6e6e73; --bad:#d70015; --warn:#b25000; --good:#248a3d; --info:#0066cc; }
  html[data-seamwell-theme="dark"] { --bg:#1c1c1e; --card:#2c2c2e; --text:#f5f5f7; --muted:#98989d; --bad:#ff6961; --warn:#ffb340; --good:#30d158; --info:#64d2ff; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font:14px/1.45 -apple-system, system-ui, sans-serif; }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { color:var(--muted); margin:0 0 20px; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(120px, 1fr)); gap:10px; margin-bottom:20px; }
  .tile { background:var(--card); border-radius:12px; padding:12px 14px; }
  .tile b { display:block; font-size:26px; font-variant-numeric:tabular-nums; }
  .tile span { color:var(--muted); font-size:12px; }
  ul { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
  li { background:var(--card); border-radius:10px; padding:10px 12px; display:flex; gap:10px; align-items:baseline; }
  .dot { width:8px; height:8px; border-radius:50%; flex:none; transform:translateY(-1px); }
  .t { flex:1; min-width:0; }
  .t small { display:block; color:var(--muted); }
  .svc { color:var(--muted); font-size:12px; text-transform:capitalize; }
  button { font:inherit; border:0; border-radius:8px; padding:4px 10px; background:var(--info); color:#fff; cursor:pointer; }
  .note { color:var(--muted); font-size:12px; margin-top:16px; }
</style>
</head>
<body>
<h1>Problems at a glance</h1>
<p class="sub" id="sub">Loading…</p>
<div class="tiles" id="tiles"></div>
<ul id="list"></ul>
<p class="note" id="note"></p>
<script>
const SAMPLE = [
  { id: "1", service: "sentry", tone: "bad", title: "TypeError: Cannot read properties of undefined (reading 'amount')", detail: "checkout.ts · 214 events, 38 users", at: Date.now() - 9e5 },
  { id: "2", service: "vercel", tone: "warn", title: "Last production deploy failed", detail: "Build error in app/pricing/page.tsx", at: Date.now() - 3.6e6 },
  { id: "3", service: "stripe", tone: "warn", title: "4 failed payments in 24 hours", at: Date.now() - 7.2e6 },
  { id: "4", service: "github", tone: "info", title: "2 pull requests waiting over 3 days", at: Date.now() - 8.6e7 },
];
const color = (t) => "var(--" + ({ bad: "bad", warn: "warn", good: "good" }[t] || "info") + ")";
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };

async function load() {
  const sw = window.seamwell;
  let items = SAMPLE, live = false;
  if (sw && sw.can("inbox")) { items = await sw.inbox(); live = true; }
  document.getElementById("sub").textContent = live ? "Live from Seamwell's inbox" : sw ? "Sample data: let this app read Problems to see yours." : "Sample data (open it in Seamwell to see yours).";
  const count = (t) => items.filter((i) => i.tone === t).length;
  document.getElementById("tiles").innerHTML = [["bad", "Urgent"], ["warn", "Warnings"], ["info", "FYI"]]
    .map(([t, l]) => '<div class="tile"><b style="color:' + color(t) + '">' + count(t) + "</b><span>" + l + "</span></div>").join("");
  const list = document.getElementById("list");
  list.textContent = "";
  for (const i of items.slice(0, 12)) {
    const li = document.createElement("li");
    li.innerHTML = '<span class="dot"></span><div class="t"><span class="title"></span><small></small></div><span class="svc"></span>';
    li.querySelector(".dot").style.background = color(i.tone);
    li.querySelector(".title").textContent = i.title;
    li.querySelector("small").textContent = [i.detail, ago(i.since || i.at)].filter(Boolean).join(" · ");
    li.querySelector(".svc").textContent = i.service;
    if (sw && sw.can("start") && (i.tone === "bad" || i.tone === "warn") && !i.fix) {
      const b = document.createElement("button");
      b.textContent = "Fix";
      b.onclick = () => sw.startThread({ title: i.title, prompt: "Investigate and fix this production problem: " + i.title + (i.detail ? "\\n\\n" + i.detail : "") });
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  if (sw) {
    const seen = ((await sw.storage.get("opened")) || 0) + 1;
    await sw.storage.set("opened", seen);
    document.getElementById("note").textContent = "Opened " + seen + (seen === 1 ? " time" : " times") + " (saved with seamwell.storage).";
  }
}
load().catch((e) => { document.getElementById("sub").textContent = "Couldn't load: " + e.message; });
</script>
</body>
</html>
`;
