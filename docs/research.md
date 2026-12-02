# Seamwell: market research

Refreshed 2 December 2026 from vendor docs, changelogs, READMEs and source code (sources at the end). Prices and dates change often; check them before quoting.

## The short version

- **The thread UI is a commodity, and T3 Code sets the bar.** It's MIT-licensed, has about 86k stars, ships about twice a week (360 contributors on one release), and supports a dozen agents through their SDKs and ACP. Claude Code desktop, the Codex app and Cursor 3 cover the same ground. Seamwell should match the table stakes and not try to out-build T3 Code on the thread view.
- **None of the agent GUIs read production.** T3 Code has no Sentry, deploy or monitoring integration at all. The one exception is new: **Cursor Rollouts** (September 2026) posts a monitoring plan on a PR and reports deploy health per environment. That's the closest anyone has come to Seamwell's idea, and worth watching.
- **The ops-to-fix agents are each locked to one vendor and one cloud.** Sentry Seer, Datadog Bits, Vercel Agent, PagerDuty, incident.io, Rootly and Cleric each see their own data, run in their cloud, and charge per run. Seer moves to usage credits on 8 December 2026.
- **Seamwell's moat is still the join,** plus running locally with the user's own agent. No product correlates failed payments or analytics drops with a Sentry error and a deploy, and none verify a fix against business metrics afterwards.
- **Prompt injection through telemetry is now a public attack.** The June 2026 "Agentjacking" disclosure planted commands in Sentry events that coding agents then ran. Seamwell's fenced context packs and Ask me approvals are a real selling point.

## Table stakes, and where Seamwell stands

Features at least three agent GUIs have (T3 Code, Claude Code desktop, Codex app, Cursor 3, Paradev, Conductor, Emdash):

| Feature | Seamwell |
| --- | --- |
| Worktree per thread, env copying, setup script | Done |
| Diff with line comments sent to the agent | Done |
| Open a PR, follow CI, fix failing checks | Done |
| Address review comments, merge or auto-merge, watch a PR | Done |
| Per-turn checkpoints and restore | Done |
| Fork a thread | Done |
| Model and effort picker | Done |
| Plan mode | Done |
| Image attachments | Done |
| Queued follow-ups | Done |
| Command palette, thread search, full keyboard shortcuts | Done |
| Usage and cost view | Done |
| OS notifications | Done |
| Slack or webhook notifications | Done |
| Integrated terminal and browser preview | Not yet. Needs a native PTY, which the npm package avoids |
| Remote and mobile control | Not yet |
| Scheduled tasks and automations | Partly: the inbox drafts fixes for serious problems automatically |
| Desktop app (Electron or Tauri) | Not yet |
| Many agents through ACP | Not yet. Claude Code and Codex only |

Features at least two ops-to-fix products have:

| Feature | Seen in | Seamwell |
| --- | --- | --- |
| Actionability or fixability score | Seer, incident.io, Rootly, Traversal | Done |
| Similar past incidents | Datadog, PagerDuty, incident.io, Rootly, Cleric | Done |
| Hypotheses with evidence before fixing | Datadog, incident.io, Rootly, Traversal | Done, in the agent's instructions |
| Fix verification after deploy | Datadog, Cleric | Done, across services |
| PR iteration on CI and review comments | Seer, Datadog Bits Code | Done |
| Slack alerts | Almost all | Done |
| Postmortem draft from a timeline | Rootly, PagerDuty | Done |
| Incident timeline | incident.io, Rootly | Done |
| Rollback suggestion | Datadog, Resolve | Done, suggested and never run |
| Cost per run and spend caps | Seer, Resolve, Vercel | Done |
| Runbook ingestion | PagerDuty, Datadog | Not yet |

## Competitors (November 2026)

Since this round: Cursor is now part of SpaceX and branded Grok Build, Superset was renamed Paradev, and T3 Code grew to about a dozen agents.

### Agent GUIs

