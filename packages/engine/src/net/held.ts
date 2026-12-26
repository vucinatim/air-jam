/** The share of a second the delay moves each second, too little for anyone to see. */
const CALM = 0.03;
/** Somebody on a line slower than this does not slow whoever decides down with them. */
const MOST_HELD_MS = 250;

/**
 * A line inside one page, held back by as much as somebody else's takes. So
 * whoever's machine decides a match plays it under the same conditions.
 */
export class HeldLine {
  /** Milliseconds there and back. */
  private delayMs = 0;
  private followedAt: number | null = null;
  private readonly waiting: { at: number; deliver: () => void }[] = [];

  /** Moves the delay towards another's. It never jumps, or the world would. */
  follow(tripMs: number, now: number): void {
    const target = Math.min(MOST_HELD_MS, tripMs);
    const most = (now - (this.followedAt ?? now)) * CALM;
    this.followedAt = now;
    this.delayMs += Math.max(-most, Math.min(most, target - this.delayMs));
  }

  /** Takes a message on its way, whichever way that is. */
  hold(deliver: () => void, now: number): void {
    this.waiting.push({ at: now + this.delayMs / 2, deliver });
  }

  /** Delivers what is due, in the order it was sent. */
  advance(now: number): void {
    while (this.waiting.length > 0 && this.waiting[0].at <= now)
      this.waiting.shift()!.deliver();
  }

  msToNext(now: number): number {
    return this.waiting.length === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(0, this.waiting[0].at - now);
  }
}
