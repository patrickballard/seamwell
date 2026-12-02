// Writes docs/tools.md from the connectors themselves, so the list can't drift. Run: npm run docs:tools
import fs from "node:fs";
import { CATEGORIES, TOOL } from "../lib/board/catalog";
import { CONNECTORS } from "../lib/board/service";

let md = `# Tools Seamwell reads

Generated from the connectors by \`npm run docs:tools\`. Every connection is read-only: Seamwell only sends GET requests, plus GraphQL queries and metrics queries that read data, and checks each token against the live API before saving it. Where a service has no read-only tokens, its setup says so.

`;
for (const cat of CATEGORIES) {
  const cs = CONNECTORS.filter((c) => TOOL[c.id].category === cat.id);
  if (!cs.length) continue;
  md += `## ${cat.label}\n\n| Tool | What the board shows | Token |\n| --- | --- | --- |\n`;
  for (const c of cs) {
    const fields = c.fields.map((f) => `${f.label}${f.optional ? " (optional)" : ""}`).join(", ");
    md += `| **${TOOL[c.id].name}**${TOOL[c.id].verified ? "" : " (Beta)"} | ${TOOL[c.id].blurb} | ${c.setup.replace(/\|/g, "\\|")} [Create one](${c.docsUrl}). Fields: ${fields}. |\n`;
  }
  md += "\n";
}
md += `**Beta** tools are tested against sample responses shaped like each API's documentation, but haven't passed the nightly checks against a real account yet. If a Beta tool's numbers differ from the tool's own dashboard, open Connections, use **Inspect**, and [open an issue](https://github.com/patrickballard/seamwell/issues) with the copied report.

## Settings for live checks

The [live checks](live-checks.md) read each tool's settings from one environment variable holding JSON with these keys. Keys marked ? are optional.

| Tool | Variable | Keys |
| --- | --- | --- |
`;
for (const c of CONNECTORS) {
  md += `| ${TOOL[c.id].name} | \`SEAMWELL_LIVE_${c.id.toUpperCase()}\` | ${c.fields.map((f) => `\`${f.key}\`${f.optional ? "?" : ""}`).join(", ")} |\n`;
}
fs.writeFileSync("docs/tools.md", md);
console.log(`docs/tools.md: ${CONNECTORS.length} tools`);

// docs/images/works-with-{light,dark}.svg: every tool's logo and name, for the README.
import { LOGO_PATHS } from "../app/ui/logos";
import { TOOLS } from "../lib/board/catalog";

function strip(theme: "light" | "dark") {
  const ink = theme === "light" ? "#1d1d1f" : "#f5f5f7";
  const sub = theme === "light" ? "#6e6e73" : "#98989d";
  const tile = theme === "light" ? "#ffffff" : "#2c2c30";
  const edge = theme === "light" ? "rgba(0,0,0,0.1)" : "rgba(255,255,255,0.12)";
  const cols = 6;
  const cw = 150;
  const rh = 96;
  const rows = Math.ceil(TOOLS.length / cols);
  const w = cols * cw;
  const h = rows * rh;
  let body = "";
  TOOLS.forEach((t, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, TOOLS.length - row * cols);
    const x0 = (w - inRow * cw) / 2 + (i % cols) * cw + cw / 2;
    const y0 = row * rh + 8;
    const color = t.mono && theme === "dark" ? "#f5f5f7" : t.color;
    body += `<rect x="${x0 - 24}" y="${y0}" width="48" height="48" rx="13" fill="${tile}" stroke="${edge}"/>`;
    const tr = `translate(${x0 - 14} ${y0 + 10}) scale(${28 / 24})`;
    if (t.id === "posthog") {
      const bands: [number, number, string][] = [[0, 5, "#1D4AFF"], [5, 10, "#F54E00"], [10, 15.3, "#F9BD2B"], [15.3, 24, theme === "light" ? "#000" : "#fff"]];
      bands.forEach(([a, b], k) => (body += `<clipPath id="ph${theme}${k}"><rect x="${a}" y="0" width="${b - a}" height="24"/></clipPath>`));
      bands.forEach(([, , c], k) => (body += `<path transform="${tr}" clip-path="url(#ph${theme}${k})" d="${LOGO_PATHS.posthog}" fill="${c}"/>`));
    } else if (LOGO_PATHS[t.id]) body += `<path transform="${tr}" d="${LOGO_PATHS[t.id]}" fill="${color}"/>`;
    // No logo in Simple Icons: the tool's initial.
    else body += `<text x="${x0}" y="${y0 + 34}" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="24" font-weight="800" fill="${color}">${t.name.charAt(0)}</text>`;
    body += `<text x="${x0}" y="${y0 + 70}" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="13" font-weight="600" fill="${ink}">${t.name}</text>`;
  });
  void sub;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Works with ${TOOLS.map((t) => t.name).join(", ")}">${body}</svg>\n`;
}
fs.mkdirSync("docs/images", { recursive: true });
for (const theme of ["light", "dark"] as const) fs.writeFileSync(`docs/images/works-with-${theme}.svg`, strip(theme));
console.log("docs/images/works-with-{light,dark}.svg");
