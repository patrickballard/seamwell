import { useId } from "react";
import { TOOL, TOOLS, toolName } from "@/lib/board/catalog";
import type { ServiceId } from "@/lib/board/types";
import { LOGO_PATHS } from "./logos";

export const SERVICE_NAME = Object.fromEntries(TOOLS.map((t) => [t.id, t.name])) as Record<ServiceId, string>;

/** PostHog's mark is three coloured columns and a hedgehog: the one path, clipped four ways. */
const POSTHOG_BANDS: [number, number, string | null][] = [
  [0, 5, "#1D4AFF"],
  [5, 10, "#F54E00"],
  [10, 15.3, "#F9BD2B"],
  [15.3, 24, null], // the hedgehog: black, or white on dark
];

function Mark({ id, size }: { id: ServiceId; size: number }) {
  const uid = useId().replace(/:/g, "");
  const d = LOGO_PATHS[id];
  if (id === "posthog") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          {POSTHOG_BANDS.map(([x0, x1], i) => (
            <clipPath key={i} id={`${uid}-${i}`}>
              <rect x={x0} y={0} width={x1 - x0} height={24} />
            </clipPath>
          ))}
        </defs>
        {POSTHOG_BANDS.map(([, , fill], i) => (
          <path key={i} d={d} clipPath={`url(#${uid}-${i})`} fill={fill ?? "var(--logo-ink)"} />
        ))}
      </svg>
    );
  }
  if (!d) {
    // No logo in Simple Icons: the tool's initial, in its brand colour.
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <text x="12" y="18.5" textAnchor="middle" fontSize="19" fontWeight="800" fontFamily="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" fill="currentColor">
          {(TOOL[id]?.name ?? id).charAt(0)}
        </text>
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

/** CSS variables for a tool's brand: `--brand`, and `--brand-ink` for text, lines and logos (black brands turn white on dark). */
export function brandStyle(id: ServiceId): React.CSSProperties {
  const t = TOOL[id];
  return { "--brand": t?.color ?? "var(--accent)" } as React.CSSProperties;
}

/**
 * A tool's logo in its brand colour. Black brands (GitHub, Vercel…) turn white on dark backgrounds.
 * `tile` sits it on a small rounded square, like an app icon.
 */
export function Logo({ id, size = 16, tile = false, title }: { id: ServiceId; size?: number; tile?: boolean; title?: string }) {
  const t = TOOL[id];
  const style = brandStyle(id);
  const cls = `logo branded${t?.mono ? " ink-flip" : ""}`;
  if (!tile) {
    return (
      <span className={cls} style={style} title={title}>
        <Mark id={id} size={size} />
      </span>
    );
  }
  return (
    <span className={`${cls} logo-tile`} style={{ ...style, width: size, height: size }} title={title}>
      <Mark id={id} size={Math.round(size * 0.6)} />
    </span>
  );
}

/** Kept for the places that show a small tool marker next to text. */
export function ServiceChip({ id }: { id: ServiceId }) {
  return <Logo id={id} size={20} tile title={toolName(id)} />;
}
