import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gitBin } from "./git-safe";
import { DATA_DIR } from "./store";

/**
 * Demo mode's sample app: a tiny repo containing the bug the demo board describes (the pricing
 * refactor renamed `priceId`, and checkout still reads it). Fix with agent runs against it, so the
 * whole flow can be tried for real: worktree, approval, diff, tests. Created once in the demo data folder.
 */
export const DEMO_REPO = path.join(DATA_DIR, "demo", "acme-web");

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "acme-web", private: true, type: "module", scripts: { test: "node --test --experimental-strip-types lib/*.test.ts" } }, null, 2) + "\n",
  "README.md": "# acme-web\n\nSample app for Seamwell's demo. Checkout is broken after the pricing refactor.\n",
  "lib/checkout.ts": `import { PLANS } from "./pricing.ts";

type Plan = (typeof PLANS)[keyof typeof PLANS];

export function lineItems(plan: Plan, quantity = 1) {
  if (!plan) throw new Error("Unknown plan");
  return [{ price: plan.priceId, quantity }];
}
`,
  "app/api/checkout/route.ts": `import { PLANS } from "../../../lib/pricing.ts";
import { lineItems } from "../../../lib/checkout.ts";

export async function POST(req: Request) {
  const body = await req.json();
  const plan = PLANS[body.plan as keyof typeof PLANS];
  return Response.json({ items: lineItems(plan, body.seats) });
}
`,
};

const BEFORE = `export const PLANS = {
  pro: { priceId: "price_pro_m", amount: 2900 },
  team: { priceId: "price_team_m", amount: 9900 },
};
`;
const AFTER = `export const PLANS = {
  pro: { stripePriceId: "price_pro_m", amount: 2900, seats: 1 },
  team: { stripePriceId: "price_team_m", amount: 9900, seats: 5 },
};
`;

let ready = false;

/** An earlier fix thread's branch in the demo repo (see lib/triage/demo.ts), so its diff stat is real. */
export const DEMO_OLD_BRANCH = "sw/fix-checkout-price-demo0old";

const OLD_FIX_CHECKOUT = `import { PLANS } from "./pricing.ts";

type Plan = (typeof PLANS)[keyof typeof PLANS];

export function lineItems(plan: Plan, quantity = 1) {
  if (!plan) throw new Error("Unknown plan");
  if (!plan.priceId) throw new Error("This plan has no price");
  return [{ price: plan.priceId, quantity }];
}
`;
const OLD_FIX_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { lineItems } from "./checkout.ts";

test("a plan without a price fails with a clear error", () => {
  assert.throws(() => lineItems({ amount: 2900 } as never), /no price/);
});

test("a plan with a price becomes one line item", () => {
  assert.deepEqual(lineItems({ priceId: "price_pro_m", amount: 2900 }), [{ price: "price_pro_m", quantity: 1 }]);
});
`;

/**
 * Demo only: the branch an earlier fix thread left behind, cut from the first commit. Built in a
 * throwaway worktree so the main checkout is never touched. Returns the branch and its base commit.
 */
export function ensureDemoFixBranch(repo = DEMO_REPO): { branch: string; base: string } | undefined {
  const git = (...a: string[]) =>
    execFileSync(gitBin(), ["-C", repo, "-c", "user.name=Sam Rivera", "-c", "user.email=sam@acme.example", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }).trim();
  try {
    const base = git("rev-list", "--max-parents=0", "HEAD").split("\n")[0];
    try {
      git("rev-parse", "--verify", "-q", `refs/heads/${DEMO_OLD_BRANCH}`);
      return { branch: DEMO_OLD_BRANCH, base };
    } catch {}
    const tmp = path.join(path.dirname(repo), ".old-fix");
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    git("worktree", "prune");
    git("worktree", "add", "-q", "-b", DEMO_OLD_BRANCH, tmp, base);
    fs.writeFileSync(path.join(tmp, "lib/checkout.ts"), OLD_FIX_CHECKOUT);
    fs.writeFileSync(path.join(tmp, "lib/checkout.test.ts"), OLD_FIX_TEST);
    execFileSync(gitBin(), ["-C", tmp, "-c", "user.name=Seamwell", "-c", "user.email=seamwell@localhost", "-c", "commit.gpgsign=false", "add", "-A"]);
    execFileSync(gitBin(), ["-C", tmp, "-c", "user.name=Seamwell", "-c", "user.email=seamwell@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "Fail clearly when a plan has no price"]);
    git("worktree", "remove", "--force", tmp);
    return { branch: DEMO_OLD_BRANCH, base };
  } catch {
    return undefined;
  }
}

export function ensureDemoRepo(): string {
  if (ready && fs.existsSync(path.join(DEMO_REPO, ".git"))) return DEMO_REPO;
  if (!fs.existsSync(path.join(DEMO_REPO, ".git"))) {
    fs.rmSync(DEMO_REPO, { recursive: true, force: true, maxRetries: 5 });
    for (const [f, body] of Object.entries({ ...FILES, "lib/pricing.ts": BEFORE })) {
      fs.mkdirSync(path.dirname(path.join(DEMO_REPO, f)), { recursive: true });
      fs.writeFileSync(path.join(DEMO_REPO, f), body);
    }
    const git = (...a: string[]) =>
      execFileSync(gitBin(), ["-C", DEMO_REPO, "-c", "user.name=Sam Rivera", "-c", "user.email=sam@acme.example", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "Add checkout");
    fs.writeFileSync(path.join(DEMO_REPO, "lib/pricing.ts"), AFTER);
    git("commit", "-qam", "refactor pricing table\n\nMove plan data into one table.");
  }
  ready = true;
  return DEMO_REPO;
}
