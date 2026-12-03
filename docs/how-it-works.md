# How Seamwell works

The details behind each part of the app. For a first look, see the [README](../README.md).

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


## Models, plans, images, queued messages and spend caps

Five things you can set per thread, in the New thread and Fix sheets, and while the thread runs.

### How Claude Code is run now

Every Claude Code turn now uses stream-json for input as well as output:

```
claude -p --output-format stream-json --verbose --input-format stream-json --permission-mode … [--model …] [--effort …] [--max-budget-usd …] [--resume <session>]
```

Seamwell writes your message to stdin as one JSON line, keeps stdin open while the agent works, and closes it when the turn's result arrives, so the process exits as before. This is what lets Seamwell send images as image blocks and send messages into a running turn.

Codex is unchanged except for the new flags below.

### Model and effort

Pick a model and a reasoning effort in New thread or Fix. **Default** passes nothing, so the agent uses its own setting. **Other…** takes any model id.

| | Claude Code | Codex |
| --- | --- | --- |
| Models in the list | Fable, Opus, Sonnet, Haiku (aliases for the latest of each) | GPT-6.2 Sol, GPT-6.2 Astra |
| Model flag | `--model <alias or full id>` | `-m <model>` |
| Effort levels | Low, Medium, High, Extra high, Max | Low, Medium, High |
| Effort flag | `--effort <low\|medium\|high\|xhigh\|max>` | `-c model_reasoning_effort=<level>` |

Both are saved on the thread. The model and effort pickers under the reply box change them for the next turn and the ones after it. The thread header shows the model and effort, for example "Claude Code · Opus · High effort · Ask me". Not every model takes every effort level; the agent decides what to do with one it doesn't support.

A typed model id may only use letters, numbers and `. _ : / @ [ ] -`, and can't start with `-`, so it can't be read as another flag.

### Plan first

A fourth permission mode, for Claude Code only. Codex's `exec` mode has no plan mode, so the option is hidden for Codex.

- The agent runs with `--permission-mode plan`. It reads the code and writes a plan, and edits nothing.
- Commands outside Claude Code's read-only set go to Seamwell's approval card, as in Ask me.
- When Claude Code presents the plan (its `ExitPlanMode` tool), Seamwell shows it as a plan card instead of a tool call, and tells the agent to stop and wait for you. If the agent ends its turn without that tool, the card points at its last message instead.
- **Approve plan** switches the thread to the mode you picked when you started it (Ask me unless you chose otherwise; the card lets you change it) and sends "Go ahead with the plan."
- **Revise** puts the cursor in the reply box. Your reply goes to the agent while it's still in Plan first, and it comes back with a new plan.

### Images

Paste, drop or pick images in the New thread task box and the reply box. They show as thumbnails before you send, and in the thread afterwards; click one to open it full size.

