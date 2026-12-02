import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./store";

/**
 * Demo mode's sample app: a tiny repo containing the bug the demo board describes (the pricing
 * refactor renamed `priceId`, and checkout still reads it). Fix with agent runs against it, so the
 * whole flow can be tried for real: worktree, approval, diff, tests. Created once in the demo data folder.
 */
export const DEMO_REPO = path.join(DATA_DIR, "demo", "acme-web");

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "acme-web", private: true, type: "module", scripts: { test: "node --test --experimental-strip-types lib/" } }, null, 2) + "\n",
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

export function ensureDemoRepo(): string {
  if (ready && fs.existsSync(path.join(DEMO_REPO, ".git"))) return DEMO_REPO;
  if (!fs.existsSync(path.join(DEMO_REPO, ".git"))) {
    fs.rmSync(DEMO_REPO, { recursive: true, force: true });
    for (const [f, body] of Object.entries({ ...FILES, "lib/pricing.ts": BEFORE })) {
      fs.mkdirSync(path.dirname(path.join(DEMO_REPO, f)), { recursive: true });
      fs.writeFileSync(path.join(DEMO_REPO, f), body);
    }
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", DEMO_REPO, "-c", "user.name=Sam Rivera", "-c", "user.email=sam@acme.example", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "Add checkout");
    fs.writeFileSync(path.join(DEMO_REPO, "lib/pricing.ts"), AFTER);
    git("commit", "-qam", "refactor pricing table\n\nMove plan data into one table.");
  }
  ready = true;
  return DEMO_REPO;
}
