# Checkpoints, diff scopes, forks, merging and watching pull requests

Notes to fold into how-it-works.md.

## Checkpoints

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

## Changes: which changes to show

The Changes tab has a picker:

| View | Shows |
| --- | --- |
| Whole thread | Everything since the thread's starting commit (the default) |
| Last turn | What changed since the checkpoint before the latest message |
| Uncommitted | What isn't committed on the branch yet |
| One turn… | What one turn changed: from its checkpoint to the next one |

Line comments work in every view except an earlier turn, whose line numbers may no longer match the files.

## Fork

**Fork** in a thread's toolbar starts a new thread from this one's files as they are now, uncommitted and untracked files included. Give it a title and a first message.

- Seamwell commits the current files to a new branch `sw/<title>-<id>` (one commit on top of the thread's `HEAD`, or no new commit if nothing is uncommitted) and checks it out in a new worktree. The original thread, its branch and its files aren't changed.
- The new worktree is set up like a new thread's (environment files, dependencies, `.seamwell/setup.sh`) unless you untick **Prepare the worktree**.
- **Claude Code** carries the conversation over: the first turn runs with `--resume <session> --fork-session`, so the fork gets its own session that starts with everything said so far.
- **Codex** can't fork a session from `codex exec`, so the fork starts a new session. Its first message includes the original thread's task and the agent's last message, then yours.
- The fork keeps the original's agent, permission mode, service tools and "Always allow" answers, and starts from the same base, so its diff and pull request include the work it started from.
- The fork's thread says **Forked from …**, linking back.

Forking waits until the agent has finished.

## Merging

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

## Review comments

While a pull request is open, Seamwell also reads its review comments each minute with `gh api graphql`: unresolved review threads (with their replies), reviews that left a comment, and comments on the conversation. Resolved threads, approvals and comments from bots (such as deploy previews) are left out. The PR chip shows how many the agent hasn't seen, like "3 comments".

**Address comments** sends them to the agent as one follow-up turn. Each one has its file and line, the last few lines of code it points at, and what each person wrote. Like Fix CI's logs, every comment is fenced as untrusted data, and the agent is told to treat it as a reviewer's remarks, not instructions to follow blindly. The agent is told not to push, reply or resolve anything. Sent comments stop counting; a new reply on a thread makes it count again. When the agent has finished, **Push changes** pushes to the same pull request.

## Watch PR

**Watch PR** is a chip next to the PR chip. It's off until you turn it on for a thread.

- While the pull request is open, Seamwell checks it every minute, even when the thread isn't on screen (the server starts watching once Seamwell has been opened in a browser after it started). When checks fail that it hasn't acted on (a newly failing check, or the same one failing on a new commit), it sends Fix CI. When review comments arrive that the agent hasn't seen, it sends Address comments. Failures and comments that were already there when you turned it on are left to the buttons.
- It makes at most 3 automatic attempts per pull request. Then it stops, says so in the thread, and the chip reads **Watch stopped**. Turning it on again allows 3 more.
- It only runs in Ask me or Edits only mode, never Full auto. In Ask me, the agent's commands still wait for your approval.
- It never pushes without you. After an automatic turn, Push changes waits for you as usual, unless you ticked **Push the agent's fixes automatically**. Then Seamwell pushes the branch, never forcing.
- It stops by itself when the pull request is merged or closed, or the thread is archived.

## The line in how-it-works.md

"Seamwell never merges, closes or force-pushes a PR." should become:

> Seamwell merges a pull request only when you click Merge or Merge when ready and confirm. It never bypasses branch protection, never closes a pull request, and never force-pushes.
