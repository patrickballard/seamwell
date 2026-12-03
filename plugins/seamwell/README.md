# Seamwell plugin for Claude Code

Skills for fixing production problems, from [Seamwell](https://github.com/patrickballard/seamwell). They work in any project, with or without Seamwell running.

| Skill | When Claude uses it |
| --- | --- |
| `/seamwell:incident-fix` | Fixing a production problem: evidence first, the smallest safe fix, a regression test |
| `/seamwell:systematic-debugging` | Any bug or failing test: reproduce, find the root cause, then fix |
| `/seamwell:verify-before-done` | Before saying anything is fixed or passing |
| `/seamwell:security-review` | Code that handles input, auth, secrets, files, shell commands or payments |
| `/seamwell:open-seamwell` | "What's broken in production?": starts Seamwell's ranked inbox (or its demo) |

## Install

In Claude Code:

```
/plugin marketplace add patrickballard/seamwell
/plugin install seamwell@seamwell
```

Or from a terminal: `claude plugin install seamwell --marketplace patrickballard/seamwell`.

## Seamwell

Seamwell is a local, MIT-licensed app that joins GitHub, Vercel, Sentry, Stripe and other tools into one ranked inbox, groups alerts into one incident with a suspect commit, and hands the fix to Claude Code in its own git worktree. Commands wait for your approval, and after the fix ships it checks the error actually stopped. Try it with `npx seamwell --demo`.

These skills are the same ones Seamwell gives its agents (`lib/plugins-server.ts`); a test keeps them in sync.
