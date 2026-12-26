/** How long moves go unanswered before a line counts as slow, and before it is well again. */
const SLOW_MS = 500;
const WELL_MS = 380;
/** Weighs about the last second and a half, so one late packet says nothing. */
const MEMORY_MS = 1500;
/** What was waited for meanwhile waited for the page as well. */
const HITCH_MS = 100;
/** Once said, it stays a while: a sign that flickers is worse than none. */
const STAYS_MS = 4000;

/** Tells whether a player's line is too slow to play well, from how long their moves go unanswered. */
export class LineWatch {
  slow = false;
  private unansweredMs = 0;
  private lastAt: number | null = null;
  private changedAt = Number.NEGATIVE_INFINITY;

  /**
   * Called once per frame. A page that struggles to draw cannot tell its line
   * from itself, unless the line is known to be full.
   */
  look(
    now: number,
    {
      unansweredMs,
      isFull,
      struggles,
    }: { unansweredMs: number; isFull: boolean; struggles: boolean },
  ): void {
    const elapsed = now - (this.lastAt ?? now);
    this.lastAt = now;
    if (struggles) this.unansweredMs = 0;
    else if (elapsed <= HITCH_MS)
      this.unansweredMs +=
        (unansweredMs - this.unansweredMs) *
        (1 - Math.exp(-elapsed / MEMORY_MS));
    const slow = isFull || this.unansweredMs > (this.slow ? WELL_MS : SLOW_MS);
    if (slow === this.slow || (this.slow && now - this.changedAt < STAYS_MS))
      return;
    this.slow = slow;
    this.changedAt = now;
  }
}
