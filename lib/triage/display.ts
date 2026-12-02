import type { Fixability, SeenBefore } from "../board/types";

/** Wording shared by the board, the server and postmortems. Safe to import in the browser. */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12 Nov", in UTC so the server and browser agree. */
export function shortDate(t: number) {
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "12 Nov 2026, 14:05 UTC". */
export function stamp(t: number) {
  const d = new Date(t);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${shortDate(t)} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** "2h 40m", "3d 4h", "12m". */
export function duration(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** "Seen before: fixed 12 Nov in" … thread title … "(PR #12). Came back 1 time since." */
export function seenText(s: SeenBefore): { lead: string; tail: string } {
  const lead = `Seen before: ${s.fixed ? "fixed" : "worked on"} ${shortDate(s.at)} in`;
  const back = s.comebacks ? ` Came back ${s.comebacks === 1 ? "1 time" : `${s.comebacks} times`} since.` : "";
  return { lead, tail: back };
}

export const FIXABILITY_TEXT: Record<Fixability["label"], string> = {
  likely: "Likely fixable",
  look: "Needs a look",
  "not-code": "Probably not code",
};

/** The chip's tooltip: the score, then each reason with its sign. */
export function fixabilityTip(f: Fixability) {
  return [`Fixability ${f.score} of 100`, ...f.reasons.map((r) => `${r.delta > 0 ? "+" : "−"}${Math.abs(r.delta)}  ${r.text}`)].join("\n");
}
