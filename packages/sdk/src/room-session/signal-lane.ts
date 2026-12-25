/** The part of a second's rate that may leave at once; the rest is the steady pace, so no second carries more than the rate. */
const BURST_SHARE = 1 / 4;

/**
 * A host's signals on their way to the room, kept within the rate at which the
 * room takes a host's text frames. A signal leaves at once while there is
 * room. When there is not, it waits its turn, and one identical to a signal
 * already waiting for the same phone joins that one: a phone tapped into a
 * constant buzz feels fewer of them, and a different message still arrives.
 */
export class SignalLane {
  /** Each waiting frame's text; a set, so an identical one keeps its earlier place. */
  private readonly waiting = new Set<string>();
  private allowance: number;
  private countedAt: number;

  constructor(
    private perSecond: number,
    now: number,
  ) {
    this.allowance = perSecond * BURST_SHARE;
    this.countedAt = now;
  }

  /** Starts over for a new link, whose rate starts over too. */
  reset(perSecond: number, now: number): void {
    this.waiting.clear();
    this.perSecond = perSecond;
    this.allowance = perSecond * BURST_SHARE;
    this.countedAt = now;
  }

  add(text: string): void {
    this.waiting.add(text);
    // One older than a second's worth would arrive too late to mean anything.
    if (this.waiting.size > this.perSecond)
      this.waiting.delete(this.waiting.values().next().value as string);
  }

  /** Another text frame left on the same lane. */
  spend(now: number): void {
    this.earn(now);
    this.allowance -= 1;
  }

  /** The next signal to send now, or null when none waits or none may leave yet. */
  take(now: number): string | null {
    this.earn(now);
    const next = this.waiting.values().next();
    if (next.done || this.allowance < 1) return null;
    this.waiting.delete(next.value);
    this.allowance -= 1;
    return next.value;
  }

  /** When the next waiting signal may leave, or null when none waits. */
  due(now: number): number | null {
    if (this.waiting.size === 0) return null;
    this.earn(now);
    return now + Math.ceil(Math.max(0, 1 - this.allowance) / this.pace);
  }

  private get pace(): number {
    return (this.perSecond * (1 - BURST_SHARE)) / 1000;
  }

  private earn(now: number): void {
    this.allowance = Math.min(
      this.perSecond * BURST_SHARE,
      this.allowance + Math.max(0, now - this.countedAt) * this.pace,
    );
    this.countedAt = now;
  }
}
