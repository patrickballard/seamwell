# Seamwell

A local cockpit for coding agents and the services around your app.

- **Threads** (phase 1): hand a task to Claude Code or Codex, watch it work live, reply to it, and review the diff. Each thread runs in its own git worktree on its own branch, so several agents can work on one repo at once without touching your checkout.
- **Board** (phase 2): read-only tiles and one inbox for GitHub, Vercel, Sentry, Stripe and PostHog.
- **Fix with agent** (phase 3): send an inbox item to an agent with the evidence already gathered, read-only tools for the services involved, and an approval gate for anything beyond editing files.
- **Triage** (phase 4): the inbox is ranked by impact across services, serious new problems get a fix drafted in the background, and once a fix lands Seamwell checks whether the problem actually cleared.

It doesn't wrap any model API. It launches the agent CLIs you already have installed and signed in to, the same way T3 Code does.

## Install

You need Node.js 20.9 or newer, git, and Claude Code or Codex installed and signed in.

```bash
npx seamwell
```

It starts on the first free port from 3100, only on `127.0.0.1`, and opens your browser. Your data lives in `~/.seamwell`. Press Ctrl+C to stop it.

To look around first with sample data and nothing connected, run:

```bash
npx seamwell --demo
```

The demo shows a pricing refactor that broke checkout, the impact ranking, two drafted fixes marked **Ready to fix**, and an earlier fix verified as **Fixed**. `npx seamwell --help` lists the other options: `--port` and `--no-open`.

## Develop

```bash
npm install
```

```bash
npm run dev
```

Open http://127.0.0.1:3100. `npm run dev:demo` runs with sample data. `npm run dev:fake` runs on port 3101 with `scripts/fake-claude.js` standing in for Claude Code, so you can work without spending anything; it keeps its data in your temp folder.

**Packaging:** `npm run package` builds the self-contained server the `seamwell` command runs (`dist/app`, about 18 MB, no native binaries). `npm run pack-test` packs it exactly as npm would publish it, installs it into an empty folder, and runs it: demo mode, a second copy on another port, a real thread with the fake agent, and Ctrl+C with a browser stream still open.

## What a thread does

1. Creates branch `sw/<task-slug>-<id>` at your repo's current `HEAD`, checked out in `~/.seamwell/worktrees/<id>`.
2. Runs the agent in that folder:
   - Claude Code: `claude -p --output-format stream-json --verbose --permission-mode …`, with the prompt on stdin. Follow-ups pass `--resume <session>`.
   - Codex: `codex exec --json …`. Follow-ups use `codex exec resume <thread>`.
3. Turns each agent's JSON-lines output into one event format (`lib/types.ts`), saves it to `~/.seamwell/events/<id>.jsonl`, and streams it to the browser over server-sent events.
4. **Changes** shows `git diff` against the thread's starting commit, new files included, with old and new line numbers. Files over 400 lines start collapsed.
   - **Line comments:** hover a line and click **+** to leave a comment (⌘/Ctrl-Return saves, Esc cancels). Comments are drafts you can edit or delete; they're kept in the browser per thread, so a reload doesn't lose them. **Send N comments** sends them all to the agent as one follow-up: each comment's `path:line`, the quoted line, then your comment. Added and unchanged lines use new-file line numbers; deleted lines use old-file numbers and are labelled as deleted. Sending is disabled while the agent is working.