| Product | Better than Seamwell | Worse than Seamwell / missing |
|---|---|---|
| Claude Code desktop | Opens PRs, watches CI, auto-fixes failing checks and review comments. Line comments on diffs. Five permission modes. OS notifications, browser preview, scheduled tasks | Claude only. No cross-service inbox or context pack |
| Codex app | Local, worktree and cloud threads. Scheduled automations that feed a review queue. Good diff review | Codex only. Reviews call it cramped, with inconsistent shortcuts; lag after a redesign |
| Cursor 3 agents | Moves sessions between local and cloud. Agents follow their own PRs and fix CI. Screenshots and demos as evidence | Ties you to the Cursor IDE. No ops inbox |
| T3 Code | About 11 providers. One-click commit, push and PR. Mobile, and remote over Tailscale | No ops integrations |
| Conductor | Polished. One path per task: workspace, diff, PR, merge, archive. Checkpoints | Winding down after joining Meta |
| Vibe Kanban | Kanban board of tasks. Per-task dev server and browser. Diff comments go back to the agent | Sunsetting |
| Sculptor | Docker container per agent makes unattended mode safe | Slow container start. Claude and Codex only |

### Ops-signal to fix

| Product | Better than Seamwell | Worse than Seamwell / missing |
|---|---|---|
| Sentry Seer | Scores issues by how actionable they are and opens PRs automatically, using deep Sentry context. Can hand off to Claude Code or Cursor | Sentry data only. Runs in the cloud with no local approval. Moving to usage credits on 2026-12-08 |
| Vercel Agent | Investigates anomalies and failed deploys from logs and metrics. Validates fixes in a sandbox. Read-only by default | Vercel data only. Billed per token |
| Cursor Bugbot | Fixes PR review findings in cloud VMs | PRs only, not production signals. Users object to its pricing |
| Copilot coding agent / Agent HQ | GitHub-native. Assign an issue to Claude, Codex or Copilot | Runs in the cloud. No ops signals |
| Devin | Sentry webhooks or a daily batch of errors | A black box. You wire up the Sentry bridge yourself |
| Datadog, Rollbar, Cloudflare Issues | Telemetry to a PR or an agent hand-off | Each tied to one vendor's data |

## What Seamwell needs, ranked (November 2026)

The earlier ranking, kept for history. The tables at the top have the current status.

| # | Feature | Why | Size | Status |
|---|---|---|---|---|
| 1 | Open a PR from a thread, follow CI and review, fix failures | Table stakes in Claude desktop, Cursor, T3 Code, Conductor | M | Proposed |
| 2 | Notifications when an agent needs you | "Ask me" stalls silently without it | S | **Done:** tab badge plus system notification |
| 3 | Comment on diff lines, send the batch to the agent | Claude desktop, Vibe Kanban, Codex | M | Proposed |
| 4 | Finer-grained approvals: patterns, plan mode | Approving every call one by one is tiring | S–M | Partly done: by program, or exact text for compound commands |
| 5 | Automatic triage queue: pre-build context packs for new regressions | Codex automations, Seer's actionability score, Cloudflare thresholds | M | Proposed |
| 6 | Worktree bootstrap: setup script, copy `.env`, shared deps | The most common complaint about worktree tools | S | Next |
| 7 | Keychain storage, least-privilege tokens | Seamwell holds Stripe and GitHub tokens | S | Next |
| 8 | Codex approvals | Every surviving GUI supports several agents | M | Blocked on Codex exposing a permission hook |
| 9 | Verify the fix: after deploy, check the Sentry issue stops and the PostHog event recovers | Nobody closes this loop across services | M | Part of #5 |
| 10 | Per-worktree preview and screenshots | Claude desktop, Cursor, Vibe Kanban | M | Later |
| 11 | Remote and mobile approvals | Approval-gated runs need you wherever you are | M–L | Later |
| 12 | Several agents or models per task | Cursor, Agent HQ | M | Low priority for bug fixes |

## Pitfalls, and what this round fixed

- **Prompt injection from telemetry.** Error messages, commit messages and build logs can contain attacker-written text.
  - **Fixed:** context packs now wrap all service data in `<untrusted-data>` fences, strip any attempt to close the fence early, and tell the agent to treat the content as evidence only.
- **Review is the bottleneck.** Parallel agents just move the backlog into review.
  - **Next:** rank the inbox by impact (MRR at risk, users affected), keep diffs small, and summarise the evidence.
