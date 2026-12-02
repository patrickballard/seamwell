import { RATE_WINDOW_MS } from "../notify-types";

/**
 * At most one message per key in a window, so a flapping board doesn't spam the channel. The
 * record can be saved and loaded, so a server restart doesn't send everything again.
 */
export class RateLimiter {
  private sent: Map<string, number>;

  constructor(
    private windowMs = RATE_WINDOW_MS,
    initial: Record<string, number> = {},
  ) {
    this.sent = new Map(Object.entries(initial));
  }

  /** Whether a message for this key may go now. Doesn't record anything. */
  ready(key: string, now: number): boolean {
    const last = this.sent.get(key);
    return last === undefined || now - last >= this.windowMs || now < last;
  }

  /** Records a send. */
  mark(key: string, now: number) {
    this.sent.set(key, now);
  }

  /** `ready`, and if so, `mark`. */
  take(key: string, now: number): boolean {
    if (!this.ready(key, now)) return false;
    this.mark(key, now);
    return true;
  }

  /** Drops keys outside the window, keeping the saved record small. */
  prune(now: number) {
    for (const [k, t] of this.sent) if (now - t >= this.windowMs) this.sent.delete(k);
  }

  toJSON(): Record<string, number> {
    return Object.fromEntries(this.sent);
  }
}