5. **Open pull request** pushes the branch and opens a PR (see [Pull requests](#pull-requests)).
6. **Archive** commits any uncommitted work to the thread's branch, then removes the worktree. The branch stays, so nothing is lost.

Permissions are set per thread:

| Mode | Claude Code | Codex |
| --- | --- | --- |
| Ask me (default) | `acceptEdits` + `--permission-prompt-tool`: edits go through; commands and tool calls wait for you | Not available; runs as Edits only |
| Edits only | `acceptEdits`: edits files; commands that need approval are refused | `--full-auto` (workspace-write sandbox) |
| Full auto | `bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` |


## Worktree setup

A new worktree has only what git tracks, so no `.env` files and no `node_modules`. Unless you untick **Prepare the worktree** in the New thread or Fix sheet, Seamwell sets it up before the agent starts. Each step shows in the thread as it happens.

1. **Environment files.** Copies every `.env*` file that your repo's `.gitignore` ignores, including nested ones like `apps/web/.env.local`, and keeps each file's permissions. Since git ignores them, archiving a thread can never commit them. Files inside `node_modules` are skipped.
2. **Dependencies.** The package manager is chosen from the lockfile: `pnpm-lock.yaml`, `bun.lock`, `yarn.lock` or `package-lock.json`.
   - **Clone:** if the lockfile matches your checkout's, Seamwell clones your `node_modules` copy-on-write (`cp -c` on APFS). That takes well under a second and uses no extra disk until something changes.
   - **Install:** otherwise it runs a frozen install (`pnpm install --frozen-lockfile`, `npm ci`, `yarn install --immutable` and so on). It also installs for workspaces and monorepos, since those keep `node_modules` in each package.
   - **Skip:** with no lockfile it doesn't install, because that could change versions.
3. **`.seamwell/setup.sh`.** If your repo has one, Seamwell runs it in the worktree with `SEAMWELL_REPO` and `SEAMWELL_WORKTREE` set. Use it for things like codegen, `prisma generate` or seeding a local database.

Every step is best-effort. A failure shows its output in the thread, and the agent starts anyway, since it can usually install things itself. **Stop** during setup kills the running command and everything it started, then leaves the thread stopped without starting the agent. The agent can read the copied `.env` files, as it could in your own checkout. In Ask me mode, any command it runs still needs your approval.

## The board

Open **Board** in the sidebar, then **Connections**. Each service asks for a read-only token; Seamwell tests it against the live API and only saves it if that works.

| Service | Token | Shows | Inbox |
| --- | --- | --- | --- |
| GitHub | Fine-grained PAT, read: Metadata, Pull requests, Actions. Optional for public repos | Open PRs, CI on the default branch, runs per day | Failing workflows on the default branch or a branch with an open PR; one summary item for PRs open over 5 days |
| Vercel | Access token (+ team ID for team projects) | Production state, deploys per day, failed builds | Branches whose latest deploy failed; a fresh production deploy |
| Sentry | Auth token: org:read, project:read, event:read | Unresolved, regressions, events per hour | Regressed, escalating, new and fatal issues |
| Stripe | Restricted key, read: Charges, Subscriptions | MRR (before discounts), 7-day net revenue, failed payments | A day of failed payments, flagged red when it's 3× the usual rate |
| PostHog | Personal API key, scope Query: Read | Daily active users, pageviews, an optional key event | Key event crashing yesterday, or down 25% week over week |

Each service is fetched at most once a minute (Refresh skips the cache), and the board refreshes every minute while it's visible. Inbox items carry join keys such as the commit SHA, which phase 3 uses to connect a Sentry error to the deploy and commit behind it.

Tokens are stored in `~/.seamwell/connections.json` with file mode 600. The browser only ever sees `••••` plus the last four characters, and API error messages never include the token. Moving them into the macOS keychain is a planned change in `lib/board/config.ts`.

Add a service by writing a connector in `lib/board/connectors/`: declare its fields and map API responses to metrics and inbox items. Give it fixtures in `lib/board/fixtures.ts` and a test.

## Fix with agent

Bad and warning items in the inbox have a **Fix with agent…** button. It builds a context pack, shows it, and starts a thread with it as the first message.

**Context pack** (`lib/fix/context.ts`):
- **Related signals:** inbox items that share the commit, went wrong within three hours, or are the production deploy that shipped in the 24 hours before.
- **Suspect commit:** the item's own commit, else a related failure's, else the last production deploy.
- **Detail by service:** the latest Sentry event's stack trace (also pulled in when a Sentry regression is related to some other alert), failed CI jobs and steps, the last 50 lines of a failed Vercel build, recent Stripe failure messages, and the suspect commit's diff from GitHub.
- Anything that can't be fetched becomes a note in the pack rather than an error. The prompt ends with instructions: find the cause, make the smallest fix, add a test, run it, report, don't push or deploy.

**Untrusted data:** everything copied from services, such as stack traces, commit messages and build logs, is wrapped in `<untrusted-data>` fences. The prompt tells the agent to treat it as evidence, never as instructions. Text that tries to close its own fence is stripped.

**Approval gate:** in Ask me mode, Claude Code sends every permission prompt to `mcp__seamwell__approve`. That's an MCP tool served by Seamwell itself at `/api/mcp`, authenticated with a per-thread token. The call blocks until you answer the card in the thread: **Approve**, **Always allow**, or **Deny** with a reason the agent sees. "Always allow" remembers a simple command by its program (`npm` covers `npm test` and `npm run lint`). A compound command (anything with `;`, `&&`, `|`, `$(…)`, redirects…) is only ever remembered as that exact text. Pending approvals are cancelled when the turn ends or you press Stop. The sidebar marks threads that need you, and the tab title shows a count. When the tab is in the background, a system notification fires; Seamwell asks for permission the first time you start an Ask me thread.

**Service tools:** for Claude Code threads you can mount each service's MCP server, built from the same read-only credentials as the board. Only the servers you tick are mounted (`--strict-mcp-config`), so your global MCP servers aren't loaded into fix threads.

| Service | Server | Status |
| --- | --- | --- |
| GitHub | Hosted `api.githubcopilot.com/mcp/` with your PAT, `X-MCP-Readonly: true` | Not yet run against a real account |
| Sentry | `npx @sentry/mcp-server@0.51.0`, token passed by environment | Not yet run against a real account |
| Stripe | `npx @stripe/mcp@0.3.4`, key passed by environment. Stripe's hosted server stops taking plain restricted keys in December 2026. | Not yet run against a real account |
| PostHog | Hosted `mcp.posthog.com/mcp`; the key needs PostHog's MCP Server scope preset | Not yet run against a real account |
| Vercel | None: its server needs an interactive sign-in. Build logs are in the context pack instead. | — |

The per-thread MCP config holds tokens, so it's written to `~/.seamwell/mcp/<thread>.json` with mode 600 and deleted on archive. `threads.json` is mode 600 too, because it holds the approval tokens.

## Pull requests

**Open pull request** in a thread's toolbar asks before anything leaves your Mac. The sheet shows the branch, the base, the remote and the PR's title and description, and you can edit both. Then Seamwell:

1. Commits any uncommitted work in the worktree (`snapshotWorktree`), with the PR title as the message.
2. Pushes `sw/…` to the repo's `origin` with `git push -u`. It never force-pushes, and git is told not to wait on a password prompt.
3. Opens the PR with `gh pr create`, if the [GitHub CLI](https://cli.github.com) is installed and signed in to origin's host (`gh auth status --hostname …`). The base is the branch your checkout was on when the thread started, if origin has it, else origin's default branch.

Without `gh`, or when origin isn't on GitHub, the branch is still pushed and the sheet says why there's no PR. For a GitHub origin it also links to the compare page, where you can open the PR yourself. If the push itself fails, you get git's error and the exact `git push` command to run.

**Description:** the agent's last message, which is usually its summary. Threads started from the inbox add the inbox item and the evidence from the context pack, in a collapsed code block, so @mentions and markdown in service data don't render. Seamwell adds no attribution.

**CI:** the PR shows as a chip next to the branch, with its number and CI state: Checks passed, 2 failing, Checks running, Merged. While the thread is open, Seamwell polls `gh pr view --json state,statusCheckRollup` every minute. Hover the chip for each check. Polling stops once the PR is merged or closed.

**Fix CI** appears when checks fail. It sends the failing checks' names and links, plus the last 120 lines of each failed GitHub Actions run (`gh run view --log-failed`), to the agent as a follow-up turn. That turn resumes the agent's session and keeps the thread's permission mode. Logs are fenced as untrusted data, like the context pack. When the agent has finished, **Push changes** pushes the fix to the same PR.

Seamwell never merges, closes or force-pushes a PR.

## Triage

The inbox works as a queue: the most damaging problem is at the top, the evidence for serious ones is already gathered, and a fix isn't done until the signal it came from clears. All of it reads from the services. Nothing is written to them, and no agent starts without you pressing Start.

### Ranking

Items are sorted by tone first (red, then orange, then blue), so a warning never outranks an outage. Within a tone, each connector gives the item an impact score on one scale, roughly "dollars at risk", and the row shows why it ranks there (`lib/board/impact.ts`):

| Service | Score | Row shows |
| --- | --- | --- |
| Sentry | 10 per affected user, plus 0.1 per event (events capped at 1,000) | "38 users" |
| Stripe | The failed charges' total in the main currency, plus 10 per failure | "$348 at risk" |
| PostHog | 10 per missing key event against the usual daily count (a missing pageview counts 1/100 of that) | "25 fewer checkout_completed" |
| Vercel | 300 for a failed production deploy, 20 for a preview | "Production" / "Preview only" |
| GitHub | 200 for a red default branch, 20 for a PR branch, 2 per waiting PR | "Blocks main" / "PR branch" |

Ties go to the newest item. A problem whose fix has been verified sinks to the bottom of its tone.

### Drafted fixes

When one of these appears with a red tone, its context pack (`buildContext`) is built in the background and the row says **Ready to fix**:

- a Sentry regression or fatal issue
- a failed production deploy
- a failed-payment spike (three or more in 24 hours, and at least three times the usual daily rate)

Opening **Fix…** then shows the drafted pack immediately. Drafts live in memory, one per inbox item: a board refresh reuses them, and a draft is dropped when its item leaves the inbox. A draft that failed is retried after ten minutes. Items that already have a fix thread aren't drafted, unless the problem came back.

### Verifying the fix

Each item carries a `signal` that stays the same across refreshes, such as `sentry:9001`, `vercel:production` or `github:ci:main:CI`. A thread started from the item remembers it. Once the thread is archived, its pull request is merged (as reported by `gh`, squash merges included), or its branch is merged into `main`, `master` or the remote's default branch (checked locally with `git merge-base --is-ancestor`), the thread is **Watching**. Every board refresh then compares the signal with what the services report (`lib/triage/verify.ts`):

| Signal | Fixed when | Still happening when |
| --- | --- | --- |
| Sentry issue | An hour passes with no event after the first production deploy that followed the fix (or after the fix, if Vercel isn't connected), or Sentry stops listing it as unresolved | Any event after that deploy |
| GitHub workflow | The latest run of that workflow on that branch after the fix passed | It failed |
| Vercel deploy | The latest production deploy (or preview on that branch) after the fix is ready | It failed |
| Stripe failed payments | Six hours after the fix, failures since then are below spike rate | Three or more failures at spike rate since the fix |
| PostHog key event | A full day after the fix is within 25% of the daily count from before the drop | That day is more than 25% below |

The verdict shows on the thread, in the sidebar's **Watching** list, on the inbox row, and in **Fixes being checked** under the inbox, each linking to the thread. A fixed signal that comes back turns into **Still happening** ("Came back after it was fixed"). Its row then offers **Continue fix…**, which sends the new evidence to the same thread: Seamwell checks the branch out again in its old worktree folder, and the agent resumes its session there. A merged pull request is dropped from the thread at that point, so the new work can go up as a new one. If a service can't be reached, the last verdict stands. A squash merge done without a Seamwell pull request isn't detected; archive the thread instead.

## Tests

```bash
npm test
```

Unit tests, run against fixtures (plus the diff parser against real `git diff` output). The triage tests cover impact scores, drafting (read-only fetches, no agent spawned, no rebuild on refresh) and verification state over successive snapshots for each kind of signal. Tests write to a temp folder, never to `~/.seamwell`. The pull request tests use real git with a local bare repo as `origin` and a fake `gh`.

```bash
npm run dev:fake
```

```bash
npm run smoke
```

The second command is an end-to-end smoke test, 61 checks, run against a server started with the first. It uses real HTTP, real git worktrees and the fake agent. The fake agent calls the approval tool exactly as Claude Code does, so the whole Ask me flow is covered without spending anything. It also connects a public GitHub repo to check the board against the live API.

The smoke test also opens pull requests without touching GitHub. `dev:fake` swaps in `scripts/fake-gh.js` for the GitHub CLI. Each test repo's `origin` is a URL on `github.smoke.test`, a host that can't resolve, and `git config url.<bare>.insteadOf` rewrites it to a local bare repo. So every push lands on your machine. The fake `gh` opens PRs, reports a failing check and serves a log, so the full flow is covered: push, open, poll CI, Fix CI, push again. A second repo with a plain local remote covers the fallback without `gh`.

## Layout

```
lib/
  agents.ts    Agent adapters: CLI arguments and output parsing per agent
  runtime.ts   Spawns and stops turns, event bus
  store.ts     Thread index and event logs on disk
  git.ts       Worktree create / diff / snapshot / remove
  pr.ts        Push, open the PR with gh, CI status, Fix CI prompt
  http.ts      Localhost-only guard and JSON helpers
  board/
    connectors/  github, vercel, sentry, stripe, posthog
    service.ts   Registry, one-minute cache, inbox merge
    config.ts    Credential file (mode 600) and masking
    fixtures.ts  Demo and test data
    impact.ts    Impact scores for ranking
  fix/
    context.ts   Context pack: correlation, suspect commit, service detail, prompt
    mcp.ts       Per-thread MCP config: approval server and vendor servers
  triage/
    index.ts     Board refresh: merge detection, verification, drafts, inbox decoration
    drafts.ts    Background context packs for serious new problems
    verify.ts    Whether a fix's signal cleared
    demo.ts      The demo's verified fix thread
  approvals.ts   Approval gate
  pending.ts     Approvals waiting on you
  diff/
    patch.ts     Parses git diff into files and lines with old/new line numbers
    review.ts    Line comments and the follow-up message they become
app/api/       threads, events (SSE), messages, stop, reopen, diff, approvals, pr, pr/fix-ci, agents, board, connections, fix/context, mcp
app/ui/        App shell, board, connections, thread view, diff view, new-thread dialog
```

Add an agent by writing an adapter in `lib/agents.ts`. It needs `args()` to build the command line and `parse()` to map one output line to events.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `SEAMWELL_DATA` | `~/.seamwell` | Thread index, event logs, worktrees |
| `SEAMWELL_CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `SEAMWELL_CODEX_BIN` | `codex` | Path to the Codex CLI |
| `SEAMWELL_GH_BIN` | `gh` | Path to the GitHub CLI, used for pull requests and CI |

## Security

The server launches agents on your machine, so it binds to `127.0.0.1` and refuses any request whose `Host` isn't localhost, or whose `Origin` / `Sec-Fetch-Site` shows it came from another site. Keep it that way. Don't expose this port to a network.

## Status

Tested end to end with Claude Code 2.1: create a thread, stream the work, follow up with session resume, view the diff, stop, archive with snapshot.

- **Codex is untested.** Its adapter follows the documented `codex exec --json` events, but Codex wasn't installed where this was built. Expect to adjust `parse()` the first time you run it.
- **Cost:** Claude Code reports the session's running total, and resumed sessions keep counting. Each turn shows its own share, and the thread shows the total. Codex reports no cost.
- A server restart marks running threads as stopped. The agent process isn't reattached.

Phase 3 was run end to end in demo mode with real Claude Code on a repo containing the demo bug. The agent got the Sentry item's context pack, found the renamed field, fixed it, added a test, and asked to run commands. Each approval card worked, and the turn finished with the tests passing. The vendor MCP servers haven't been run with real credentials.

Pull requests have only been run against local bare remotes with the fake `gh`. They haven't been run against GitHub yet. The `gh` calls follow gh 2.x's documented flags and JSON fields, so check the first real PR and its CI chip.

Board connectors are tested against fixtures and against the real GitHub and Stripe APIs' auth-failure responses. They haven't run against real accounts yet: the first time you connect each one, check the numbers against the service's own dashboard.

## Ideas for later

- Confirm that the deploy a Sentry check waits for actually contains the fix's commits.
- Keychain storage for tokens.
- Codex approvals once `codex exec` offers an external permission hook.
