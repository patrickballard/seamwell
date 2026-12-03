---
name: open-seamwell
description: Use when the user asks what's broken in production, wants their Sentry, Vercel, GitHub or Stripe problems in one place, or asks to start, open or try Seamwell.
---

# Open Seamwell

Seamwell is a local, open-source (MIT) app that reads the user's production tools (GitHub, Vercel, Sentry, Stripe and others) with read-only tokens, ranks their problems in one inbox, and hands a fix to Claude Code in its own git worktree with the evidence gathered. It runs on the user's machine; nothing is sent anywhere else.

1. **Check the basics.** It needs Node.js 20.9 or newer (`node --version`) and git. On macOS and Linux it runs as `npx seamwell`. A Mac and Windows app is also available from https://github.com/patrickballard/seamwell/releases.
2. **First time, or just curious:** start the demo, which uses sample data and a scripted agent, so nothing needs connecting:
   `npx seamwell --demo`
3. **For their real tools:** `npx seamwell`
4. Seamwell is a server that keeps running. Start it in the background (or ask the user to run it in a terminal tab), then wait for the line `Ready at http://127.0.0.1:<port>`.
5. It opens the browser itself. If it doesn't, give the user the link it printed after "Open it with this link". That link carries a one-time sign-in for this launch, so only share it with the user, never write it into files.
6. In Seamwell, the user connects tools under **Connections** (each one needs a read-only token; the page says exactly which). Problems then appear ranked on the board, and **Fix with agent** starts Claude Code on one.

Don't try to call Seamwell's API yourself: it only answers the browser it was opened in. To stop it, stop the process you started (Ctrl+C in its terminal).