- **Lag.** The Codex redesign drew complaints.
  - **Done:** Seamwell limits blur to four surfaces.
  - **Next:** virtualise long transcripts and diffs.
- **Half-done keyboard support** looks worse than none. When shortcuts come, cover every action at once.
- **Cost transparency.** Usage-based billing changes are the top complaint across this market.
  - **Done:** Seamwell shows cost per turn and per thread.

## Positioning

"Your production signals, joined up and handed to the agent you already pay for. Running on your machine, with nothing executed until you approve it." Lead with the inbox and the context pack, not the thread view.

## Sources

Refresh, December 2026:
T3 Code: https://github.com/pingdotgg/t3code (README, docs/user, releases v0.0.42–v0.1.13) · https://news.ycombinator.com/item?id=50636552
Claude Code desktop: https://code.claude.com/docs/en/desktop · https://code.claude.com/docs/en/desktop-scheduled-tasks
Codex: https://learn.chatgpt.com/docs · https://openai.com/index/codex-for-almost-everything
Cursor: https://cursor.com/changelog
Paradev, Conductor, Emdash: https://github.com/superset-sh/superset · https://conductor.build/changelog · https://github.com/generalaction/emdash
Ops agents: https://docs.sentry.io/product/ai-in-sentry/seer/autofix · https://docs.sentry.io/pricing · https://vercel.com/docs/agent/investigation · https://docs.datadoghq.com/bits_ai/bits_ai_sre/remediate_issues · https://docs.pagerduty.com/ai-automation/advance/sre-agent · https://incident.io/ai · https://rootly.com/agents · https://cleric.ai/pricing · https://resolve.ai/pricing · https://www.traversal.com/
Open-source neighbours: https://github.com/superloglabs/responder-oss · https://github.com/Tracer-Cloud/opensre · https://github.com/Blazity/issue-triage-agent
Agentjacking: https://thenextweb.com/news/agentjacking-ai-coding-agents-sentry

Earlier round:

Claude Code desktop: https://code.claude.com/docs/en/desktop · https://claude.com/blog/claude-code-desktop-redesign · https://code.claude.com/docs/en/claude-code-on-the-web
Codex: https://openai.com/index/introducing-the-codex-app/ · https://developers.openai.com/codex/pricing · https://wetheflywheel.com/en/guides/codex-desktop-app-review/ · https://community.openai.com/t/the-new-codex-app-ui-redesign-is-insanely-laggy/1401335 · https://every.to/vibe-check/codex-vibe-check
Cursor: https://cursor.com/changelog/3-0 · https://cursor.com/changelog/08-19-26 · https://forum.cursor.com/t/cursor-3-worktrees-best-of-n/156507 · https://cursor.com/blog/bugbot-autofix · https://cursor.com/blog/may-2026-bugbot-changes · https://forum.cursor.com/t/bugbot-price-hike-135/174859
T3 Code: https://github.com/pingdotgg/t3code · https://betterstack.com/community/guides/ai/t3-code/
Conductor: https://www.conductor.build/docs · https://madewithlove.com/blog/conductor-running-multiple-ai-coding-agents-in-parallel/ · https://theregister.com/ai-and-ml/2026/11/05/meta-brings-conductor-on-board-its-model-train/5307711 · https://unite.ai/conductor-joins-meta-and-will-shut-down-its-coding-agent-cloud
Others: https://github.com/BloopAI/vibe-kanban · https://imbue.com/sculptor/ · https://rywalker.com/research/crystal · https://paradev.com/compare/best-ai-coding-agents-2026
Ops agents: https://docs.sentry.io/product/issues/issue-details/suggested-fix/ · https://sentry.io/about/press-releases/sentry-expands-seer-ai-debugging-agent · https://vercel.com/docs/agent · https://vercel.com/docs/agent/investigation · https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/ · https://github.blog/changelog/2026/04/27/github-copilot-is-moving-to-usage-based-billing/ · https://docs.devin.ai/enterprise/integrations/sentry · https://factory.com/news/incident-response · https://blog.cloudflare.com/real-time-issue-detection/ · https://www.datadoghq.com/product/ai/bits-ai-dev-agent/ · https://rollbar.com/blog/resolve-now-fixes-your-errors-not-just-diagnoses-them
