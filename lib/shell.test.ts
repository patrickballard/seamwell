import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fuzzyScore, rank, scoreFields } from "./fuzzy";
import { scanLines } from "./jsonl";
import { LIMITS, searchThreads, snippet } from "./search";
import { BY_ID, canonical, clashes, findShortcut, formatBinding, matches, SHORTCUTS, type Scope } from "./shortcuts";
import type { Thread, ThreadEvent } from "./types";
import { aggregate, claudeModel, claudeTokens, codexTokens, dayKey, modelFromStatus, type Turn } from "./usage";
import { turnsFor } from "./usage-store";

// ---------- Shortcuts ----------

const key = (k: string, code: string, mods: Partial<{ meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }> = {}) => ({
  key: k,
  code,
  metaKey: !!mods.meta,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
});

test("shortcuts: no two actions share a binding where both can fire, on a Mac or elsewhere", () => {
  assert.deepEqual(clashes(true), []);
  assert.deepEqual(clashes(false), []);
});

test("shortcuts: every binding parses, and ids are unique", () => {
  assert.equal(new Set(SHORTCUTS.map((s) => s.id)).size, SHORTCUTS.length);
  for (const s of SHORTCUTS) for (const b of s.keys) assert.ok(canonical(b, true));
  assert.throws(() => canonical("hyper+k", true));
});

test("shortcuts: none use keys the browser keeps for itself", () => {
  const reserved = ["meta+n", "meta+t", "meta+w", "meta+q", "meta+r", "meta+l", "meta+shift+n", "meta+shift+t", "meta+alt+i", "meta+alt+j", "meta+alt+u", "meta+alt+c"];
  for (const s of SHORTCUTS) for (const b of s.keys) assert.ok(!reserved.includes(canonical(b, true)), `${s.id} uses ${b}`);
  const reservedPc = ["ctrl+n", "ctrl+t", "ctrl+w", "ctrl+r", "ctrl+l", "ctrl+shift+n", "ctrl+shift+t", "ctrl+shift+i", "ctrl+shift+j", "ctrl+shift+p", "ctrl+shift+a", "ctrl+shift+e"];
  for (const s of SHORTCUTS) for (const b of s.keys) assert.ok(!reservedPc.includes(canonical(b, false)), `${s.id} uses ${b}`);
});

test("shortcuts: mod is ⌘ on a Mac and Ctrl elsewhere", () => {
  assert.ok(matches("mod+k", key("k", "KeyK", { meta: true }), true));
  assert.ok(!matches("mod+k", key("k", "KeyK", { ctrl: true }), true));
  assert.ok(matches("mod+k", key("k", "KeyK", { ctrl: true }), false));
  assert.ok(!matches("mod+k", key("k", "KeyK", { meta: true }), false));
  assert.ok(!matches("mod+k", key("k", "KeyK", { meta: true, shift: true }), true));
  assert.equal(formatBinding("mod+alt+n", true), "⌥⌘N");
  assert.equal(formatBinding("mod+alt+n", false), "Ctrl+Alt+N");
  assert.equal(formatBinding("mod+shift+d", true), "⇧⌘D");
});

test("shortcuts: ⌥ combinations match the physical key, punctuation matches the character", () => {
  // ⌥⌘N types "˜" on a Mac.
  assert.ok(matches("mod+alt+n", key("˜", "KeyN", { meta: true, alt: true }), true));
  // "?" is Shift-/ on a US layout and something else elsewhere: match the character.
  assert.ok(matches("?", key("?", "Slash", { shift: true }), true));
  assert.ok(matches("?", key("?", "Minus", { shift: true }), false));
  assert.ok(!matches("/", key("?", "Slash", { shift: true }), true));
  assert.ok(matches("/", key("/", "Slash"), true));
  assert.ok(matches("mod+/", key("/", "Slash", { meta: true }), true));
  assert.ok(matches("mod+1", key("1", "Digit1", { meta: true }), true));
  assert.ok(matches("mod+alt+arrowup", key("ArrowUp", "ArrowUp", { meta: true, alt: true }), true));
});

