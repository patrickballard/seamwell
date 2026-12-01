// Pure parsing of `git diff` output into files and numbered lines. No Node or DOM APIs,
// so the browser (DiffView) and the tests share it.

export type LineKind = "hunk" | "add" | "del" | "ctx" | "meta";

export interface PatchLine {
  kind: LineKind;
  /** The raw line, including its +/-/space prefix. */
  raw: string;
  /** Line number in the old file (deleted and context lines). */
  oldLine?: number;
  /** Line number in the new file (added and context lines). */
  newLine?: number;
}

export interface PatchFile {
  path: string;
  /** Set when the file was renamed or deleted and the old path differs. */
  oldPath?: string;
  status: "added" | "deleted" | "modified" | "renamed";
  lines: PatchLine[];
}

/** Where a comment on a line points: added and context lines use the new file, deleted lines the old one. */
export interface Anchor {
  side: "new" | "old";
  line: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripPrefix(p: string, prefix: "a/" | "b/"): string | undefined {
  if (p === "/dev/null") return undefined;
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.startsWith(prefix) ? p.slice(2) : p;
}

function parseFile(chunk: string): PatchFile {
  const lines = chunk.split("\n");
  const header = lines[0];
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let status: PatchFile["status"] = "modified";
  const out: PatchLine[] = [];

  let i = 1;
  // Extended header: everything before the first hunk.
  for (; i < lines.length && !lines[i].startsWith("@@"); i++) {
    const l = lines[i];
    if (l.startsWith("--- ")) oldPath = stripPrefix(l.slice(4).replace(/\t.*$/, ""), "a/");
    else if (l.startsWith("+++ ")) newPath = stripPrefix(l.slice(4).replace(/\t.*$/, ""), "b/");
    else if (l.startsWith("new file mode")) status = "added";
    else if (l.startsWith("deleted file mode")) status = "deleted";
    else if (l.startsWith("rename from ")) {
      oldPath = l.slice(12);
      status = "renamed";
    } else if (l.startsWith("rename to ")) newPath = l.slice(10);
    else if (l && !/^(index |similarity index |dissimilarity index |copy from |copy to )/.test(l)) {
      // Worth showing: "Binary files a/x and b/x differ", "old mode 100644", "new mode 100755".
      out.push({ kind: "meta", raw: l });
    }
  }

  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    const h = HUNK.exec(l);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[3]);
      oldLeft = h[2] === undefined ? 1 : Number(h[2]);
      newLeft = h[4] === undefined ? 1 : Number(h[4]);
      out.push({ kind: "hunk", raw: l });
      continue;
    }
    if (l.startsWith("\\")) {
      out.push({ kind: "meta", raw: l });
      continue;
    }
    if (oldLeft <= 0 && newLeft <= 0) {
      // Past the end of the hunk: only the trailing newline of the patch, or stray text.
      if (l) out.push({ kind: "meta", raw: l });
      continue;
    }
    const c = l[0];
    if (c === "+") {
      out.push({ kind: "add", raw: l, newLine: newNo++ });
      newLeft--;
    } else if (c === "-") {
      out.push({ kind: "del", raw: l, oldLine: oldNo++ });
      oldLeft--;
    } else {
      // A context line. Some tools strip the single space from blank context lines.
      out.push({ kind: "ctx", raw: l || " ", oldLine: oldNo++, newLine: newNo++ });
      oldLeft--;
      newLeft--;
    }
  }

  if (!newPath && !oldPath) {
    // No ---/+++ lines (binary or mode-only change): fall back to the `diff --git a/x b/x` header.
    const m = header.match(/^"?a\/(.+?)"? "?b\/(.+?)"?$/);
    oldPath = m?.[1];
    newPath = m?.[2] ?? header;
  }
  const path = newPath ?? oldPath ?? header;
  if (!newPath) status = "deleted";
  else if (!oldPath && status === "modified") status = "added";
  else if (oldPath && newPath && oldPath !== newPath) status = "renamed";
  return { path, oldPath: oldPath && oldPath !== path ? oldPath : undefined, status, lines: out };
}

/** Split `git diff` output into files with old/new line numbers tracked through every hunk. */
export function parsePatch(patch: string): PatchFile[] {
  if (!patch.trim()) return [];
  return patch
    .split(/^diff --git /m)
    .filter((c) => c.trim())
    .map(parseFile);
}

export function anchorOf(line: PatchLine): Anchor | null {
  if (line.kind === "del" && line.oldLine !== undefined) return { side: "old", line: line.oldLine };
  if ((line.kind === "add" || line.kind === "ctx") && line.newLine !== undefined) return { side: "new", line: line.newLine };
  return null;
}
