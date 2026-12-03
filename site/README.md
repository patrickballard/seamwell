# seamwell.vercel.app

Seamwell's website. Plain HTML, CSS and a little JS, with no build step.

- `index.html` is the home page and `download.html` is served at `/download` (Vercel's `cleanUrls`). `404.html` is the not-found page.
- `tokens.css` and `mark.svg` are copies of `brand/tokens.css` and `brand/mark.svg`. Change those first, then copy them here.
- `styles.css` uses only the tokens, so the site looks like the app (see `brand/README.md`).
- `main.js` picks the download for the visitor's computer (Apple Silicon is the default for Macs, and Chromium browsers report Intel Macs) and runs the copy buttons. The pages work without it.
- Download links point to `https://github.com/patrickballard/seamwell/releases/latest/download/` + `Seamwell-mac-arm64.dmg`, `Seamwell-mac-x64.dmg` or `Seamwell-windows-x64.exe`, the names `desktop/electron-builder.config.cjs` gives the release files.
- `images/` holds the app screenshots from `docs/images`. To show a video instead, follow the comment above the first `<figure>` in `index.html`.
- `og.png` (1200×630), `favicon.png` and `apple-touch-icon.png` were rendered from HTML with headless Chrome.
- `vercel.json` sets clean URLs and the security headers. The Content Security Policy allows only this site's own files, so there are no third-party scripts, fonts or trackers. Inline `<script>` and `style=""` attributes are blocked by it.

## Deploying

In Vercel: Add New → Project → import `patrickballard/seamwell`, set **Root Directory** to `site`, Framework Preset **Other**, leave the build and output settings empty, and deploy.
