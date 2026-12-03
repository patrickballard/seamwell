# Seamwell

**From production incident to verified fix.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img alt="The Seamwell board: a live incident across seven tools, a ranked inbox, and a card for each tool on the stack" src="docs/images/board-light.png">
</picture>

Something breaks in production and each tool tells you a piece of it: a Sentry error, a new Vercel deploy, a red CI run, failed payments in Stripe. Seamwell puts them on one board, works out that they're one problem that started with one deploy, ranks it by what it costs you, and hands it to Claude Code with the evidence already gathered. You approve anything beyond editing files. Once the fix ships, Seamwell checks that the problem actually went away.

Monitoring tools tell you something is wrong. Coding agents change code. Seamwell is the layer in between: it works out what happened across all your tools, hands the agent the evidence, keeps you in charge of every step, and proves the fix worked. It's a free, open-source app that runs on your machine, reads your tools with read-only tokens, uses the agent CLI you already have, and keeps everything local.

> **Early beta.** The core stack is **GitHub, Vercel, Sentry and Stripe** with **Claude Code**. GitHub, Vercel and Sentry are verified against real accounts, and Stripe is checked against its official API spec while its live check finishes. The other 17 tools, and agents other than Claude Code, are experimental. Details under [Status](#status).

## Try it

```bash
npx seamwell --demo
```

The demo is a small company whose checkout broke after a pricing refactor. Press **Fix with agent**, and a scripted demo agent fixes the bug in a real git worktree, asks before it runs the tests, and shows you the diff. Nothing to sign up for, no agent needed, and nothing leaves your machine.

<p align="center"><a href="docs/media/seamwell-demo-light.mp4">▶︎ Watch the demo (about a minute)</a></p>

When you're ready to use it for real:

```bash
npx seamwell
```

Or download the app for [Mac or Windows](https://github.com/patrickballard/seamwell/releases/latest), which needs no Node.js. It isn't signed by Apple or Microsoft yet, so your computer asks once before opening it. On a Mac, open it, then go to System Settings → Privacy & Security and click **Open Anyway**. On Windows, click **More info**, then **Run anyway**.

Either way you need git (on Windows, [Git for Windows](https://git-scm.com)) and a coding agent installed and signed in, and `npx seamwell` also needs Node.js 20.9 or newer on macOS, Linux or Windows. For the agent, [Claude Code](https://claude.com/claude-code) is the tested one. Codex, Antigravity, Gemini CLI (with a paid Gemini API key: Google stopped personal sign-ins in June 2026), Grok Build, Cursor CLI and OpenCode work too, experimentally, each on your own subscription or key. Seamwell listens only on `127.0.0.1` and keeps its data in `~/.seamwell`.

**Claude Code plugin.** Seamwell's debugging skills (incident fix, systematic debugging, verify before done, security review) work in any project, with or without Seamwell running:

```
/plugin marketplace add patrickballard/seamwell
/plugin install seamwell@seamwell
```

## What it does

**One incident, not twelve alerts.** Problems from different tools that start together, or point at the same commit, become one story with a suspect commit and a timeline. The inbox ranks everything else on one scale, roughly "dollars at risk", so a Sentry error and a Stripe spike can be compared. Each problem says how likely it is to be fixable in code, and whether you've fixed something like it before.

**Fix with agent.** Seamwell builds the context an engineer would gather first: the stack trace, the failing CI step, the build log, the suspect commit's diff. Anything copied from a service is fenced as untrusted data so it can't steer the agent. Serious problems get this drafted in the background, so it's ready when you look. If the suspect is a deploy, Seamwell also shows how to roll it back, and never runs it for you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-dark.png">
  <img alt="A fix thread: the agent reads the code, edits it, writes a test, and waits for approval to run npm test" src="docs/images/approval-light.png">
</picture>

**You stay in charge.** Each fix runs in its own git worktree and branch, so agents never touch your checkout. In **Ask me** mode, edits go through and every command waits for you. **Open pull request** pushes the branch and opens the PR when you say so. Every turn is checkpointed, so you can put the files back to before any message. Pick the model and effort, start in **Plan first**, attach screenshots, queue follow-ups, and set a spend cap per thread. Seamwell merges only when you click Merge and confirm, and never force-pushes or deploys.

**Did it work?** After the fix merges, Seamwell watches the signal it came from: no new Sentry events after the deploy, the next CI run green, the monitor back up, payments back to normal. If it comes back, the thread reopens with the new evidence. **Watch PR** can send failing checks and review comments to the agent while you're away, and **Write postmortem** drafts the write-up once it's fixed.

**Your stack, your board.** Pick the tools you use, drag them into the order you work, hide the numbers you don't care about, and choose an accent colour. ⌘K searches every thread and action, every main action has a shortcut, the Usage page shows what your agents cost, and Slack or a webhook can tell you when something needs you.

**Bring your own apps.** Paste a Claude artifact, a ChatGPT or Gemini canvas, or a v0, Lovable or Bolt export (HTML or a React component) and it becomes an app in Seamwell's sidebar. React artifacts get React, Tailwind and their npm imports loaded for them. If you allow it, an app can read the inbox, tool metrics, threads or usage through `window.seamwell`, save its own data, and suggest a task for an agent, which you start yourself. **Copy build prompt** gives Claude, ChatGPT or Gemini what they need to build one. Apps run in a sandbox with no access to Seamwell's sign-ins, and one that can read your data can't send requests to other sites.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/customize-dark.png">
  <img alt="Customize: the tools on your board, and the catalogue of tools to add" src="docs/images/customize-light.png">
</picture>

## Works with

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/works-with-dark.svg">
  <img alt="GitHub, GitLab, Vercel, Netlify, Cloudflare, Render, Sentry, Datadog, Better Stack, PagerDuty, Linear, Supabase, Clerk, Replicate, RunPod, Hugging Face, Baseten, Stripe, Lemon Squeezy, PostHog and Plausible" src="docs/images/works-with-light.svg">
</picture>

Seamwell only reads from your tools. [tools.md](docs/tools.md) lists what it reads from each one, the exact token to create, and which services can't issue read-only tokens. Agents: Claude Code, Codex, Gemini CLI, Antigravity, Grok Build, Cursor CLI and OpenCode (see Status below).

## Privacy and security

- **Local only, and only your browser.** The server binds to `127.0.0.1` and refuses requests from other sites. Each launch also makes a new token: `npx seamwell` opens your browser with it, and anything else on the computer, including the agents Seamwell starts, gets turned away. If you open Seamwell some other way, use the link it prints.
- **Tokens stay on your machine,** in the macOS Keychain, Linux Secret Service or Windows Credential Manager, or in a file only you can read. The browser never sees them.
- **Your agent, your account.** Seamwell launches the CLI you already use. It doesn't wrap a model API or proxy your code anywhere.
- **No telemetry.** Seamwell sends no usage data anywhere. The desktop app asks GitHub once per launch whether there's a newer version, and that's all.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Status

Seamwell is early. What's been checked, and what hasn't:

- **Tested end to end** with Claude Code: threads, approvals, follow-ups, diffs, archive, and fixing the demo bug with the real agent.
- **Connectors** are tested against fixtures shaped like each API's documented responses, and marked **Beta** until they pass [live checks](docs/live-checks.md) against a real account. **GitHub**, **Vercel** and **Sentry** (including Sentry's EU region) are Verified: their numbers matched the tools' own on real accounts. If a connector's numbers differ from the tool's own dashboard, open Connections, use **Inspect**, and [open an issue](https://github.com/patrickballard/seamwell/issues) with the copied report. It holds the response structure only, no values.
- **Other agents:** Codex (0.173) and Antigravity (1.5.22) have run real tasks end to end: edits, tests, session resume, approvals (Antigravity), a handoff and a cross-agent review. Gemini CLI, Grok Build, Cursor CLI and OpenCode run over the same Agent Client Protocol code but haven't been run against real installs yet. What each one can do (approvals, plan mode, images, spend caps, tools) is listed in [lib/agent-info.ts](lib/agent-info.ts).
- **Agents working together** (hand off, second opinion, race, and building a plan with a different agent) has run with the demo agent. You start each step; nothing passes between agents on its own.
- **Built-in plugins**: library docs (Context7), a headless browser (Playwright) and Next.js devtools as tool servers, plus four skills (incident fix, systematic debugging, verify before done, security review) written into each worktree and kept out of diffs.
- **The whole loop has run for real** on a test app on GitHub, Vercel and Sentry: a bad commit deployed, Seamwell named it from the Sentry error, Claude Code fixed it with a failing test first, Seamwell opened and merged the pull request on github.com, and it confirmed no new errors after the fix deployed. Review comments, Address comments and Watch PR (including its automatic push) have run against real pull requests too.
- **Newer agent options** have run on real Claude Code 2.1.333: images, model and effort, the spend cap stopping a run, forking a thread with its conversation, Plan first with approval, and messages sent while the agent works.
- **Apps** have run in a Chromium browser with an HTML app and a Claude-style React artifact (Recharts, lucide-react, Tailwind): live inbox and usage data, storage, and a suggested thread. A probe app confirmed the sandbox blocks Seamwell's API, cookies, the parent page, popups, requests to other sites and navigating away. Linked apps on sites that refuse framing (claude.ai, chatgpt.com) open in a new tab instead.
- **Slack notifications** have been tested against a local receiver, not Slack itself.
- macOS and Linux. **Windows** passes the unit, smoke and package tests in CI (GitHub's windows-latest), but hasn't been used on a real Windows PC yet, and no real agent has run there.

## Learn more

- [How it works](docs/how-it-works.md): threads, models and plans, worktree setup, the board, the context pack, approvals, pull requests, checkpoints and merging, ranking, fix verification, postmortems, shortcuts and notifications.
- [Market research](docs/research.md): how Seamwell compares with T3 Code, Claude Code desktop, Codex, Cursor and the AI SRE tools.
- [Tools](docs/tools.md): every connector and the token it needs.
- [Live checks](docs/live-checks.md): how connectors are tested against real accounts every night.
- [Developing Seamwell](docs/development.md): running from source, tests, layout, settings. Contributions welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md).

Logos are trademarks of their owners, shown only to identify each integration, from [Simple Icons](https://simpleicons.org) (CC0).

## License

[MIT](LICENSE)
