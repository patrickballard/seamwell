import fs from "node:fs";

/**
 * Reads complete lines from an append-only JSON-lines file without loading it whole. Event logs
 * hold full tool output, so they can be large; callers say where to start, how much to read and
 * which lines are worth decoding (checked on the raw bytes, before any string is made).
 */
export interface ScanOptions {
  /** Byte offset to start from. Must be the start of a line (0, or a previous `end`). */
  start?: number;
  /** Stop after reading this many bytes. */
  maxBytes?: number;
  /** Only lines starting with one of these are decoded and passed on. */
  prefixes?: string[];
  signal?: AbortSignal;
}

export interface ScanResult {
  /** Offset just past the last complete line read: where to resume next time. */
  end: number;
  bytes: number;
  /** True when it stopped early: the byte cap, the callback, or an abort. */
  stopped: boolean;
}

const CHUNK = 64 * 1024;

/** `onLine` returns `false` to stop. A final line without a newline (still being written) is left for next time. */
export function scanLines(file: string, onLine: (line: string) => boolean | void, opts: ScanOptions = {}): ScanResult {
  const start = opts.start ?? 0;
  const max = opts.maxBytes ?? Infinity;
  const prefixes = (opts.prefixes ?? []).map((p) => Buffer.from(p));
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return { end: start, bytes: 0, stopped: false };
  }
  const buf = Buffer.alloc(CHUNK);
  const longest = Math.max(0, ...prefixes.map((p) => p.length));
  let pos = start;
  let lineStart = start;
  let carry: Buffer[] = [];
  let carryLen = 0;
  // A long line that already failed the prefix test is skipped to its end rather than buffered.
  let skip = false;
  let bytes = 0;
  let stopped = false;
  const wanted = (line: Buffer) => !prefixes.length || prefixes.some((p) => line.length >= p.length && line.subarray(0, p.length).equals(p));
  try {
    outer: while (true) {
      if (opts.signal?.aborted || bytes >= max) {
        stopped = true;
        break;
      }
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, max - bytes), pos);
      if (n <= 0) break;
      bytes += n;
      let from = 0;
      for (let i = 0; i < n; i++) {
        if (buf[i] !== 0x0a) continue;
        const piece = buf.subarray(from, i);
        lineStart = pos + i + 1;
        from = i + 1;
        if (skip) {
          skip = false;
          continue;
        }
        const line = carry.length ? Buffer.concat([...carry, piece]) : piece;
        carry = [];
        carryLen = 0;
        if (line.length && wanted(line) && onLine(line.toString("utf8")) === false) {
          stopped = true;
          break outer;
        }
      }
      if (from < n && !skip) {
        carry.push(Buffer.from(buf.subarray(from, n)));
        carryLen += n - from;
        if (prefixes.length && carryLen >= longest && !wanted(Buffer.concat(carry).subarray(0, longest))) {
          skip = true;
          carry = [];
          carryLen = 0;
        }
      }
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { end: lineStart, bytes, stopped };
}