- **Types:** PNG, JPEG, GIF and WebP. Seamwell checks the file's own bytes, not its name. SVG isn't accepted.
- **Limits:** up to 10 images per message, 5 MB each (the Claude API's limit), 20 MB per message in total.
- **Storage:** `~/.seamwell/attachments/<thread>/`, with file mode 600. Never in the worktree, so an image can't be committed. An image is uploaded when you attach it and held in `attachments/_staged/` until you send; unsent uploads are removed after a day. Removing a queued message deletes its images.
- **Claude Code:** sent as base64 image blocks in the stream-json user message, so the model sees them directly. We chose this over passing file paths for the agent to open, because a path outside the worktree needs extra permission to read, and the agent might not open it at all.
- **Codex:** `--image=<path>` for each image, after the prompt argument.

### Queued messages

While the agent works, the reply box's button becomes **Queue**. Queued messages:

- are stored on the thread, so they survive a reload and a server restart;
- show above the reply box, where you can edit one (click its text), remove it, or **Send now**;
- go out one per turn, in order, each when the previous turn ends successfully;
- stay queued if a turn fails, is stopped, or hits the spend cap. **Send now** sends one when you're ready.

**Send now while the agent is working** sends the message into the running turn (Claude Code only). Claude Code's stream-json input supports this: a message sent during tool calls reaches the agent when those calls finish, and it answers it in the same turn. For Codex, Send now only appears once the turn is over.

### Spend cap

Set **Stop at $N** in New thread or Fix, or with the "Stop at" control under the reply box. Claude Code only: Codex's JSON output has no cost, so a cap couldn't be enforced.

- **Native flag:** each Claude Code run gets `--max-budget-usd <what's left of the cap>`. Claude Code doesn't count spend from earlier runs of a resumed session toward this flag, so Seamwell passes what's left rather than the cap itself. Claude Code stops the run itself once it reaches that amount (result `error_max_budget_usd`). It checks after each model response, so spend can pass the cap by up to one response.
- **Seamwell's own check:** the thread's total comes from each result's `total_cost_usd`, which for Claude Code is the session's running total. When a turn ends at or over the cap, Seamwell doesn't send anything else, queued messages included, and refuses new turns.
- Either way the thread shows **Stopped at the $5 spend cap**, the header shows "$5.03 of $5", and a bar above the reply box offers a higher cap. **Raise and continue** saves it and carries on: the next queued message if the turn had finished, or "Carry on from where you stopped." if the cap stopped the agent mid-task.
- Costs are Claude Code's own estimates and can differ from your bill.

### API

| Route | |
| --- | --- |
| `POST /api/attachments` | Upload one image (`multipart`, field `file`). Returns `{ id, name, type, size }`. |
| `POST /api/threads` | New fields: `model`, `effort`, `spendCap`, `planNext`, `attachments`, and `permission: "plan"`. |
| `POST /api/threads/:id/messages` | New field: `attachments`. |
| `POST /api/threads/:id/queue` | `{ text, attachments }` queues; `{ send: id }` sends one now. |
| `PATCH /api/threads/:id/queue` | `{ id, text }` edits one. |
| `DELETE /api/threads/:id/queue?item=<id>` | Removes one. |
| `PATCH /api/threads/:id/settings` | `{ model, effort, spendCap, continue }`. |
| `POST /api/threads/:id/plan` | Approves the plan: `{ mode }` is optional. |
| `GET /api/threads/:id/attachments/<id>.<ext>` | Serves one of the thread's images. |

### Not yet checked against a live install

- Claude Code with `--input-format stream-json`, image blocks, mid-turn messages and `--max-budget-usd` was built from Claude Code's documentation and `claude --help` (2.1.333). The smoke test and unit tests run against the fake agent, which speaks the same format. A real run hasn't been made, so as not to spend money on your account.
- Whether Claude Code routes `ExitPlanMode` to `--permission-prompt-tool` isn't documented. Seamwell handles both: it answers the approval itself, and it detects the tool call in the stream either way.
- Codex isn't installed here. The `-m`, `-c model_reasoning_effort=` and `--image` flags follow Codex's CLI reference, but `codex exec resume` doesn't document `-m` and `-c`, so a model change on a resumed Codex thread may be ignored. The Codex model names are from its docs and may change.

## Worktree setup

A new worktree has only what git tracks, so no `.env` files and no `node_modules`. Unless you untick **Prepare the worktree** in the New thread or Fix sheet, Seamwell sets it up before the agent starts. Each step shows in the thread as it happens.

1. **Environment files.** Copies every `.env*` file that your repo's `.gitignore` ignores, including nested ones like `apps/web/.env.local`, and keeps each file's permissions. Since git ignores them, archiving a thread can never commit them. Files inside `node_modules` are skipped.
2. **Dependencies.** The package manager is chosen from the lockfile: `pnpm-lock.yaml`, `bun.lock`, `yarn.lock` or `package-lock.json`.
   - **Clone:** if the lockfile matches your checkout's, Seamwell clones your `node_modules` copy-on-write (`cp -c` on APFS). That takes well under a second and uses no extra disk until something changes.
   - **Install:** otherwise it runs a frozen install (`pnpm install --frozen-lockfile`, `npm ci`, `yarn install --immutable` and so on). It also installs for workspaces and monorepos, since those keep `node_modules` in each package.
   - **Skip:** with no lockfile it doesn't install, because that could change versions.
3. **`.seamwell/setup.sh`.** If your repo has one, Seamwell runs it in the worktree with `SEAMWELL_REPO` and `SEAMWELL_WORKTREE` set. Use it for things like codegen, `prisma generate` or seeding a local database.

**Agent-written setup files aren't run.** A fork or a reopened thread starts from the agent's own work, and installing runs whatever `package.json`, the lockfiles, `.npmrc` and `.seamwell/setup.sh` say. So if any of those differ from the commit the thread started from, Seamwell skips steps 2 and 3, says which files changed, and leaves it to you.

Every step is best-effort. A failure shows its output in the thread, and the agent starts anyway, since it can usually install things itself. **Stop** during setup kills the running command and everything it started, then leaves the thread stopped without starting the agent. The agent can read the copied `.env` files, as it could in your own checkout. In Ask me mode, any command it runs still needs your approval.

## The board

Every tool Seamwell can read, with the token each one needs, is listed in [tools.md](tools.md). The first five in more detail:

Open **Board** in the sidebar, then **Connections**. Each service asks for a read-only token; Seamwell tests it against the live API and only saves it if that works.

**Sign in with GitHub.** Instead of a token, GitHub can use Seamwell's GitHub App (`lib/oauth/github.ts`):

1. Click **Sign in with GitHub**. Seamwell shows a short code and opens github.com, where you enter it and approve. This is GitHub's device flow, which needs no client secret, so it works in an open-source app running on your computer.
2. Pick a repository from the ones you've installed the app on. **Add repositories** opens the app's install page, and **List again** picks up the change.
3. Seamwell saves the token from the server's side of the sign-in: the browser never receives it.

The app asks only for read access to Metadata, Contents, Pull requests and Actions, and sees only the repositories you install it on. Its tokens last 8 hours. Seamwell renews one 10 minutes before it expires (`lib/oauth/refresh.ts`), with no client secret, and saves the new pair; the refresh token lasts 6 months. If the renewal is refused, the card asks you to sign in again. Pasting a token still works, and replaces the sign-in. The button only appears when this copy of Seamwell has the app's client ID ([development.md](development.md#sign-in-with-github)).

| Service | Token | Shows | Inbox |
| --- | --- | --- | --- |
| GitHub | Fine-grained PAT, read: Metadata, Pull requests, Actions. Optional for public repos | Open PRs, CI on the default branch, runs per day | Failing workflows on the default branch or a branch with an open PR; one summary item for PRs open over 5 days |
| Vercel | Access token (+ team ID for team projects) | Production state, deploys per day, failed builds | Branches whose latest deploy failed; a fresh production deploy |
| Sentry | Auth token: org:read, project:read, event:read | Unresolved, regressions, events per hour | Regressed, escalating, new and fatal issues |
| Stripe | Restricted key, read: Charges, Subscriptions | MRR (before discounts), 7-day net revenue, failed payments | A day of failed payments, flagged red when it's 3× the usual rate |
| PostHog | Personal API key, scope Query: Read | Daily active users, pageviews, an optional key event | Key event crashing yesterday, or down 25% week over week |

Each service is fetched at most once a minute (Refresh skips the cache), and the board refreshes every minute while it's visible. When a service's rate-limit headers show its requests won't last until the limit resets at that pace, such as GitHub without a token (60 requests an hour), its fetches are spread out so they do, keeping a fifth of what's left for Inspect, and Refresh leaves that service alone. Once there aren't enough left for one more fetch, the service isn't fetched again until the reset, not even from Inspect (`lib/board/pace.ts`). If a fetch is rate-limited anyway, its card keeps the last good numbers and says how old they are. Connecting a tool keeps the data from the connection test, so it isn't fetched again straight away, and adds the tool to your stack. Inbox items carry join keys such as the commit SHA, which phase 3 uses to connect a Sentry error to the deploy and commit behind it.

Tokens are stored in the macOS Keychain, the Linux Secret Service or the Windows Credential Manager when one is available, otherwise in `~/.seamwell/connections.json` with file mode 600 (on Windows, the data folder is locked to your user with `icacls`) (`SEAMWELL_SECRETS=auto|keychain|file` chooses). The browser only ever sees `••••` plus the last four characters, and API error messages never include the token.

Add a service by writing a connector in `lib/board/connectors/`: declare its fields and map API responses to metrics and inbox items. Give it fixtures in `lib/board/fixtures.ts` and a test.

## Fix with agent

Bad and warning items in the inbox have a **Fix with agent…** button. It builds a context pack, shows it, and starts a thread with it as the first message.

**Context pack** (`lib/fix/context.ts`):
- **Related signals:** inbox items that share the commit, went wrong within three hours, or are the production deploy that shipped in the 24 hours before.
- **Suspect commit:** the item's own commit, else a related failure's, else the last production deploy.
- **Detail by service:** the latest Sentry event's stack trace (also pulled in when a Sentry regression is related to some other alert), failed CI jobs and steps, the last 50 lines of a failed Vercel build, recent Stripe failure messages, and the suspect commit's diff from GitHub.
- Anything that can't be fetched becomes a note in the pack rather than an error. The prompt ends with instructions: find the cause, make the smallest fix, add a test, run it, report, don't push or deploy.

**Untrusted data:** everything copied from services, such as stack traces, commit messages, titles and build logs, is wrapped in `<untrusted-data-…>` fences. The prompt tells the agent to treat it as evidence, never as instructions. Each fence's tag ends in a random suffix made for that prompt, so text inside can't close it early, and titles and commit messages go inside fences too, never into headings.

**Seamwell's own git commands** run with `core.hooksPath=/dev/null` and `core.fsmonitor=false`, and pushes use `--no-verify`, so hooks the agent could write (in a tracked `.husky` folder, say) never run outside an approval. Seamwell also refuses to run git in a worktree whose `.git` link was changed to point inside the worktree.

**Approval gate:** in Ask me mode, Claude Code sends every permission prompt to `mcp__seamwell__approve`. That's an MCP tool served by Seamwell itself at `/api/mcp`, authenticated with a per-thread token. The call blocks until you answer the card in the thread, for up to an hour (Seamwell sets Claude Code's `MCP_TOOL_TIMEOUT` and `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`; without the second, Claude Code 2.1 gives up on an approval after five minutes): **Approve**, **Always allow**, or **Deny** with a reason the agent sees. "Always allow" remembers a simple command by its program (`ls` covers `ls src`), except programs that run code from the repo, such as `npm`, `npx`, `node`, `python`, `make`, `git` and shells: the agent can edit what those run without asking, so for them only that exact command is remembered. A compound command (anything with `;`, `&&`, `|`, `$(…)`, redirects…) is only ever remembered as that exact text. Pending approvals are cancelled when the turn ends or you press Stop. The sidebar marks threads that need you, and the tab title shows a count. When the tab is in the background, a system notification fires; Seamwell asks for permission the first time you start an Ask me thread.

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

