# Security

Seamwell runs coding agents on your machine and stores read-only tokens for your services, so we take reports seriously.

## Reporting a vulnerability

Use GitHub's **Report a vulnerability** button on this repository's Security tab. That opens a private advisory only maintainers can see. Please include what an attacker could do, and steps to reproduce.

We aim to acknowledge reports within 3 days and to ship a fix for confirmed high-severity issues within 14 days.

## What Seamwell protects

- **The local API** answers only same-origin requests on `127.0.0.1`/`localhost`, which blocks other websites and DNS rebinding from driving it.
- **Tokens** are stored in the macOS Keychain or the Linux Secret Service when available, otherwise in a file only your user can read. They are never sent to the browser.
- **The approval endpoint** that Claude Code calls in Ask me mode needs a per-thread secret.
- **Production data** given to agents (error messages, commit messages, logs) is fenced and marked as untrusted, to resist prompt injection.
- **Copied `.env` files** are only ones your `.gitignore` ignores, so archiving a thread can't commit them.

Anything that weakens one of these is in scope.