test("shortcuts: scopes and text fields decide what fires", () => {
  const all = new Set<Scope>(["global", "thread"]);
  assert.equal(findShortcut(key("d", "KeyD", { meta: true, shift: true }), true, all, true)?.shortcut.id, "thread.toggleChanges");
  assert.equal(findShortcut(key("d", "KeyD", { meta: true, shift: true }), true, new Set<Scope>(["global"]), false), null);
  // Single keys never fire while typing.
  assert.equal(findShortcut(key("?", "Slash", { shift: true }), true, all, true), null);
  assert.equal(findShortcut(key("?", "Slash", { shift: true }), true, all, false)?.shortcut.id, "shortcuts.open");
  // A and D only on an approval card.
  assert.equal(findShortcut(key("a", "KeyA"), true, all, false), null);
  assert.equal(findShortcut(key("a", "KeyA"), true, new Set<Scope>(["approval"]), false)?.shortcut.id, "approval.approve");
  // Listed-only entries are never dispatched.
  assert.equal(findShortcut(key("Enter", "Enter", { meta: true }), true, all, true), null);
  assert.equal(BY_ID["thread.send"].scope, "field");
});

// ---------- Fuzzy matching ----------

test("fuzzy: word starts beat substrings beat scattered letters", () => {
  const start = fuzzyScore("thr", "New thread")!;
  const mid = fuzzyScore("hre", "New thread")!;
  const scattered = fuzzyScore("nwthr", "New thread")!;
  assert.ok(start > mid && mid > scattered && scattered > 0);
  assert.equal(fuzzyScore("xyz", "New thread"), null);
  // One stray letter isn't a match, and nor are letters spread across a sentence.
  assert.equal(fuzzyScore("q", "New thread"), null);
  assert.equal(fuzzyScore("pricing", "acme/invoice-summariser: 9.4% of predictions failing"), null);
  assert.equal(fuzzyScore("", "anything"), 0);
});

test("fuzzy: every word must match, in any field", () => {
  assert.ok(scoreFields("fix checkout", ["Fix the checkout bug"]) !== null);
  assert.equal(scoreFields("fix stripe", ["Fix the checkout bug"]), null);
  assert.ok(scoreFields("checkout sw/fix", ["Fix the checkout bug", "sw/fix-checkout-1a2b"]) !== null);
  // Names count more than aliases.
  assert.ok(scoreFields("usage", ["Usage"])! > scoreFields("usage", ["Spend", "usage"])!);
});

test("fuzzy: rank keeps the caller's order for ties and applies boosts", () => {
  const items = ["Board", "Settings", "Keyboard shortcuts"];
  assert.deepEqual(rank("board", items, (s) => [s]), ["Board", "Keyboard shortcuts"]);
  assert.deepEqual(rank("", items, (s) => [s]), items);
  assert.deepEqual(rank("", items, (s) => [s], (s) => (s === "Settings" ? 1 : 0)), ["Settings", "Board", "Keyboard shortcuts"]);
});

// ---------- JSON-lines scanning and search ----------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sw-shell-"));
const line = (e: Partial<ThreadEvent>) => `${JSON.stringify(e)}\n`;

function thread(id: string, over: Partial<Thread> = {}): Thread {
  return {
    id,
    title: `Thread ${id}`,
    agent: "claude",
    permission: "ask",
    repoPath: "/code/app",
    worktreePath: `/wt/${id}`,
    branch: `sw/task-${id}`,
    baseRef: "abc",
    createdAt: 1,
    updatedAt: 1,
    status: "idle",
    costUsd: 0,
    ...over,
  };
}

