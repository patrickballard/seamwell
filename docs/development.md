# Developing Seamwell

How to run, test and package Seamwell from source. Contribution rules are in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Run it from source

```bash
npm install
```

```bash
npm run dev
```

Open the link the server prints (`Open Seamwell: http://127.0.0.1:3100/api/session?t=…`): the API only answers the browser that opened it, and the token changes each time the server starts (`lib/session.ts`). Set `SEAMWELL_LAUNCH_TOKEN` to choose it yourself; scripts can send it as an `X-Seamwell-Token` header. `npm run dev:demo` runs with sample data. `npm run dev:fake` runs on port 3101 (open http://127.0.0.1:3101/api/session?t=dev-fake-token) with `scripts/fake-claude.js` standing in for Claude Code, so you can work without spending anything; it keeps its data in your temp folder.

**Packaging:** `npm run package` builds the self-contained server the `seamwell` command runs (`dist/app`, about 18 MB, no native binaries). `npm run pack-test` packs it exactly as npm would publish it, installs it into an empty folder, and runs it: demo mode, a second copy on another port, a real thread with the fake agent, and Ctrl+C with a browser stream still open.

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

The second command is an end-to-end smoke test, 68 checks, run against a server started with the first. It uses real HTTP, real git worktrees and the fake agent. The fake agent calls the approval tool exactly as Claude Code does, so the whole Ask me flow is covered without spending anything. It also connects a public GitHub repo to check the board against the live API.

The smoke test also opens pull requests without touching GitHub. `dev:fake` swaps in `scripts/fake-gh.js` for the GitHub CLI. Each test repo's `origin` is a URL on `github.smoke.test`, a host that can't resolve, and `git config url.<bare>.insteadOf` rewrites it to a local bare repo. So every push lands on your machine. The fake `gh` opens PRs, reports a failing check and serves a log, so the full flow is covered: push, open, poll CI, Fix CI, push again. A second repo with a plain local remote covers the fallback without `gh`.

```bash
SEAMWELL_LIVE_GITHUB='{"repo":"nodejs/node"}' npm run live:check
```

Live checks run connectors against real accounts. Every connector checks the fields it reads with `expectShape` (`lib/board/shape.ts`), and every result goes through a sanity check, so a changed API fails with a clear message rather than showing wrong numbers. Nightly CI runs these against test accounts with known problems planted in them; [live-checks.md](live-checks.md) covers the setup.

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
    connectors/  one file per tool (21), each with its own demo data
    catalog.ts   Names, categories and brand colours, safe for the browser
    service.ts   Registry, one-minute cache, inbox merge
    config.ts    Credential file (mode 600) and masking
    fixtures.ts  Demo data for the first five tools
    impact.ts    Impact scores for ranking
  fix/
    context.ts   Context pack: correlation, suspect commit, service detail, prompt
    mcp.ts       Per-thread MCP config: approval server and vendor servers
  triage/
    index.ts     Board refresh: merge detection, verification, drafts, inbox decoration
    drafts.ts    Background context packs for serious new problems
    verify.ts    Whether a fix's signal cleared
    demo.ts      The demo's verified fix thread
  prefs.ts       Your board: tools, order, hidden numbers, accent, density
  demo-repo.ts   The demo's sample repo, with the checkout bug
  approvals.ts   Approval gate
  pending.ts     Approvals waiting on you
  diff/
    patch.ts     Parses git diff into files and lines with old/new line numbers
    review.ts    Line comments and the follow-up message they become
app/api/       threads, events (SSE), messages, stop, reopen, diff, approvals, pr, pr/fix-ci, agents, board, connections, fix/context, mcp
app/ui/        App shell, board, customize sheet, connections, thread view, diff view, new-thread dialog
bin/
  seamwell.mjs     The npx seamwell command
  demo-agent.cjs   Scripted stand-in for Claude Code used by --demo
```

Add an agent by writing an adapter in `lib/agents.ts`. It needs `args()` to build the command line and `parse()` to map one output line to events.

Add a tool by writing a connector in `lib/board/connectors/` with its fields, `fetch()` and `demo` data, adding it to `CONNECTORS` in `lib/board/service.ts` and to `lib/board/catalog.ts`, then running `npm run docs:tools` to update the tools list and logo strip. Logos come from Simple Icons; add the path to `app/ui/logos.ts`. Wrap each response in `expectShape` with the fields you read, so an API change fails clearly. New tools start as Beta; set `verified: true` in the catalog once they pass [live checks](live-checks.md) against a real account.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `SEAMWELL_DATA` | `~/.seamwell` | Thread index, event logs, worktrees. One server per folder: a second one stops with a message (`server.lock`, lib/data-lock.ts). Test files run with plain `node --test` get a throwaway folder |
| `SEAMWELL_CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `SEAMWELL_CODEX_BIN` | `codex` | Path to the Codex CLI |
| `SEAMWELL_GH_BIN` | `gh` | Path to the GitHub CLI, used for pull requests and CI |
| `SEAMWELL_SECRETS` | `auto` | Where tokens go: `keychain` (macOS Keychain, Linux Secret Service or Windows Credential Manager), `file`, or `auto` to use the keychain when there is one |
| `SEAMWELL_IPC` | unset | `1` makes the server listen for the shutdown message on its IPC channel (see below) |
| `SEAMWELL_DEMO` | unset | `1` shows sample data for every tool |
| `SEAMWELL_DEMO_AGENT` | unset | With `SEAMWELL_DEMO`, the scripted agent to run instead of Claude Code (`bin/demo-agent.cjs`) |

## Stopping the server

Stopping the server must stop its agents too, or they keep editing unattended. On macOS and Linux a signal does that. Windows has no signals to send, so the launcher (`bin/seamwell.mjs`) and the desktop app ask instead, in either of two ways (`lib/shutdown.ts`):

- **IPC.** Start the server with an IPC channel (`stdio: [..., "ipc"]`) and `SEAMWELL_IPC=1`, then send `{ type: "seamwell:shutdown" }`. If the channel closes without that message (the parent died), the server shuts down the same way.
- **HTTP.** `POST /api/shutdown` with the launch token (`X-Seamwell-Token: <token>`, or the session cookie), like every other route. It answers `202 {"ok":true,"stopped":<n>}`.

Either way the server stops every agent and setup command with everything they started (`taskkill /T /F` on Windows), then exits with code 0 within about a second. Force it yourself (`taskkill /T /F`, `SIGKILL`) if it hasn't exited after a few seconds.

## Windows

Windows runs the same code, through `bin/platform.mjs` (typed in `lib/platform.ts`):

- Agents installed with npm are `.cmd` files there. Seamwell finds commands on `PATH` with `PATHEXT` and runs npm's shims as `node <script>`, so no shell is involved. Other batch files go through `cmd.exe` with every argument escaped.
- Every program Seamwell starts, git and gh included, is started by its absolute path from `PATH`, never from the current folder (Windows would otherwise run a `git.exe` the agent put in the worktree first). Relative `PATH` entries are skipped, and the server sets `NoDefaultCurrentDirectoryInExePath=1` for the programs it starts.
- Git's hooks path is `/dev/null` on macOS and Linux. On Windows git would read that as `C:\dev\null`, a folder anyone can create, so there it's `C:\Windows\System32\kernel32.dll\seamwell-no-hooks`: a path inside a protected system file, where no folder can exist.
- `.seamwell/setup.ps1` runs with PowerShell if there is one; otherwise `.seamwell/setup.sh` runs with Git for Windows' `sh.exe`.
- Tokens go to the Windows Credential Manager through PowerShell (no native module); the data folder is locked to your user with `icacls`.
- `npm run …` scripts set their environment in `scripts/run.mjs`, since cmd.exe has no `VAR=x command`.

CI runs everything on `windows-latest`. Nobody has used it on a real Windows PC yet.

## Sign in with GitHub

The **Sign in with GitHub** button uses Seamwell's GitHub App, [`seamwell`](https://github.com/apps/seamwell), through the device flow. Its client ID and name are public, so they live in the code (`githubApp()` in `lib/oauth/github.ts`). A fork, or GitHub Enterprise Server, can use its own app instead by setting `SEAMWELL_GITHUB_CLIENT_ID` and `SEAMWELL_GITHUB_APP_SLUG`. To register one, open GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**:

- **Homepage URL:** the repository's URL.
- **Callback URL:** leave empty. **Expire user authorization tokens:** on. **Request user authorization (OAuth) during installation:** off (on, GitHub insists on a callback URL). **Enable Device Flow:** on.
- **Webhook:** untick **Active**.
- **Repository permissions:** Actions, Contents, Metadata and Pull requests, all **Read-only**. Nothing else, and no account permissions.
- **Where can this GitHub App be installed?** Any account.

After creating it, copy the **Client ID** (starts with `Iv`) and the app's name from its public URL (`github.com/apps/<name>`). Don't generate a client secret or a private key: the device flow doesn't use them.

`SEAMWELL_GITHUB_URL` and `SEAMWELL_GITHUB_API` point sign-in and the GitHub connector at another host, for GitHub Enterprise Server or a fake GitHub in tests.

