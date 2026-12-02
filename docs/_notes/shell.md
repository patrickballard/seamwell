# The app shell: palette, shortcuts, sidebar, usage and notifications

## Command palette

Press **⌘K** (Ctrl+K on Windows and Linux), or the search button at the top of the sidebar.

- **Threads:** matches titles, branches, repository names and PR numbers (`#42`) as you type.
- **Messages:** after a short pause, Seamwell also searches the text of your messages and the agent's replies, including archived threads. Results show the line that matched.
- **Actions:** every action in the app, with its shortcut. Thread actions such as Stop and Archive only appear when a thread is open and they make sense.
- **Inbox:** problems on the board that need fixing. Choosing one opens **Fix with agent**.

Matching is forgiving. Every word you type has to appear, but letters in order also count, so `nwthr` finds New thread. Things you opened from the palette recently come first.

↑ and ↓ move, Return opens, Esc closes, and Tab stays inside the palette.

**Limits.** The message search reads the newest threads first, at most 2 MB of each thread's log and 24 MB in all, and returns at most 50 threads (20 by default). Only message lines are decoded; tool output is skipped without being read into memory. If a limit cuts the search short, older text may be missing from the results.

## Keyboard shortcuts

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

## Sidebar

- **Filter:** the box above the threads filters by title, branch and repository. Press / to jump to it, Esc to clear it, and Return to open the first match.
- **Pin:** hover a thread and click the pin. Pinned threads stay at the top, in their own section.
- **Rename:** hover and click the pencil, double-click the thread, or press F2. Return saves and Esc cancels. Renaming changes the name shown in Seamwell, not the branch.
- **Repositories:** with threads in more than one repository, each repository gets its own header. Click it to fold the group; Seamwell remembers which are folded in this browser. ⌘1–9 and ⌥⌘↑/↓ follow the sidebar as you see it, skipping folded groups.

Pins and names are saved on the thread in `~/.seamwell/threads.json`. A thread that isn't pinned has no `pinned` field, so older versions of Seamwell read the file as before.

## Usage

**Usage** in the sidebar shows the last 30 days:

- cost, tokens and turns in total, and all-time totals
- a bar for each day, by cost or by tokens
- cost and tokens by agent and model
- the 10 threads that used the most

It reads the results stored in each thread's log (`~/.seamwell/events/`), so it covers archived threads too. Each log is read once and then only from where it left off.

**What the costs mean.** The cost is what the agent reports for each turn. If you use Claude Code with a Claude subscription, that's the **API-equivalent cost**: what the same tokens would cost on the API, not what you're billed. Codex doesn't report cost, so its turns show tokens only. Tokens include cached input. Turns from before this version have cost but no token counts.

## Notifications to Slack or a webhook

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

**Storage.** The URL is a secret: anyone with it can post to your channel. It's stored like the board's tokens, in the macOS Keychain or Linux Secret Service when there is one, otherwise in `~/.seamwell/notify.json` with file mode 600. The browser only ever sees `••••` and the last four characters. **Remove URL** deletes it.

## For developers

- **Shortcut registry:** `lib/shortcuts.ts` lists every shortcut. The key handler in `app/ui/App.tsx`, the palette and the shortcuts sheet all read it. A test fails if two shortcuts share keys in scopes that can be active together, or if one uses a key the browser keeps.
- **Commands:** the shell sends each command as a `seamwell:command` DOM event (`app/ui/commands.ts`). A component that handles it calls `preventDefault()`; otherwise the shell falls back to doing it itself where it can. In React: `useCommand("thread.toggleChanges", handler)`.
- **Endpoints:** `GET /api/search?q=&limit=`, `GET /api/usage`, `PATCH /api/threads/:id` (`{ title?, pinned? }`), `GET|PUT|DELETE /api/notifications`, `POST /api/notifications/test`.
- **Notifier:** `lib/notify/`, started from `instrumentation.ts`.