test("jsonl: decodes only lines with the given prefixes, skips huge ones, and leaves a partial last line", () => {
  const f = path.join(tmp, "scan.jsonl");
  const huge = "x".repeat(300_000);
  fs.writeFileSync(f, line({ kind: "tool_result", output: huge }) + line({ kind: "user", text: "hello" }) + '{"kind":"user","text":"half');
  const seen: string[] = [];
  const r = scanLines(f, (l) => void seen.push(JSON.parse(l).text), { prefixes: ['{"kind":"user"'] });
  assert.deepEqual(seen, ["hello"]);
  // Resumes at the partial line, not past it.
  assert.equal(r.end, fs.readFileSync(f).lastIndexOf('{"kind":"user","text":"half'));
  const capped = scanLines(f, () => {}, { maxBytes: 1000 });
  assert.ok(capped.stopped && capped.bytes <= 1000 && capped.end === 0);
});

test("search: titles, branches and PR numbers come from the index", () => {
  const threads = [thread("a1", { title: "Fix checkout crash", updatedAt: 5 }), thread("b2", { branch: "sw/stripe-retry-b2", updatedAt: 9 }), thread("c3", { pr: { url: "u", number: 42, repo: "o/r", state: "open" } })];
  const none = () => path.join(tmp, "missing.jsonl");
  assert.deepEqual(searchThreads("checkout", threads, { fileFor: none }).hits.map((h) => [h.threadId, h.field]), [["a1", "title"]]);
  assert.deepEqual(searchThreads("stripe retry", threads, { fileFor: none }).hits.map((h) => h.field), ["branch"]);
  assert.deepEqual(searchThreads("#42", threads, { fileFor: none }).hits.map((h) => [h.threadId, h.field]), [["c3", "pr"]]);
  assert.deepEqual(searchThreads("   ", threads, { fileFor: none }).hits, []);
});

test("search: message text, newest thread first, one hit per thread, capped by limit", () => {
  const ids = Array.from({ length: 8 }, (_, i) => `m${i}`);
  for (const id of ids) {
    fs.writeFileSync(
      path.join(tmp, `${id}.jsonl`),
      line({ kind: "tool_result", output: "token refresh" }) + line({ kind: "user", text: "Please fix the token refresh race in auth.ts" }) + line({ kind: "text", text: "The token refresh is fixed." }),
    );
  }
  const threads = ids.map((id, i) => thread(id, { updatedAt: i }));
  const fileFor = (id: string) => path.join(tmp, `${id}.jsonl`);
  const r = searchThreads("Token Refresh", threads, { fileFor, limit: 3 });
  assert.deepEqual(r.hits.map((h) => h.threadId), ["m7", "m6", "m5"]);
  assert.equal(r.hits[0].field, "message");
  assert.equal(r.hits[0].from, "you");
  assert.match(r.hits[0].snippet!, /token refresh race/);
  // Limits are clamped.
  assert.equal(searchThreads("token", threads, { fileFor, limit: 10_000 }).hits.length, ids.length);
  assert.ok(LIMITS.maxLimit <= 50);
});

test("search: stops at the byte budget and says the search was partial", () => {
  const big = path.join(tmp, "big.jsonl");
  fs.writeFileSync(big, line({ kind: "text", text: "a".repeat(50_000) }).repeat(20) + line({ kind: "text", text: "needle at the end" }));
  const threads = [thread("big")];
  const fileFor = () => big;
  const capped = searchThreads("needle", threads, { fileFor, perFileBytes: 100_000 });
  assert.deepEqual(capped.hits, []);
  assert.equal(capped.partial, true);
  const total = searchThreads("needle", threads, { fileFor, totalBytes: 10_000 });
  assert.equal(total.partial, true);
  const full = searchThreads("needle", threads, { fileFor });
  assert.equal(full.hits.length, 1);
  assert.equal(full.partial, false);
});

test("search: snippets are one line around the match", () => {
  assert.equal(snippet("short\ntext", "text"), "short text");
  const s = snippet(`${"word ".repeat(40)}needle ${"tail ".repeat(40)}`, "needle", 40);
  assert.ok(s.startsWith("…") && s.endsWith("…") && s.includes("needle") && s.length <= 42);
});

