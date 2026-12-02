import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_TTL_MS, exhausted, paceMs } from "./pace";
import type { CallRecord } from "./types";

const now = 1_800_000_000_000;
const call = (remaining?: number, resetIn = 50 * 60_000): CallRecord => ({
  method: "GET",
  url: "https://api.github.com/x",
  ms: 90,
  ok: true,
  ...(remaining === undefined ? {} : { rate: { remaining, limit: 60, reset: now + resetIn } }),
});

test("a minute when there's no rate information or plenty left", () => {
  assert.equal(paceMs([call(), call()], now), BASE_TTL_MS);
  assert.equal(paceMs([call(4900), call(4899), call(4898)], now), BASE_TTL_MS);
});

test("GitHub without a token: spreads the fetches out until the reset", () => {
  // 3 calls a fetch, 25 left, resets in 50 minutes: 80% of 25 is 20, so 6 fetches, about 8.3 minutes apart.
  const ms = paceMs([call(27), call(26), call(25)], now);
  assert.equal(ms, Math.ceil((50 * 60_000) / 6));
  // A full hour's budget at 3 calls a fetch still can't refresh every minute.
  assert.ok(paceMs([call(60, 60 * 60_000), call(59, 60 * 60_000), call(58, 60 * 60_000)], now) > BASE_TTL_MS);
});

test("waits for the reset when there isn't enough left for a fetch", () => {
  const calls = [call(3), call(2), call(1)];
  assert.equal(paceMs(calls, now), 50 * 60_000);
  assert.equal(exhausted(calls, now), true);
  assert.equal(exhausted([call(30), call(29), call(28)], now), false);
});

test("a reset in the past is ignored", () => {
  const calls = [call(1, -1000)];
  assert.equal(paceMs(calls, now), BASE_TTL_MS);
  assert.equal(exhausted(calls, now), false);
});
