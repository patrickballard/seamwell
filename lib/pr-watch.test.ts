import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ATTEMPTS, ciKey, nextAction } from "./pr-watch";
import type { CiStatus, PrWatch, Thread } from "./types";

const failing = (...names: string[]): CiStatus => ({ state: "failing", checks: [...names.map((name) => ({ name, state: "fail" as const })), { name: "lint", state: "pass" }] });
const passing: CiStatus = { state: "passing", checks: [{ name: "test", state: "pass" }] };

function thread(pr: Partial<NonNullable<Thread["pr"]>>, watch: Partial<PrWatch> = {}): Thread {
  return {
    id: "w1",
    title: "x",
    agent: "claude",
    permission: "edits",
    repoPath: "/r",
    worktreePath: "/r",
    branch: "sw/x",
    baseRef: "b",
    createdAt: 0,
    updatedAt: 0,
    status: "idle",
    costUsd: 0,
    pr: { url: "u", number: 7, repo: "acme/app", state: "open", head: "c1", ...pr },
    watch: { on: true, autoPush: false, attempts: 0, prNumber: 7, ...watch },
  };
}

test("watch: a CI failure is acted on once per commit and set of failing checks", () => {
  const t = thread({ ci: failing("CI / test") });
  assert.equal(ciKey(t), "c1:CI / test");
  assert.equal(nextAction(t).action, "ci");
  assert.equal(nextAction(thread({ ci: failing("CI / test") }, { ciKey: "c1:CI / test" })).action, null, "already sent");
  assert.equal(nextAction(thread({ ci: failing("CI / test"), head: "c2" }, { ciKey: "c1:CI / test" })).action, "ci", "the fix was pushed and failed again");
  assert.equal(nextAction(thread({ ci: failing("CI / test", "CI / e2e") }, { ciKey: "c1:CI / test" })).action, "ci", "another check started failing");
  assert.equal(nextAction(thread({ ci: passing })).action, null);
  assert.equal(ciKey(thread({ ci: { state: "pending", checks: [] } })), undefined);
});

test("watch: only comments that arrived after it started, and weren't sent, count as new", () => {
  assert.equal(nextAction(thread({ comments: { pending: ["a", "b"] } }, { seen: ["a", "b"] })).action, null, "there before watching started");
  const t = thread({ comments: { pending: ["a", "c"], trusted: ["a", "c"] }, addressed: ["x"] }, { seen: ["a"] });
  assert.deepEqual(nextAction(t), { action: "comments", watch: t.watch, key: undefined, fresh: ["c"] });
  assert.equal(nextAction(thread({ comments: { pending: ["d"], trusted: [] } })).action, null, "a comment from someone without write access waits for you");
  assert.equal(nextAction(thread({ comments: { pending: ["c"] }, addressed: ["c"] })).action, null, "already sent by hand");
  assert.equal(nextAction(thread({ ci: failing("t"), comments: { pending: ["c"] } })).action, "ci", "CI first");
});

test(`watch: stops after ${MAX_ATTEMPTS} automatic attempts per pull request`, () => {
  assert.equal(nextAction(thread({ ci: failing("t") }, { attempts: MAX_ATTEMPTS - 1 })).action, "ci");
  assert.equal(nextAction(thread({ ci: failing("t") }, { attempts: MAX_ATTEMPTS })).action, "capped");
  assert.equal(nextAction(thread({ ci: passing }, { attempts: MAX_ATTEMPTS })).action, null, "nothing to do isn't a reason to stop");
  const fresh = nextAction(thread({ ci: failing("t"), number: 8 }, { attempts: MAX_ATTEMPTS, prNumber: 7 }));
  assert.equal(fresh.action, "ci", "a new pull request gets its own attempts");
  assert.equal(fresh.watch.attempts, 0);
});
