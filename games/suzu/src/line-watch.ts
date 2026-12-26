import type { ClientReport } from "@air-jam/engine/net/client";
import { STEPS_PER_SECOND } from "./game/tuning";

/** How long moves go unanswered before a line counts as slow, and before it is well again. */
const SLOW_MS = 500;
const WELL_MS = 380;
/** Weighs about the last second and a half, so one late packet says nothing. */
const MEMORY_MS = 1500;
/** A page that takes longer than this for a picture is slow itself and cannot judge its line. */
const DRAWS_WITHIN_MS = 100;
/** Once said, it stays a while: a sign that flickers is worse than none. */
const STAYS_MS = 4000;

/** Tells whether a player's line is too slow to play well, from what the match has not answered yet. */
export class LineWatch {
  slow = false;
  /** So full that the player's moves do not count until it clears. */
  full = false;
  private unansweredMs = 0;
  private lastAt: number | null = null;
  private changedAt = Number.NEGATIVE_INFINITY;

  look(
    now: number,
    { aheadSteps, poor }: Pick<ClientReport, "aheadSteps" | "poor">,
  ): void {
    this.full = poor;
    const elapsed = now - (this.lastAt ?? now);
    this.lastAt = now;
    if (elapsed > DRAWS_WITHIN_MS) return;
    const unanswered = (aheadSteps * 1000) / STEPS_PER_SECOND;
    this.unansweredMs +=
      (unanswered - this.unansweredMs) * (1 - Math.exp(-elapsed / MEMORY_MS));
    const slow = poor || this.unansweredMs > (this.slow ? WELL_MS : SLOW_MS);
    if (slow === this.slow || (this.slow && now - this.changedAt < STAYS_MS))
      return;
    this.slow = slow;
    this.changedAt = now;
  }
}
