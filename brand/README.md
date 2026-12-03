# Seamwell brand

One look everywhere: the app, the desktop app's own pages (start-up, missing agent, update), and the website.

- `tokens.css`: colours, fonts and shadows, light and dark. A copy of the `:root` blocks in `app/globals.css`; `lib/brand.test.ts` fails if they drift. Change them in `app/globals.css` first, then copy.
- `mark.svg`: the mark from the app's sidebar (blue rounded square, two white dots). Use it for the website logo and favicon.
- `site/` (the website) and `desktop/pages/` keep copies of `tokens.css` and `mark.svg`. After changing them here, copy them there too; `lib/brand.test.ts` fails until you do.
- `app-icon.svg`: the same mark on Apple's 1024 icon grid, for the Mac and Windows app icons.

What makes it look like Seamwell (from `app/globals.css`):
- System fonts: `--font` for text, `--font-display` for headings, `--font-rounded` for numbers, `--mono` for commands.
- A soft backdrop with two ambient glows (`--ambient-a` blue top-left, `--ambient-b` warm bottom-right) over `--backdrop`.
- Solid panels (`--panel`, radius 16px, `--shadow-panel`) and cards (`--card`, `--shadow-card`); frosted glass (`--glass` + 28px blur) only on floating bars.
- Pill buttons (radius 999px), the primary one in `--accent` with `--on-accent` text.
- Status colours `--green`, `--orange`, `--red`; hairline separators (`--separator`, 0.5px).
- Follows the system's light or dark mode. No other colours, fonts or gradients.
- Words: plain and short, say what happens ("Fix with agent", "Verified fixed").
