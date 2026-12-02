import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

// A data folder of its own, so other test files' connections don't show up here.
process.env.SEAMWELL_DATA = path.join(process.env.SEAMWELL_DATA ?? "", "cache-test");

/** A fake GitHub with a shared rate budget that every request spends. */
function fakeGitHub(budget: number) {
  const state = { remaining: budget, requests: 0 };
  const reset = String(Math.floor(Date.now() / 1000) + 50 * 60);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    state.requests++;
    const headers = { "content-type": "application/json", "x-ratelimit-limit": "60", "x-ratelimit-reset": reset };
    if (state.remaining <= 0) {
      return new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { ...headers, "x-ratelimit-remaining": "0" } });
    }
    state.remaining--;
    const h = { ...headers, "x-ratelimit-remaining": String(state.remaining) };
    const body = url.endsWith("/repos/o/r")
      ? { default_branch: "main", html_url: "https://github.com/o/r" }
      : url.includes("/pulls")
        ? []
        : { total_count: 1, workflow_runs: [{ id: 1, name: "CI", head_branch: "main", status: "completed", conclusion: "success", created_at: new Date().toISOString(), html_url: "#" }] };
    return new Response(JSON.stringify(body), { status: 200, headers: h });
  }) as typeof fetch;
  return state;
}

test("a low rate limit holds off Refresh, and a used-up one keeps the last good data", async () => {
  const config = await import("./config");
  const { board, connector, refreshOne } = await import("./service");
  const real = globalThis.fetch;
  const gh = connector("github")!;
  config.saveConfig(gh, { repo: "o/r", token: "" });
  try {
    // 3 requests a fetch and 13 to spend: after the first fetch 10 are left, so the board's own fetches are spread out.
    const api = fakeGitHub(13);
    const first = await board();
    assert.equal(first.snapshots[0].ok, true);
    assert.equal(api.requests, 3);

    // Refresh doesn't skip the cache while the budget is low.
    await board(true);
    assert.equal(api.requests, 3, "Refresh left GitHub alone");

    // Inspect's rerun of the one tool does, while there are requests left.
    await refreshOne(gh);
    await refreshOne(gh);
    assert.equal(api.requests, 9);
    assert.equal(api.remaining, 4);

    // Out of requests: the next rerun is refused at GitHub, and the card keeps the last good data.
    api.remaining = 0;
    const limited = await refreshOne(gh);
    assert.equal(limited?.ok, true, "the last good data is kept");
    assert.match(limited!.stale!.reason, /rate limit is used up/);
    assert.ok(limited!.metrics.length > 0);

    // Now marked as used up: not even Inspect sends another request before the reset.
    const before = api.requests;
    await refreshOne(gh);
    await board(true);
    assert.equal(api.requests, before);
  } finally {
    globalThis.fetch = real;
    config.deleteConfig(gh);
  }
});
