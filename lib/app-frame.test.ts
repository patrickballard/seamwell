import assert from "node:assert/strict";
import { test } from "node:test";
import { appCsp, bridgeScript, detectKind, framePage, hostCsp, hostPage, importMap, importsOf, titleOf, unsupportedImports } from "./app-frame";
import { EXAMPLE_APP } from "./app-examples";

const CLAUDE_REACT = `import React, { useState } from 'react';
import { LineChart, Line } from 'recharts';
import { Camera } from "lucide-react";

export default function RevenueDashboard() {
  const [n, setN] = useState(0);
  return <div className="p-4"><Camera /><button onClick={() => setN(n + 1)}>{n}</button></div>;
}`;

test("detectKind: HTML pages and fragments, React components with or without imports", () => {
  assert.equal(detectKind("<!DOCTYPE html><html><body>hi</body></html>"), "html");
  assert.equal(detectKind("<!-- made by ChatGPT -->\n<div class='x'>hi</div>"), "html");
  assert.equal(detectKind(CLAUDE_REACT), "react");
  assert.equal(detectKind("const App = () => <div>hi</div>;\nexport default App;"), "react");
  assert.equal(detectKind(EXAMPLE_APP), "html");
});

test("titleOf: the page title, or the component name split into words", () => {
  assert.equal(titleOf("<html><head><title>Churn watch</title></head></html>"), "Churn watch");
  assert.equal(titleOf(CLAUDE_REACT), "Revenue Dashboard");
  assert.equal(titleOf("const A = () => null;\nexport default SpendTracker;"), "Spend Tracker");
  assert.equal(titleOf("<div>no title</div>"), undefined);
});

test("importMap: React pinned once, npm imports from esm.sh sharing it, local aliases refused", () => {
  assert.deepEqual(importsOf(CLAUDE_REACT).sort(), ["lucide-react", "react", "recharts"]);
  const map = importMap(CLAUDE_REACT);
  assert.equal(map.react, "https://esm.sh/react@18.3.1");
  assert.equal(map["react/jsx-runtime"], "https://esm.sh/react@18.3.1/jsx-runtime");
  assert.equal(map.recharts, "https://esm.sh/recharts?external=react,react-dom");
  const shadcn = `import { Card } from "@/components/ui/card";\nimport x from "lodash";\nexport default function A() { return null }`;
  assert.deepEqual(unsupportedImports(shadcn), ["@/components/ui/card"]);
  assert.equal(importMap(shadcn)["@/components/ui/card"], undefined);
});

test("appCsp: always sandboxed with an opaque origin; an app that reads data can't contact other sites", () => {
  const open = appCsp([]);
  assert.match(open, /^sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups/);
  assert.doesNotMatch(open, /allow-same-origin/);
  assert.match(open, /connect-src https:/);
  assert.match(open, /frame-ancestors 'self'/);
  const reads = appCsp(["inbox", "start"]);
  assert.doesNotMatch(reads, /allow-same-origin|allow-popups/);
  assert.match(reads, /connect-src 'none'/);
  assert.match(reads, /img-src data: blob:;/);
  assert.match(reads, /form-action 'none'/);
  // Asking to start threads alone reads nothing, so it doesn't lock the app down.
  assert.match(appCsp(["start"]), /connect-src https:/);
});

test("framePage: the bridge runs before the app's own code, in every shape of page", () => {
  const full = framePage({ kind: "html", source: '<!doctype html><html lang="en"><head><title>T</title></head><body><script>seamwell.inbox()</script></body></html>', name: "T", scopes: ["inbox"] });
  assert.ok(full.indexOf("window.seamwell = seamwell") < full.indexOf("<title>T"));
  assert.ok(full.startsWith('<!doctype html><html lang="en"><head><script>'));
  const noHead = framePage({ kind: "html", source: "<html><body>x</body></html>", name: "T", scopes: [] });
  assert.match(noHead, /^<html><head><script>/);
  const fragment = framePage({ kind: "html", source: "<div>x</div>", name: "T", scopes: [] });
  assert.match(fragment, /^<!doctype html><html><head>.*<script>/s);
  assert.match(fragment, /<body><div>x<\/div><\/body>/);
  const react = framePage({ kind: "react", source: CLAUDE_REACT, name: "Revenue", scopes: [] });
  assert.ok(react.indexOf("window.seamwell") < react.indexOf("babel.min.js"));
  assert.match(react, /<script type="importmap">/);
});

test("framePage: code can't break out of the script it's embedded in", () => {
  const evil = `export default function A() { return <div>{"</script><script>alert(1)</script>"}</div> }`;
  const page = framePage({ kind: "react", source: evil, name: "</title><script>x</script>", scopes: [] });
  assert.equal(page.match(/<\/script><script>alert/g), null);
  assert.doesNotMatch(page, /<title><\/title><script>x/);
  assert.doesNotMatch(bridgeScript({ name: "</script><b>", scopes: [] }), /<\/script><b>/);
});

test("hostPage: one frame, pinned by frame-src, relaying only its own frame's messages", () => {
  const code = hostPage({ src: "/api/apps/ab12cd34/frame?v=1", title: "Spend" });
  assert.match(code, /<iframe id="app" src="\/api\/apps\/ab12cd34\/frame\?v=1"/);
  assert.doesNotMatch(code, /sandbox=/);
  assert.match(code, /e\.source === child\.contentWindow/);
  assert.match(code, /e\.origin === location\.origin/);
  const link = hostPage({ src: 'https://x.dev/"><script>alert(1)</script>', title: "<b>", sandbox: "allow-scripts allow-same-origin" });
  assert.doesNotMatch(link, /<script>alert/);
  assert.doesNotMatch(link, /<b>/);
  assert.match(link, /sandbox="allow-scripts allow-same-origin"/);
  const csp = hostCsp("http://127.0.0.1:3100/api/apps/ab12cd34/frame");
  assert.match(csp, /frame-src http:\/\/127\.0\.0\.1:3100\/api\/apps\/ab12cd34\/frame;/);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'self'/);
});
