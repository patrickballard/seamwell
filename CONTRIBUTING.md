# Contributing

Thanks for helping. Seamwell is a local app: it launches coding agents on people's machines and holds their service tokens, so changes are held to a careful standard.

## Getting started

```bash
npm install
```

```bash
npm run dev:fake
```

`dev:fake` runs the app with a stand-in agent, so you can work on anything without spending Claude or Codex usage. `npm run dev:demo` fills the board with sample data.

## Before you open a pull request

Run all three. CI runs them too, on macOS, Linux and Windows.

```bash
npm test
```

```bash
npm run typecheck && npx next build
```

```bash
npm run smoke
```

The smoke test needs `npm run dev:fake` running in another terminal.

- **One change per pull request**, with a short description of what it does and how you checked it.
- **Tests:** new behaviour gets a unit test. Anything touching threads, approvals or worktrees gets a smoke check too.
- **Connectors:** a new tool needs `demo` data shaped like the real API responses, kept in its own connector file, and a test. See "Add a tool" in [docs/development.md](docs/development.md).
- **UI:** match the design system in `app/globals.css`, and check light and dark at desktop and phone widths.

## Things we won't merge

- Anything that sends tokens, code or thread content off the user's machine without them turning it on.
- Changes that let an agent act without approval in **Ask me** mode.
- Hard dependencies on one agent vendor where an adapter in `lib/agents.ts` would do.

## Security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
