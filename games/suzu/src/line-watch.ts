import { STEPS_PER_SECOND } from "./game/tuning";

/** How long moves go unanswered before a line counts as slow, and before it is well again. */
const SLOW_MS = 500;
const WELL_MS = 380;
/** Weighs about the last second and a half, so one late packet says nothing. */
const MEMORY_MS = 1500;
/** Once said, it stays a while: a sign that flickers is worse than none. */
const STAYS_MS = 4000;

/** Tells whether a player's line is too slow to play well, from what the match has not answered yet. */
export class LineWatch {
  slow = false;
  private unansweredMs = 0;
  private lastAt: number | null = null;
  private changedAt = Number.NEGATIVE_INFINITY;

  /** `aheadSteps`: how far the player's own moves are ahead of the newest answer. */
  look(now: number, aheadSteps: number): void {
    const elapsed = Math.min(MEMORY_MS, now - (this.lastAt ?? now));
    this.lastAt = now;
    const unanswered = (aheadSteps * 1000) / STEPS_PER_SECOND;
    this.unansweredMs +=
      (unanswered - this.unansweredMs) * (1 - Math.exp(-elapsed / MEMORY_MS));
    const slow = this.unansweredMs > (this.slow ? WELL_MS : SLOW_MS);
    if (slow === this.slow || (this.slow && now - this.changedAt < STAYS_MS))
      return;
    this.slow = slow;
    this.changedAt = now;
  }
}
