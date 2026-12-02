# Models, plans, images, queued messages and spend caps

Five things you can set per thread, in the New thread and Fix sheets, and while the thread runs.

## How Claude Code is run now

Every Claude Code turn now uses stream-json for input as well as output:

```
claude -p --output-format stream-json --verbose --input-format stream-json --permission-mode … [--model …] [--effort …] [--max-budget-usd …] [--resume <session>]
```

Seamwell writes your message to stdin as one JSON line, keeps stdin open while the agent works, and closes it when the turn's result arrives, so the process exits as before. This is what lets Seamwell send images as image blocks and send messages into a running turn.

Codex is unchanged except for the new flags below.

## Model and effort

Pick a model and a reasoning effort in New thread or Fix. **Default** passes nothing, so the agent uses its own setting. **Other…** takes any model id.

| | Claude Code | Codex |
| --- | --- | --- |
| Models in the list | Fable, Opus, Sonnet, Haiku (aliases for the latest of each) | GPT-6.2 Sol, GPT-6.2 Astra |
| Model flag | `--model <alias or full id>` | `-m <model>` |
| Effort levels | Low, Medium, High, Extra high, Max | Low, Medium, High |
| Effort flag | `--effort <low\|medium\|high\|xhigh\|max>` | `-c model_reasoning_effort=<level>` |

Both are saved on the thread. The model and effort pickers under the reply box change them for the next turn and the ones after it. The thread header shows the model and effort, for example "Claude Code · Opus · High effort · Ask me". Not every model takes every effort level; the agent decides what to do with one it doesn't support.

A typed model id may only use letters, numbers and `. _ : / @ [ ] -`, and can't start with `-`, so it can't be read as another flag.

## Plan first

A fourth permission mode, for Claude Code only. Codex's `exec` mode has no plan mode, so the option is hidden for Codex.

- The agent runs with `--permission-mode plan`. It reads the code and writes a plan, and edits nothing.
- Commands outside Claude Code's read-only set go to Seamwell's approval card, as in Ask me.
- When Claude Code presents the plan (its `ExitPlanMode` tool), Seamwell shows it as a plan card instead of a tool call, and tells the agent to stop and wait for you. If the agent ends its turn without that tool, the card points at its last message instead.
- **Approve plan** switches the thread to the mode you picked when you started it (Ask me unless you chose otherwise; the card lets you change it) and sends "Go ahead with the plan."
- **Revise** puts the cursor in the reply box. Your reply goes to the agent while it's still in Plan first, and it comes back with a new plan.

## Images

Paste, drop or pick images in the New thread task box and the reply box. They show as thumbnails before you send, and in the thread afterwards; click one to open it full size.

- **Types:** PNG, JPEG, GIF and WebP. Seamwell checks the file's own bytes, not its name. SVG isn't accepted.
- **Limits:** up to 10 images per message, 5 MB each (the Claude API's limit), 20 MB per message in total.
- **Storage:** `~/.seamwell/attachments/<thread>/`, with file mode 600. Never in the worktree, so an image can't be committed. An image is uploaded when you attach it and held in `attachments/_staged/` until you send; unsent uploads are removed after a day. Removing a queued message deletes its images.
- **Claude Code:** sent as base64 image blocks in the stream-json user message, so the model sees them directly. We chose this over passing file paths for the agent to open, because a path outside the worktree needs extra permission to read, and the agent might not open it at all.
- **Codex:** `--image=<path>` for each image, after the prompt argument.

## Queued messages

While the agent works, the reply box's button becomes **Queue**. Queued messages:

- are stored on the thread, so they survive a reload and a server restart;
- show above the reply box, where you can edit one (click its text), remove it, or **Send now**;
- go out one per turn, in order, each when the previous turn ends successfully;
- stay queued if a turn fails, is stopped, or hits the spend cap. **Send now** sends one when you're ready.

**Send now while the agent is working** sends the message into the running turn (Claude Code only). Claude Code's stream-json input supports this: a message sent during tool calls reaches the agent when those calls finish, and it answers it in the same turn. For Codex, Send now only appears once the turn is over.

## Spend cap

Set **Stop at $N** in New thread or Fix, or with the "Stop at" control under the reply box. Claude Code only: Codex's JSON output has no cost, so a cap couldn't be enforced.

- **Native flag:** each Claude Code run gets `--max-budget-usd <what's left of the cap>`. Claude Code doesn't count spend from earlier runs of a resumed session toward this flag, so Seamwell passes what's left rather than the cap itself. Claude Code stops the run itself once it reaches that amount (result `error_max_budget_usd`). It checks after each model response, so spend can pass the cap by up to one response.
- **Seamwell's own check:** the thread's total comes from each result's `total_cost_usd`, which for Claude Code is the session's running total. When a turn ends at or over the cap, Seamwell doesn't send anything else, queued messages included, and refuses new turns.
- Either way the thread shows **Stopped at the $5 spend cap**, the header shows "$5.03 of $5", and a bar above the reply box offers a higher cap. **Raise and continue** saves it and carries on: the next queued message if the turn had finished, or "Carry on from where you stopped." if the cap stopped the agent mid-task.
- Costs are Claude Code's own estimates and can differ from your bill.

## API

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

## Not yet checked against a live install

- Claude Code with `--input-format stream-json`, image blocks, mid-turn messages and `--max-budget-usd` was built from Claude Code's documentation and `claude --help` (2.1.333). The smoke test and unit tests run against the fake agent, which speaks the same format. A real run hasn't been made, so as not to spend money on your account.
- Whether Claude Code routes `ExitPlanMode` to `--permission-prompt-tool` isn't documented. Seamwell handles both: it answers the approval itself, and it detects the tool call in the stream either way.
- Codex isn't installed here. The `-m`, `-c model_reasoning_effort=` and `--image` flags follow Codex's CLI reference, but `codex exec resume` doesn't document `-m` and `-c`, so a model change on a resumed Codex thread may be ignored. The Codex model names are from its docs and may change.
