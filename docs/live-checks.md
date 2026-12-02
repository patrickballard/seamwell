# Live checks

The unit tests check every connector against sample responses shaped like each API's documentation. That shows the code is right *for the documented format*, not that the real API still matches it. Live checks close that gap: every night, CI runs the connectors against real test accounts, plants a known problem in each one first, and fails if Seamwell can't see the problem.

A tool is marked **Verified** (`verified: true` in `lib/board/catalog.ts`) once it has passed live checks against a real account. Until then it shows as **Beta** in the app and in [tools.md](tools.md).

## What a check catches

| Check | Catches |
| --- | --- |
| The connector runs without an error | Expired tokens, renamed endpoints, scopes that changed |
| Responses match the fields Seamwell reads (`lib/board/shape.ts`) | A changed response format, before it becomes wrong numbers |
| No numbers come out as `NaN`, and every date parses | Formats that changed without breaking the check above |
| Response structure matches the saved baseline (`scripts/live/baselines/`) | Fields that were removed or changed type, even ones Seamwell doesn't read yet. New fields show up as notes. |
| The planted problem appears in the inbox (seeded runs) | Detection logic that no longer fires on a real failure |
| Rate-limit headroom | Connectors that use too much of a plan's request budget |

The baselines hold structure only (field names and types, never values), so they are safe to commit.

## Run it locally

Give each tool's settings as JSON in `SEAMWELL_LIVE_<TOOL>`. The keys are listed at the end of [tools.md](tools.md#settings-for-live-checks). Tools without settings are skipped.

```bash
SEAMWELL_LIVE_GITHUB='{"repo":"nodejs/node"}' npm run live:check
```

GitHub needs no token for a public repository, so that's a quick way to see it work. Add `--update-baselines` to save today's response structures as the baseline, and `--report live.json` to keep the results. `SEAMWELL_LIVE_ONLY=github,sentry` limits a run to some tools.

## Set up the nightly run

The workflow is [.github/workflows/live.yml](../.github/workflows/live.yml). It reads repository secrets, so it only does anything in a repository where they're set. Use test accounts or free plans throughout: the seed step writes to them.

### 1. The canary repository (GitHub and Vercel)

Copy [scripts/live/canary](../scripts/live/canary) into a new private repository, for example `seamwell-canary`. Its workflow and its build both fail on purpose.

- **GitHub.** Create a fine-grained token for the canary repository only:
  - A read-only token (Metadata, Pull requests and Actions: read) for the check: `SEAMWELL_LIVE_GITHUB` = `{"repo":"you/seamwell-canary","token":"github_pat_…"}`
  - A second token with Actions: read and write for the seed step: `SEAMWELL_SEED_GITHUB` = `{"repo":"you/seamwell-canary","token":"github_pat_…"}`
- **Vercel.** Import the canary repository into Vercel as a new project. Its first build fails, which is expected.
  - Under Project Settings → Git → Deploy Hooks, create a hook for the `main` branch: `SEAMWELL_SEED_VERCEL_HOOK` = the hook URL
  - A token scoped to that team: `SEAMWELL_LIVE_VERCEL` = `{"project":"seamwell-canary","team":"team_…","token":"…"}`

### 2. Sentry

Create a project called `seamwell-canary` on the free plan.

- `SEAMWELL_SEED_SENTRY_DSN` = the project's DSN (Project Settings → Client Keys). The seed sends one fatal error with a fixed message, so it lands on the same issue every night.
- `SEAMWELL_LIVE_SENTRY` = `{"org":"…","project":"seamwell-canary","token":"sntrys_…"}`, using a token with `org:read`, `project:read` and `event:read`.

### 3. Stripe

Use a separate Stripe account, or a sandbox, in **test mode**.

- `SEAMWELL_SEED_STRIPE_KEY` = a test secret key (`sk_test_…`). The seed refuses anything else. It makes three payments with Stripe's always-declining test card.
- `SEAMWELL_LIVE_STRIPE` = `{"key":"rk_test_…"}`, a restricted test key with read access to Charges and Subscriptions.

### 4. PostHog

Create a project called `seamwell-canary`.

- `SEAMWELL_SEED_POSTHOG` = `{"key":"phc_…","host":"https://us.i.posthog.com","keyEvent":"signed_up"}`, using the project API key. Use `https://eu.i.posthog.com` for EU Cloud.
- `SEAMWELL_LIVE_POSTHOG` = `{"project":"12345","token":"phx_…","keyEvent":"signed_up"}`, using a personal API key with Query: Read.

PostHog has no planted inbox item: a drop needs a week of history. The check confirms the query works and the numbers are real.

### 5. Every other tool

Connect a free or test account and add `SEAMWELL_LIVE_<TOOL>`. Without a seed step, a tool passes by working, matching its baseline and returning real numbers. That's enough to move it from Beta to Verified once someone has also compared its numbers with the tool's own dashboard.

### 6. First run and baselines

Add the secrets under Settings → Secrets and variables → Actions, then run the workflow by hand (Actions → Live checks → Run workflow). Once it passes, save baselines from your machine with the same settings and commit them:

```bash
npm run live:check -- --update-baselines
git add scripts/live/baselines
```

## When a check fails

The job summary lists each tool and what went wrong, and `live-report.json` is kept as an artifact for 30 days.

- **Response changed / no longer has a field:** the service changed its API. Update the connector and its shape in the same pull request, refresh the sample data in its tests, and save a new baseline.
- **Didn't find the planted problem:** check the seed step's output first (a failing seed means nothing was planted), then the connector's detection logic.
- **Token rejected:** a test token expired. Replace the secret.

Users see the same thing from their side: a tool card that says **The API's response changed**, and an **Inspect** panel in Connections whose **Copy report** gives the response structure with every value removed, ready to paste into an issue.
