# Seamwell canary

A repository that is broken on purpose, for Seamwell's nightly live checks. Copy this folder into a
new private repository (for example `seamwell-canary`), then follow
[docs/live-checks.md](../../../docs/live-checks.md) in the Seamwell repository.

- `.github/workflows/fail.yml` is a workflow that always fails. The seed step starts it.
- `package.json` has a build that always fails. Import the repository into Vercel and add a deploy
  hook; the seed step calls the hook.
