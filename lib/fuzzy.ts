// Shared with the browser, so no Node imports here.

/**
 * Forgiving matching for the command palette. Every word of the query has to appear in the text,
 * either as a substring or as letters in order ("nwthr" finds "New thread"). Matches at the start
 * of a word score highest, then substrings, then scattered letters. `null` means no match.
 */

const WORD_START = /[\s\-_/.:#(]/;

function tokenScore(token: string, text: string): number | null {
  const at = text.indexOf(token);
  if (at === 0) return 100 + token.length * 2;
  if (at > 0) {
    // Prefer a match at the start of any word.
    let i = at;
    let best = 60;
    while (i >= 0) {
      if (WORD_START.test(text[i - 1] ?? " ")) {
        best = 85;
        break;
      }
      i = text.indexOf(token, i + 1);
    }
    return best + token.length * 2;
  }
  // Letters in order. Runs of adjacent letters and word starts count for more; gaps cost.
  let score = 0;
  let ti = 0;
  let prev = -2;
  let first = -1;
  for (let i = 0; i < text.length && ti < token.length; i++) {
    if (text[i] !== token[ti]) continue;
    if (first < 0) first = i;
    if (i === prev + 1) score += 5;
    else if (WORD_START.test(text[i - 1] ?? " ")) score += 4;
    else score += 1;
    if (prev >= 0) score -= Math.min(3, (i - prev - 1) * 0.15);
    prev = i;
    ti++;
  }
  if (ti < token.length) return null;
  // Scattered letters are weak evidence: one- and two-letter words must be substrings, and the
  // letters must sit close together ("nwthr" in "new thread", not "pricing" across a sentence).
  if (token.length < 3) return null;
  if (prev - first + 1 > Math.max(token.length * 2.5, token.length + 6)) return null;
  return Math.max(1, score);
}

export function tokens(query: string): string[] {
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean);
}

/** Score one string against a query. Higher is better; `null` is no match. An empty query matches everything with 0. */
export function fuzzyScore(query: string, text: string): number | null {
  const ts = tokens(query);
  if (!ts.length) return 0;
  const t = text.toLowerCase();
  let total = 0;
  for (const tok of ts) {
    const s = tokenScore(tok, t);
    if (s === null) return null;
    total += s;
  }
  // Among equal matches, the shorter text is the closer one.
  return total - Math.min(10, t.length / 20);
}

/**
 * Best score across an item's fields. The first field is its name; the rest (aliases, branch,
 * repo) count a little less. Each query word may be found in a different field.
 */
export function scoreFields(query: string, fields: (string | undefined)[]): number | null {
  const ts = tokens(query);
  if (!ts.length) return 0;
  const present = fields.filter((f): f is string => !!f);
  // The whole query against one field first, which rewards keeping the words together.
  let best: number | null = null;
  present.forEach((f, i) => {
    const s = fuzzyScore(query, f);
    if (s !== null) best = Math.max(best ?? -Infinity, i === 0 ? s : s * 0.8);
  });
  if (best !== null) return best;
  // Otherwise each word may come from a different field.
  let total = 0;
  for (const tok of ts) {
    let b: number | null = null;
    present.forEach((f, i) => {
      const s = tokenScore(tok, f.toLowerCase());
      if (s !== null) b = Math.max(b ?? -Infinity, i === 0 ? s : s * 0.8);
    });
    if (b === null) return null;
    total += b;
  }
  return total * 0.9;
}

/** Sorts items by score, dropping non-matches. Stable for ties, so callers' own order (recent first) is kept. */
export function rank<T>(query: string, items: T[], fields: (t: T) => (string | undefined)[], boost: (t: T) => number = () => 0): T[] {
  return items
    .map((item, i) => ({ item, i, s: scoreFields(query, fields(item)) }))
    .filter((x): x is { item: T; i: number; s: number } => x.s !== null)
    .map((x) => ({ ...x, s: x.s + boost(x.item) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}