// ---------- Usage ----------

test("usage: token and model parsing per agent", () => {
  assert.deepEqual(claudeTokens({ input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }), { input: 1110, output: 50, cached: 1000 });
  assert.equal(claudeTokens(null), undefined);
  assert.deepEqual(codexTokens({ input_tokens: 500, cached_input_tokens: 300, output_tokens: 20 }), { input: 500, output: 20, cached: 300 });
  assert.equal(claudeModel({ "claude-haiku": { costUSD: 0.01 }, "claude-sonnet": { costUSD: 0.4 } }), "claude-sonnet");
  assert.equal(modelFromStatus("Claude Code started · claude-sonnet-4-5"), "claude-sonnet-4-5");
  assert.equal(modelFromStatus("Codex started"), undefined);
});

test("usage: totals by day, by agent and model, and the top 10 threads", () => {
  const now = new Date(2026, 11, 2, 15, 0).getTime();
  const day = 86_400_000;
  const turns: Turn[] = [
    { threadId: "a", ts: now - 1000, agent: "claude", model: "sonnet", costUsd: 0.5, tokens: { input: 1000, output: 100 } },
    { threadId: "a", ts: now - day, agent: "claude", model: "sonnet", costUsd: 0.25, tokens: { input: 500, output: 50 } },
    { threadId: "b", ts: now - 2 * day, agent: "codex", tokens: { input: 2000, output: 200 } },
    // Outside the 30-day window: all-time only.
    { threadId: "c", ts: now - 40 * day, agent: "claude", model: "opus", costUsd: 9 },
  ];
  for (let i = 0; i < 12; i++) turns.push({ threadId: `t${i}`, ts: now - 3 * day, agent: "claude", model: "sonnet", costUsd: 0.01 * (i + 1) });
  const r = aggregate(turns, [{ id: "a", title: "Fix checkout", agent: "claude" }], now);
  assert.equal(r.days.length, 30);
  assert.equal(r.days[29].date, dayKey(now));
  assert.equal(r.days[29].costUsd, 0.5);
  assert.equal(r.days[28].tokens, 550);
  assert.equal(r.days[27].unpriced, 1);
  assert.equal(r.totals.turns, 15);
  assert.ok(Math.abs(r.totals.costUsd - (0.75 + 0.78)) < 1e-9);
  assert.equal(r.allTime.turns, 16);
  assert.ok(Math.abs(r.allTime.costUsd - (9 + 0.75 + 0.78)) < 1e-9);
  assert.deepEqual(r.byModel.map((m) => `${m.agent}/${m.model}`), ["claude/sonnet", "codex/"]);
  assert.equal(r.byModel[1].unpriced, 1);
  assert.equal(r.byThread.length, 10);
  assert.equal(r.byThread[0].id, "a");
  assert.equal(r.byThread[0].title, "Fix checkout");
  assert.ok(!r.byThread.some((t) => t.id === "c"));
});

test("usage: reads turns from a log once, then only what was appended", () => {
  const f = path.join(tmp, "usage.jsonl");
  fs.writeFileSync(f, line({ kind: "status", text: "Claude Code started · claude-x", ts: 1 }) + line({ kind: "tool_result", output: "big", ts: 2 }) + line({ kind: "result", costUsd: 0.1, ts: 3 }));
  const t = { id: "u1", agent: "claude" as const };
  assert.deepEqual(turnsFor(t, f).map((x) => [x.model, x.costUsd]), [["claude-x", 0.1]]);
  fs.appendFileSync(f, line({ kind: "result", ts: 4, model: "claude-y", tokens: { input: 1, output: 2 } }));
  const again = turnsFor(t, f);
  assert.deepEqual(again.map((x) => [x.model, x.costUsd, x.tokens?.output]), [["claude-x", 0.1, undefined], ["claude-y", undefined, 2]]);
});