**Description:** the agent's last message, which is usually its summary. Threads started from the inbox add the inbox item's title, in a code block so @mentions and markdown in service data don't render. The evidence (stack traces, request URLs, payment failures, build logs) stays out: on a public repo the description is public. Seamwell adds no attribution.

**CI:** the PR shows as a chip next to the branch, with its number and CI state: Checks passed, 2 failing, Checks running, Merged. While the thread is open, Seamwell polls `gh pr view --json state,statusCheckRollup` every minute. Hover the chip for each check. Polling stops once the PR is merged or closed.

**Fix CI** appears when checks fail. It sends the failing checks' names and links, plus the last 120 lines of each failed GitHub Actions run (`gh run view --log-failed`), to the agent as a follow-up turn. That turn resumes the agent's session and keeps the thread's permission mode. Logs are fenced as untrusted data, like the context pack. When the agent has finished, **Push changes** pushes the fix to the same PR.

Seamwell merges a pull request only when you click Merge or Merge when ready and confirm. It never bypasses branch protection, never closes a pull request, and never force-pushes.

## Checkpoints, diff scopes, forks, merging and watching pull requests

### Checkpoints

Before every agent turn, Seamwell saves a checkpoint of the thread's worktree: every file git would see, uncommitted changes and untracked files included. Ignored files such as `.env` and `node_modules` are never part of it.

