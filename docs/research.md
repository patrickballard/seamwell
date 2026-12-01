# Patchbay: market research

December 2026. Compiled from vendor docs, changelogs, READMEs and reviews (sources at the end). Prices and dates come from those sources and change often; check them before quoting.

## The short version

- **The thread UI is now a commodity.** Claude Code desktop, the Codex app, Cursor 3, T3 Code, Paradev and Vibe Kanban all run agents in worktrees, stream their work and show diffs. Several standalone products have already gone: Conductor joined Meta (Nov 2026) and is winding down, Crystal was discontinued (Feb 2026), and Vibe Kanban says it's sunsetting. Don't compete on the thread view. Make it good enough and move on.
- **Ops-to-fix agents are all locked to one vendor.** Sentry Seer, Vercel Agent, Cursor Bugbot, Datadog's agent and Cloudflare Issues each see only their own data, run in the vendor's cloud, and are moving to usage-based billing that users complain about.
- **Patchbay's moat is the join.** It connects deploys, CI, errors, failed payments and product-event drops to one suspect commit, then hands that evidence to an agent the user already pays for, running locally behind an approval gate. No competitor I found links revenue or analytics signals to a commit.

## Competitors

### Agent GUIs

| Product | Better than Patchbay | Worse than Patchbay / missing |
|---|---|---|
| Claude Code desktop | Opens PRs, watches CI, auto-fixes failing checks and review comments. Line comments on diffs. Five permission modes. OS notifications, browser preview, scheduled tasks | Claude only. No cross-service inbox or context pack |
| Codex app | Local, worktree and cloud threads. Scheduled automations that feed a review queue. Good diff review | Codex only. Reviews call it cramped, with inconsistent shortcuts; lag after a redesign |
| Cursor 3 agents | Moves sessions between local and cloud. Agents follow their own PRs and fix CI. Screenshots and demos as evidence | Ties you to the Cursor IDE. No ops inbox |
| T3 Code | About 11 providers. One-click commit, push and PR. Mobile, and remote over Tailscale | No ops integrations |
| Conductor | Polished. One path per task: workspace, diff, PR, merge, archive. Checkpoints | Winding down after joining Meta |
| Vibe Kanban | Kanban board of tasks. Per-task dev server and browser. Diff comments go back to the agent | Sunsetting |
| Sculptor | Docker container per agent makes unattended mode safe | Slow container start. Claude and Codex only |

### Ops-signal to fix

| Product | Better than Patchbay | Worse than Patchbay / missing |
|---|---|---|
| Sentry Seer | Scores issues by how actionable they are and opens PRs automatically, using deep Sentry context. Can hand off to Claude Code or Cursor | Sentry data only. Runs in the cloud with no local approval. Moving to usage credits on 2026-12-08 |
| Vercel Agent | Investigates anomalies and failed deploys from logs and metrics. Validates fixes in a sandbox. Read-only by default | Vercel data only. Billed per token |
| Cursor Bugbot | Fixes PR review findings in cloud VMs | PRs only, not production signals. Users object to its pricing |
| Copilot coding agent / Agent HQ | GitHub-native. Assign an issue to Claude, Codex or Copilot | Runs in the cloud. No ops signals |
| Devin | Sentry webhooks or a daily batch of errors | A black box. You wire up the Sentry bridge yourself |
| Datadog, Rollbar, Cloudflare Issues | Telemetry to a PR or an agent hand-off | Each tied to one vendor's data |

## What Patchbay needs, ranked

| # | Feature | Why | Size | Status |
|---|---|---|---|---|
| 1 | Open a PR from a thread, follow CI and review, fix failures | Table stakes in Claude desktop, Cursor, T3 Code, Conductor | M | Proposed |
| 2 | Notifications when an agent needs you | "Ask me" stalls silently without it | S | **Done:** tab badge plus system notification |
| 3 | Comment on diff lines, send the batch to the agent | Claude desktop, Vibe Kanban, Codex | M | Proposed |
| 4 | Finer-grained approvals: patterns, plan mode | Approving every call one by one is tiring | S–M | Partly done: by program, or exact text for compound commands |
| 5 | Automatic triage queue: pre-build context packs for new regressions | Codex automations, Seer's actionability score, Cloudflare thresholds | M | Proposed |
| 6 | Worktree bootstrap: setup script, copy `.env`, shared deps | The most common complaint about worktree tools | S | Next |
| 7 | Keychain storage, least-privilege tokens | Patchbay holds Stripe and GitHub tokens | S | Next |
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
  - **Done:** Patchbay limits blur to four surfaces.
  - **Next:** virtualise long transcripts and diffs.
- **Half-done keyboard support** looks worse than none. When shortcuts come, cover every action at once.
- **Cost transparency.** Usage-based billing changes are the top complaint across this market.
  - **Done:** Patchbay shows cost per turn and per thread.

## Positioning

"Your production signals, joined up and handed to the agent you already pay for. Running on your machine, with nothing executed until you approve it." Lead with the inbox and the context pack, not the thread view.

## Sources

Claude Code desktop: https://code.claude.com/docs/en/desktop · https://claude.com/blog/claude-code-desktop-redesign · https://code.claude.com/docs/en/claude-code-on-the-web
Codex: https://openai.com/index/introducing-the-codex-app/ · https://developers.openai.com/codex/pricing · https://wetheflywheel.com/en/guides/codex-desktop-app-review/ · https://community.openai.com/t/the-new-codex-app-ui-redesign-is-insanely-laggy/1401335 · https://every.to/vibe-check/codex-vibe-check
Cursor: https://cursor.com/changelog/3-0 · https://cursor.com/changelog/08-19-26 · https://forum.cursor.com/t/cursor-3-worktrees-best-of-n/156507 · https://cursor.com/blog/bugbot-autofix · https://cursor.com/blog/may-2026-bugbot-changes · https://forum.cursor.com/t/bugbot-price-hike-135/174859
T3 Code: https://github.com/pingdotgg/t3code · https://betterstack.com/community/guides/ai/t3-code/
Conductor: https://www.conductor.build/docs · https://madewithlove.com/blog/conductor-running-multiple-ai-coding-agents-in-parallel/ · https://theregister.com/ai-and-ml/2026/11/05/meta-brings-conductor-on-board-its-model-train/5307711 · https://unite.ai/conductor-joins-meta-and-will-shut-down-its-coding-agent-cloud
Others: https://github.com/BloopAI/vibe-kanban · https://imbue.com/sculptor/ · https://rywalker.com/research/crystal · https://paradev.com/compare/best-ai-coding-agents-2026
Ops agents: https://docs.sentry.io/product/issues/issue-details/suggested-fix/ · https://sentry.io/about/press-releases/sentry-expands-seer-ai-debugging-agent · https://vercel.com/docs/agent · https://vercel.com/docs/agent/investigation · https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/ · https://github.blog/changelog/2026/04/27/github-copilot-is-moving-to-usage-based-billing/ · https://docs.devin.ai/enterprise/integrations/sentry · https://factory.com/news/incident-response · https://blog.cloudflare.com/real-time-issue-detection/ · https://www.datadoghq.com/product/ai/bits-ai-dev-agent/ · https://rollbar.com/blog/resolve-now-fixes-your-errors-not-just-diagnoses-them
