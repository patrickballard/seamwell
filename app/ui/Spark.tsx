import type { Tone } from "@/lib/board/types";

/** Small trend line with a soft area fill and an emphasised latest point. */
export default function Spark({ values, tone }: { values: number[]; tone?: Tone }) {
  if (values.length < 2) return null;
  const w = 120;
  const h = 30;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - ((v - min) / span) * (h - 7)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const color = tone === "bad" ? "var(--red)" : tone === "warn" ? "var(--orange)" : tone === "ok" ? "var(--green)" : "var(--brand-ink, var(--accent))";
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${line} L${w} ${h} L0 ${h} Z`} fill={color} opacity={0.12} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      <circle cx={lx} cy={ly} r={2.5} fill={color} />
    </svg>
  );
}