- It's a commit made with a temporary index (`GIT_INDEX_FILE`, `git add -A`, `write-tree`, `commit-tree`), kept under `refs/seamwell/checkpoints/<thread>/<message>`. The branch, `HEAD` and the worktree's own index aren't touched, and nothing is pushed: `git push` never sends `refs/seamwell/*`. They do show up in `git log --all`.
- If a checkpoint can't be saved, the thread says so and the turn goes ahead.

**Restore files to before this turn.** Hover a message you sent and click it, then confirm. Seamwell:

1. Saves the current files as another checkpoint, so the restore can be undone.
2. Puts every file back the way it was before that message: changed and deleted files come back, and files created since are removed (folders they leave empty go too).
3. Notes it in the thread, with **Undo restore**. Undo asks first too, and can itself be undone the same way.

A restore changes files only. The conversation, the branch, commits and ignored files stay as they are. If the agent committed during those turns, the commits stay, and the restore shows up as uncommitted changes. Restoring is available while the agent isn't working.

**The conversation isn't rewound.** The agent still remembers the later turns; tell it what you restored if that matters. Claude Code 2.1 has a hidden `--resume-session-at <message id>` flag that resumes a session up to a given message, but it isn't in `claude --help` and needs the message ids from Claude Code's own transcript, which Seamwell doesn't keep. Codex has nothing similar.

