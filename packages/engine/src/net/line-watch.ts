/** How long moves go unanswered before a line counts as slow, and before it is well again. */
const SLOW_MS = 500;
const WELL_MS = 380;
/** Weighs about the last second and a half, so one late packet says nothing. */
const MEMORY_MS = 1500;
/** A page that takes longer than this for a picture is slow itself and cannot judge its line. */
const DRAWS_WITHIN_MS = 100;
/** Once said, it stays a while: a sign that flickers is worse than none. */
const STAYS_MS = 4000;

/** Tells whether a player's line is too slow to play well, from how long their moves go unanswered. */
export class LineWatch {
  slow = false;
  private unansweredMs = 0;
  private lastAt: number | null = null;
  private drewWellAt = Number.NEGATIVE_INFINITY;
  private changedAt = Number.NEGATIVE_INFINITY;

  /** Called once per frame. A line known to be full is slow, however the page draws. */
  look(now: number, unansweredMs: number, isFull: boolean): void {
    const elapsed = now - (this.lastAt ?? now);
    this.lastAt = now;
    if (elapsed <= DRAWS_WITHIN_MS) {
      this.drewWellAt = now;
      this.unansweredMs +=
        (unansweredMs - this.unansweredMs) *
        (1 - Math.exp(-elapsed / MEMORY_MS));
    }
    const canJudge = now - this.drewWellAt < STAYS_MS;
    const slow =
      isFull ||
      (canJudge && this.unansweredMs > (this.slow ? WELL_MS : SLOW_MS));
    if (slow === this.slow || (this.slow && now - this.changedAt < STAYS_MS))
      return;
    this.slow = slow;
    this.changedAt = now;
  }
}
