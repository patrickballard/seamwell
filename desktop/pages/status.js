// Fills in the status page from its query string: ?state=starting, or ?state=problem&title=…&message=…&detail=…&action=restart|git
const q = new URLSearchParams(location.search);
const desk = window.seamwellDesktop;
const $ = (id) => document.getElementById(id);

function button(label, onClick, primary = false) {
  const b = document.createElement("button");
  b.className = primary ? "btn primary" : "btn";
  b.textContent = label;
  b.onclick = onClick;
  $("actions").appendChild(b);
  return b;
}

if (q.get("state") === "problem") {
  document.title = "Seamwell";
  $("title").textContent = q.get("title") || "Something went wrong";
  $("message").textContent = q.get("message") || "";
  $("spinner").hidden = true;
  const detail = (q.get("detail") || "").trim();
  if (detail) {
    $("detail").textContent = detail;
    $("detail").hidden = false;
  }
  $("actions").hidden = false;
  if (q.get("action") === "git") {
    const isWin = navigator.userAgent.includes("Windows");
    button(isWin ? "Get Git for Windows" : "How to install git", () => desk?.open(isWin ? "https://git-scm.com/download/win" : "https://git-scm.com/download/mac"), true);
    button("Try again", () => desk?.retry());
  } else {
    button("Restart Seamwell", () => desk?.retry(), true).focus();
    button("Report a problem", () => desk?.open("https://github.com/patrickballard/seamwell/issues/new"));
  }
  button("Quit", () => desk?.quit());
  desk?.info().then((i) => {
    if (!i) return;
    $("foot").textContent = `Seamwell ${i.version} · full log: ${i.log}`;
    $("foot").hidden = false;
  });
}