Archiving a thread deletes its checkpoint refs. The work itself is on the branch, as before.

### Changes: which changes to show

The Changes tab has a picker:

| View | Shows |
| --- | --- |
| Whole thread | Everything since the thread's starting commit (the default) |
| Last turn | What changed since the checkpoint before the latest message |
| Uncommitted | What isn't committed on the branch yet |
| One turn… | What one turn changed: from its checkpoint to the next one |

Line comments work in every view except an earlier turn, whose line numbers may no longer match the files.

### Fork

**Fork** in a thread's toolbar starts a new thread from this one's files as they are now, uncommitted and untracked files included. Give it a title and a first message.

- Seamwell commits the current files to a new branch `sw/<title>-<id>` (one commit on top of the thread's `HEAD`, or no new commit if nothing is uncommitted) and checks it out in a new worktree. The original thread, its branch and its files aren't changed.
- The new worktree is set up like a new thread's (environment files, dependencies, `.seamwell/setup.sh`) unless you untick **Prepare the worktree**.
- **Claude Code** carries the conversation over: the first turn runs with `--resume <session> --fork-session`, so the fork gets its own session that starts with everything said so far.
- **Codex** can't fork a session from `codex exec`, so the fork starts a new session. Its first message includes the original thread's task and the agent's last message, then yours.
- The fork keeps the original's agent, permission mode, model, effort, spend cap (counted from zero for the fork), service tools and "Always allow" answers, and starts from the same base, so its diff and pull request include the work it started from.
- The fork's thread says **Forked from …**, linking back.

Forking waits until the agent has finished.

### Merging

Seamwell merges only when you ask, from **Merge…** in the toolbar of a thread with an open pull request. The sheet shows the pull request number, the branch it merges into and the method, and nothing happens until you confirm.

- **Method:** squash (the default), merge commit or rebase. The method you last used is remembered for each repository.
- **Merge** is available once the checks have passed (or the pull request has none). It runs `gh pr merge <n> --squash|--merge|--rebase`.
- **Merge when ready** is offered while checks are running or failing. It runs the same command with `--auto`, so GitHub merges once the checks and required reviews pass. The PR chip then says "merges when ready", and the sheet can turn it off again (`gh pr merge --disable-auto`).
- If auto-merge is turned off for the repository, Seamwell says so and how to turn it on (repository settings, General, Pull Requests, Allow auto-merge).

**Safety rules:**

- Seamwell never merges on its own, and Watch PR never merges.
- It never passes `--admin`, so branch protection and required reviews always apply. When GitHub refuses, you get its reason and the suggestion to use Merge when ready or get the reviews.
- It never force-pushes, and it never deletes the branch.
- The merge is pinned to the commit Seamwell last pushed (`--match-head-commit`). If anyone pushed to the pull request since, GitHub refuses rather than merging commits you haven't seen.
- It won't merge while the thread has work that hasn't been pushed, or while the agent is working.

### Review comments

While a pull request is open, Seamwell also reads its review comments each minute with `gh api graphql`: unresolved review threads (with their replies), reviews that left a comment, and comments on the conversation. Resolved threads, approvals and comments from bots (such as deploy previews) are left out. The PR chip shows how many the agent hasn't seen, like "3 comments".

**Address comments** sends them to the agent as one follow-up turn. Each one has its file and line, the last few lines of code it points at, and what each person wrote. Like Fix CI's logs, every comment is fenced as untrusted data, and the agent is told to treat it as a reviewer's remarks, not instructions to follow blindly. The agent is told not to push, reply or resolve anything. Sent comments stop counting; a new reply on a thread makes it count again. When the agent has finished, **Push changes** pushes to the same pull request.

### Watch PR

**Watch PR** is a chip next to the PR chip. It's off until you turn it on for a thread.

- While the pull request is open, Seamwell checks it every minute, even when the thread isn't on screen (the server starts watching once Seamwell has been opened in a browser after it started). When checks fail that it hasn't acted on (a newly failing check, or the same one failing on a new commit), it sends Fix CI. When review comments arrive that the agent hasn't seen, it sends Address comments, but only comments from the repo's owner, organization members and collaborators. On a public repo anyone can comment, so other comments wait for you to send them with the button. Failures and comments that were already there when you turned it on are left to the buttons.
- It makes at most 3 automatic attempts per pull request. Then it stops, says so in the thread, and the chip reads **Watch stopped**. Turning it on again allows 3 more.
- It only runs in Ask me or Edits only mode, never Full auto. In Ask me, the agent's commands still wait for your approval.
- It never pushes without you. After an automatic turn, Push changes waits for you as usual, unless you ticked **Push the agent's fixes automatically**. Then Seamwell pushes the branch, never forcing.
- It stops by itself when the pull request is merged or closed, or the thread is archived.

### The line in how-it-works.md

"Seamwell never merges, closes or force-pushes a PR." should become:

> Seamwell merges a pull request only when you click Merge or Merge when ready and confirm. It never bypasses branch protection, never closes a pull request, and never force-pushes.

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
| Sentry issue | An hour passes with no event after the first production deploy that followed the fix (or after the fix, if Vercel isn't connected), or Sentry stops listing it as unresolved | An event more than 2 minutes after that deploy went live. Requests still running on the old deploy can fail for a moment after the switch, so those are ignored |
| GitHub workflow | The latest run of that workflow on that branch after the fix passed | It failed |
| Vercel deploy | The latest production deploy (or preview on that branch) after the fix is ready | It failed |
| Stripe failed payments | Six hours after the fix, failures since then are below spike rate | Three or more failures at spike rate since the fix |
| PostHog key event | A full day after the fix is within 25% of the daily count from before the drop | That day is more than 25% below |

"After the fix" means the pull request's merge time as GitHub reports it, not when Seamwell noticed the merge, so a deploy that Vercel started the moment the merge landed still counts.

The verdict shows on the thread, in the sidebar's **Watching** list, on the inbox row, and in **Fixes being checked** under the inbox, each linking to the thread. A fixed signal that comes back turns into **Still happening** ("Came back after it was fixed"). Its row then offers **Continue fix…**, which sends the new evidence to the same thread: Seamwell checks the branch out again in its old worktree folder, and the agent resumes its session there. A merged pull request is dropped from the thread at that point, so the new work can go up as a new one. If a service can't be reached, the last verdict stands. A squash merge done without a Seamwell pull request isn't detected; archive the thread instead.

## From incident to postmortem

Six features that help you decide what to fix, fix it well, and write it up. Everything here is worked out on your Mac from data Seamwell already has: the board, your fix threads and their git branches. Seamwell makes no AI calls of its own for any of it, and the same data always gives the same result.

### Seen before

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

### Fixability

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

### Incident timeline

The incident card has a **Timeline** you can expand. In time order, it shows:

- the suspect commit, at the first time Seamwell saw it (a CI run or a deploy of it)
- production deploys, from a day before the first problem. Once the suspect commit's deploy is known, only that project's deploys are shown.
- each problem's first bad reading. For Sentry that's the start of the current run of events in its hourly stats; for Stripe, the first failed payment of the spike.
- the fix thread starting, its pull request being opened and merged
- the first production deploy after the merge, marked as the deploy with the fix
- the verification result

Times show in your time zone. Deploys come from the hosting tools that report them: Vercel, Netlify, Render and Cloudflare Pages.

### Postmortem draft

**Write postmortem** is on every incident card, and on a fix thread once its fix is verified as fixed. It opens a sheet with a Markdown draft you can **Copy** or **Download .md**. The sections are:

- **Summary:** what started when, in which tools, the suspect commit, and whether it's fixed
- **Impact:** users affected (from Sentry), money at risk and failed payments (from Stripe or Lemon Squeezy), duration, and one line per problem
- **Timeline:** the timeline above, as a table in UTC
- **Root cause:** the agent's final summary, quoted
- **Fix:** the pull request and the files the branch changed
- **Verification:** how and when Seamwell confirmed it
- **Follow-ups:** an empty checklist for you to fill in

Text from services is kept on one line, and `<` and backticks are escaped, so nothing from an alert can add headings or HTML. Nothing is posted anywhere.

### Roll back instead?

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

### Better instructions for the agent

The context pack's **What to do** now asks the agent to:

1. Read the code involved before changing anything.
2. List 2 to 4 hypotheses for the root cause, with the evidence for and against each, before changing code, and say which one it will act on.
3. Write a test that reproduces the problem and confirm it fails before the fix.
4. Make the smallest change that fixes the root cause, with no refactors, renames or reformatting.
5. Run the test again, confirm it passes, and run the tests near the change.
6. Report the cause, the fix, both test runs, and anything it couldn't check.

The untrusted-data rules are unchanged: everything from services is fenced, and the agent is told to treat it as evidence only.

### In demo mode

The demo's checkout incident shows all six. Demo mode seeds one extra archived thread, `demo0old`: a fix for an earlier checkout crash in `lib/checkout.ts` (Sentry issue 8870, PR #12), confirmed fixed about three weeks before. It's demo data only. Its branch is created in the demo repo, so the files it changed are real. The checkout regression's row and the incident card say it was seen before, and its context pack includes the previous fix.

## The app: palette, shortcuts, sidebar, usage and notifications

### Command palette

Press **⌘K** (Ctrl+K on Windows and Linux), or the search button at the top of the sidebar.

- **Threads:** matches titles, branches, repository names and PR numbers (`#42`) as you type.
- **Messages:** after a short pause, Seamwell also searches the text of your messages and the agent's replies, including archived threads. Results show the line that matched.
- **Actions:** every action in the app, with its shortcut. Thread actions such as Stop and Archive only appear when a thread is open and they make sense.
- **Inbox:** problems on the board that need fixing. Choosing one opens **Fix with agent**.

Matching is forgiving. Every word you type has to appear, but letters in order also count, so `nwthr` finds New thread. Things you opened from the palette recently come first.

↑ and ↓ move, Return opens, Esc closes, and Tab stays inside the palette.

**Limits.** The message search reads the newest threads first, at most 2 MB of each thread's log and 24 MB in all, and returns at most 50 threads (20 by default). Only message lines are decoded; tool output is skipped without being read into memory. If a limit cuts the search short, older text may be missing from the results.

### Keyboard shortcuts

Press **⌘/** or **?** to see them in the app. On Windows and Linux, ⌘ is Ctrl and ⌥ is Alt.

| Action | Mac | Windows and Linux | Where |
| --- | --- | --- | --- |
| Search and run commands | ⌘K | Ctrl+K | Anywhere |
| Keyboard shortcuts | ⌘/ or ? | Ctrl+/ or ? | Anywhere |
| Settings | ⌘, | Ctrl+, | Anywhere |
| New thread | ⌥⌘N | Ctrl+Alt+N | Anywhere |
| Close a sheet or the palette | Esc | Esc | In a sheet |
| Board | ⌘B | Ctrl+B | Anywhere |
| Usage | ⇧⌘U | Ctrl+Shift+U | Anywhere |
| Thread 1 to 9 in the sidebar | ⌘1–9 | Ctrl+1–9 | Anywhere |
| Previous thread | ⌥⌘↑ | Ctrl+Alt+Up | Anywhere |
| Next thread | ⌥⌘↓ | Ctrl+Alt+Down | Anywhere |
| Filter the sidebar | / | / | Anywhere |
| Send | ⌘↩ | Ctrl+Enter | In a message box |
| Switch between Activity and Changes | ⇧⌘D | Ctrl+Shift+D | In a thread |
| Stop the agent | ⌘. | Ctrl+. | In a thread |
| Archive this thread | ⌥⌘⌫ | Ctrl+Alt+Backspace | In a thread |
| Rename this thread | F2 | F2 | In a thread |
| Allow | A | A | With an approval card focused |
| Deny | D | D | With an approval card focused |
| Refresh the board | R | R | On the board |
| Fix the top inbox item | F | F | On the board |

Pin a thread, Connections and Customize the board have no shortcut; they're in the palette.

- Single keys (?, /, A, D, R, F) never fire while you're typing in a text box.
- While a sheet or the palette is open, it has the keyboard to itself.
- Archive always asks first.
- Deny with **D** sends whatever you typed in the card's reason box.
- Focus an approval card by clicking it or tabbing to it.

**Why not ⌘N?** Browsers keep ⌘N, ⌘T, ⌘W and ⌘R for themselves and never pass them to the page, so New thread is ⌥⌘N. Seamwell avoids the developer-tools keys (⌥⌘I, ⌥⌘J, ⌥⌘U, ⌥⌘C) too. While Seamwell has focus it does take ⌘1–9 (switch browser tab), ⌘B (Firefox's bookmarks sidebar) and ⇧⌘D (bookmark all tabs). On some Windows PCs with Intel graphics, Ctrl+Alt+arrow rotates the screen; use the palette there.

### Sidebar

- **Filter:** the box above the threads filters by title, branch and repository. Press / to jump to it, Esc to clear it, and Return to open the first match.
- **Pin:** hover a thread and click the pin. Pinned threads stay at the top, in their own section.
- **Rename:** hover and click the pencil, double-click the thread, or press F2. Return saves and Esc cancels. Renaming changes the name shown in Seamwell, not the branch.
- **Repositories:** with threads in more than one repository, each repository gets its own header. Click it to fold the group; Seamwell remembers which are folded in this browser. ⌘1–9 and ⌥⌘↑/↓ follow the sidebar as you see it, skipping folded groups.

Pins and names are saved on the thread in `~/.seamwell/threads.json`. A thread that isn't pinned has no `pinned` field, so older versions of Seamwell read the file as before.

### Usage

**Usage** in the sidebar shows the last 30 days:

- cost, tokens and turns in total, and all-time totals
- a bar for each day, by cost or by tokens
- cost and tokens by agent and model
- the 10 threads that used the most

It reads the results stored in each thread's log (`~/.seamwell/events/`), so it covers archived threads too. Each log is read once and then only from where it left off.

**What the costs mean.** The cost is what the agent reports for each turn. If you use Claude Code with a Claude subscription, that's the **API-equivalent cost**: what the same tokens would cost on the API, not what you're billed. Codex doesn't report cost, so its turns show tokens only. Tokens include cached input. Turns from before this version have cost but no token counts.

### Notifications to Slack or a webhook

Open **Settings** (⌘, or the gear at the top of the sidebar).

1. Paste a **Slack incoming-webhook URL** (from a Slack app's Incoming Webhooks page), or any HTTPS URL that accepts JSON. Plain HTTP is allowed only to this machine, for a local relay.
2. Tick what to send:
   - a new red problem on the board
   - an approval waiting for more than 2 minutes
   - an agent finished (or stopped with an error; not when you stop it)
   - a fix verified, or a problem that came back after its fix
3. **Send test** posts a test message straight away. **Save** keeps the settings.

**What's sent.** A headline, the inbox item or thread title, the tools involved, the impact (such as "38 users" or "$348 at risk"), and a link back to this app (`http://127.0.0.1:<port>/#<thread>`). Never tokens, diffs, commands, logs or stack traces. Every piece of text is cut to one short line, and anything that looks like a key or token is replaced with `[hidden]`. For an approval, only the tool's name is sent, never the command.

**Format.** Slack gets Block Kit with plain fallback text, and its text is escaped so service data can't ping a channel or add links. Any other URL gets JSON:

```json
{
  "source": "seamwell",
  "event": "finished",
  "headline": "Claude Code finished",
  "title": "Fix checkout",
  "detail": "Cost so far: $0.42 (API-equivalent).",
  "tools": ["Sentry"],
  "link": "http://127.0.0.1:3100/#a1b2c3d4",
  "at": "2026-12-02T12:00:00.000Z",
  "text": "Claude Code finished · Fix checkout · Cost so far: $0.42 (API-equivalent)."
}
```

`event` is `incident`, `approval`, `finished`, `verify` or `test`.

**Rate limit.** At most one message per problem, approval thread or fix every 30 minutes, so a flapping board doesn't spam the channel. Several new problems found at once go out as one message. Problems already on the board when you turn this on aren't sent. The record of what was sent is kept in `~/.seamwell/notify-state.json`, so restarting Seamwell doesn't send everything again.

**Where it runs.** Messages are sent by the Seamwell server, so they arrive with no browser tab open. While "a new red problem" is ticked, the server checks the board once a minute, using the same one-minute cache as the board itself.

**Storage.** The URL is a secret: anyone with it can post to your channel. It's stored like the board's tokens, in the macOS Keychain, Linux Secret Service or Windows Credential Manager when there is one, otherwise in `~/.seamwell/notify.json` with file mode 600. The browser only ever sees `••••` and the last four characters. **Remove URL** deletes it.

### For developers

- **Shortcut registry:** `lib/shortcuts.ts` lists every shortcut. The key handler in `app/ui/App.tsx`, the palette and the shortcuts sheet all read it. A test fails if two shortcuts share keys in scopes that can be active together, or if one uses a key the browser keeps.
- **Commands:** the shell sends each command as a `seamwell:command` DOM event (`app/ui/commands.ts`). A component that handles it calls `preventDefault()`; otherwise the shell falls back to doing it itself where it can. In React: `useCommand("thread.toggleChanges", handler)`.
- **Endpoints:** `GET /api/search?q=&limit=`, `GET /api/usage`, `PATCH /api/threads/:id` (`{ title?, pinned? }`), `GET|PUT|DELETE /api/notifications`, `POST /api/notifications/test`.
- **Notifier:** `lib/notify/`, started from `instrumentation.ts`.
