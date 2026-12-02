# From incident to postmortem

Six features that help you decide what to fix, fix it well, and write it up. Everything here is worked out on your Mac from data Seamwell already has: the board, your fix threads and their git branches. Seamwell makes no AI calls of its own for any of it, and the same data always gives the same result.

## Seen before

When a problem shows up in the inbox, Seamwell looks through your earlier fix threads, archived or not, for the same problem or one like it. A match shows on the inbox row and on the incident card:

> Seen before: fixed 13 Nov in *Fix: New: TypeError: Cannot read properties of undefined…* (PR #12). Came back 1 time since.

The thread title links to the thread, and the PR number to the pull request. Hover the line to see why it matched.

**How a match is made** (`lib/triage/similar.ts`), strongest first:

| Match | Score |
| --- | --- |
| The same signal, such as `sentry:9001` | 1.0 |
| The same top in-app stack frame (Sentry's file, and function if both have one) | 0.9 |
| The same Sentry culprit, such as `POST /api/checkout` | 0.85 |
| The same CI workflow, on any branch | 0.8 |
| Titles that share most of their words: at least three words in common and a word overlap (Jaccard) of 0.6 or more | overlap × 0.8 |

A score of 0.6 or more is a match. Title words skip status prefixes like "Regressed:", ids, anything with a digit in it, and generic words like "cannot" and "error". The item's own fix thread is left out, because the row already shows its fix state. When two threads match equally, the newer one wins.

"Fixed" is the date Seamwell confirmed the fix. A thread that was never confirmed shows "worked on" and the date it started. "Came back" counts this problem plus any later fix threads for a problem like the earlier one.

**In the context pack:** a section called **Previous fix for a similar problem** lists the earlier thread, why it matched, its pull request, the files its branch changed (`git diff --numstat` against its starting commit, while the branch still exists) and the agent's final summary. It's fenced as untrusted data like the rest of the evidence, and the instructions ask the agent to check whether the cause is the same and why the earlier fix didn't cover this case. If the item itself has no match, a match for a related problem that started with it is used instead.

Threads started from now on also remember the item's stack frame, culprit, details and impact, so they can be matched, and written up, after the item has left the inbox.

## Fixability

Every bad or warning item gets a score from 0 to 100 for how likely a code change is to fix it, shown as a chip on the row:

- **Likely fixable:** 65 or more
- **Needs a look:** 40 to 64
- **Probably not code:** under 40

Hover or focus the chip to see the score and each reason with its weight. The score starts at 40 (`lib/triage/fixability.ts`):

| Goes up | Points |
| --- | --- |
| The item names its own commit | +15 |
| Problems that started with it point at a commit | +8 |
| The stack trace's top frame is a file in your repo | +20 (+10 when there's no repo to check, −5 when the file isn't there) |
| A related error's stack trace points at a file in your repo | +8 (+4 with no repo to check) |
| It's a failing CI run or build, which reproduces every time | +15 |
| CI fails on the same commit | +15 for its own commit, +5 for a related one |
| It started in the last 6 hours | +5 |
| It's a Sentry regression, or it started within a day after a production deploy | +10 |

| Goes down | Points |
| --- | --- |
| A balance or quota problem (RunPod balance) | −35 |
| An infrastructure problem (a stuck endpoint, a backlog, an unhealthy database, a suspended service) | −25 |
| It reads like a rate limit, a quota or someone else's outage ("Too many requests", 429, 503…) | −20 |
| It looks like a capacity problem (CPU, memory, connections, a queue backing up) | −15 |
| Failures inside a model or GPU provider | −15 |
| No stack frames to start from (except CI and build failures, which have logs) | −10 |
| Only analytics show it (PostHog, Plausible or Clerk, with nothing else failing) | −25 |
| It's been going on for more than 3 days | −5 |

Problems that look like infrastructure, quotas or outages don't borrow evidence from the problems around them, since a queue backing up during an incident isn't fixed by the incident's commit.

The repo checked for stack frames is the demo repo in demo mode, otherwise the repo of your latest fix thread.

**What it changes:**
- Items with the same impact are ordered by fixability, highest first. Tone still comes first, then impact, so fixability never moves a warning above an outage.
- Drafted fixes (see Triage in how-it-works.md) are only prepared for items scoring 50 or more, on top of the existing rules.

## Incident timeline

The incident card has a **Timeline** you can expand. In time order, it shows:

- the suspect commit, at the first time Seamwell saw it (a CI run or a deploy of it)
- production deploys, from a day before the first problem. Once the suspect commit's deploy is known, only that project's deploys are shown.
- each problem's first bad reading. For Sentry that's the start of the current run of events in its hourly stats; for Stripe, the first failed payment of the spike.
- the fix thread starting, its pull request being opened and merged
- the first production deploy after the merge, marked as the deploy with the fix
- the verification result

Times show in your time zone. Deploys come from the hosting tools that report them: Vercel, Netlify, Render and Cloudflare Pages.

## Postmortem draft

**Write postmortem** is on every incident card, and on a fix thread once its fix is verified as fixed. It opens a sheet with a Markdown draft you can **Copy** or **Download .md**. The sections are:

- **Summary:** what started when, in which tools, the suspect commit, and whether it's fixed
- **Impact:** users affected (from Sentry), money at risk and failed payments (from Stripe or Lemon Squeezy), duration, and one line per problem
- **Timeline:** the timeline above, as a table in UTC
- **Root cause:** the agent's final summary, quoted
- **Fix:** the pull request and the files the branch changed
- **Verification:** how and when Seamwell confirmed it
- **Follow-ups:** an empty checklist for you to fill in

Text from services is kept on one line, and `<` and backticks are escaped, so nothing from an alert can add headings or HTML. Nothing is posted anywhere.

## Roll back instead?

When the suspect commit went live in a production deploy on Vercel, Netlify, Render or Cloudflare Pages, the incident card offers **Roll back instead?**. It names the last good production deploy before the bad one, in the same project, links to the place in the provider's dashboard where you roll back, and shows the exact command to copy. Seamwell never runs it.

| Provider | Command | Dashboard |
| --- | --- | --- |
| Vercel | `vercel rollback <previous deployment URL> --scope <team>` | The project's overview, **Instant Rollback** |
| Netlify | `netlify api restoreSiteDeploy --data '{"site_id":"…","deploy_id":"…"}'` (Netlify's CLI has no rollback command; this calls the API's restore endpoint) | The deploy's page, **Publish deploy** |
| Render | `curl -X POST https://api.render.com/v1/services/<service>/rollback … -d '{"deployId":"…"}'` (Render's CLI has no rollback command) | The service's Deploys page, **Rollback** |
| Cloudflare Pages | `curl -X POST https://api.cloudflare.com/client/v4/accounts/<account>/pages/projects/<project>/deployments/<id>/rollback …` (wrangler has no Pages rollback command) | The project's deployments, **Rollback to this deployment** |

Things to know before you run one, also shown on the card:

- **Vercel:** after a rollback, new production deploys don't go live until you promote one (`vercel promote`). The Hobby plan can only go back one deploy.
- **Netlify:** the next deploy from Git publishes over it unless you lock auto publishing on the Deploys page.
- **Render:** rolling back from the dashboard turns off auto-deploy; from the API it doesn't.
- **Cloudflare Pages:** only production deployments from the last 30 days can be restored.
- The Render and Cloudflare commands need a token that can write. The one you gave Seamwell is read-only, so use your own, from an environment variable as shown.

If Seamwell can't see an earlier good deploy, the command has a placeholder instead of a guess.

These commands and pages were checked against each provider's docs in December 2026: [Vercel](https://vercel.com/docs/instant-rollback), [Netlify](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/), [Render](https://render.com/docs/rollbacks) and [Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/rollbacks/). Not yet tried against real accounts.

## Better instructions for the agent

The context pack's **What to do** now asks the agent to:

1. Read the code involved before changing anything.
2. List 2 to 4 hypotheses for the root cause, with the evidence for and against each, before changing code, and say which one it will act on.
3. Write a test that reproduces the problem and confirm it fails before the fix.
4. Make the smallest change that fixes the root cause, with no refactors, renames or reformatting.
5. Run the test again, confirm it passes, and run the tests near the change.
6. Report the cause, the fix, both test runs, and anything it couldn't check.

The untrusted-data rules are unchanged: everything from services is fenced, and the agent is told to treat it as evidence only.

## In demo mode

The demo's checkout incident shows all six. Demo mode seeds one extra archived thread, `demo0old`: a fix for an earlier checkout crash in `lib/checkout.ts` (Sentry issue 8870, PR #12), confirmed fixed about three weeks before. It's demo data only. Its branch is created in the demo repo, so the files it changed are real. The checkout regression's row and the incident card say it was seen before, and its context pack includes the previous fix.
