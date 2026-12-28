/** What the host of a match hears when it did not keep up with its clock. */
export interface Late {
  readonly tick: number;
  /** The longest a step waited past its time, and how long they waited on average. */
  readonly longestMs: number;
  readonly usualMs: number;
  /** Time the match never had, because more was due than it takes at once. */
  readonly lostMs: number;
  /** How many of each prefab there were. */
  readonly entities: Readonly<Record<string, number>>;
}

const LOOKS_EVERY_MS = 10_000;
/** A single wait of this much is seen by everybody. */
const LONG_MS = 150;
/** Waiting this much all the time, a match has no room left for more. */
const USUALLY_LATE_MS = 50;

/** Notes how late the steps of a match are taken, and says so when it is too much. */
export class Punctuality {
  private since: number | null = null;
  private longestMs = 0;
  private sumMs = 0;
  private looks = 0;
  private lostMs = 0;

  /** Steps are taken now, the first of them so late. Returns what to tell, at most every ten seconds. */
  look(
    now: number,
    lateMs: number,
    lostMs: number,
  ): Omit<Late, "tick" | "entities"> | null {
    this.since ??= now;
    this.longestMs = Math.max(this.longestMs, lateMs);
    this.sumMs += lateMs;
    this.looks += 1;
    this.lostMs += lostMs;
    if (now - this.since < LOOKS_EVERY_MS) return null;
    const { longestMs, lostMs: lost } = this;
    const usualMs = this.sumMs / this.looks;
    this.since = now;
    this.longestMs = this.sumMs = this.looks = this.lostMs = 0;
    if (longestMs < LONG_MS && usualMs < USUALLY_LATE_MS) return null;
    return {
      longestMs: Math.round(longestMs),
      usualMs: Math.round(usualMs),
      lostMs: Math.round(lost),
    };
  }
}
