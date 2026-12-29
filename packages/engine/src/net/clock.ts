/** Recent samples, each forgotten after a while, and how bad they get. */
export class RecentSamples {
  private readonly samples: { at: number; value: number }[] = [];
  /** Their values from the least to the most. */
  private readonly sorted: number[] = [];

  constructor(private readonly forgetAfterMs: number) {}

  add(value: number, now: number): void {
    const { samples, sorted } = this;
    while (samples.length > 0 && now - samples[0].at > this.forgetAfterMs)
      sorted.splice(this.placeOf(samples.shift()!.value), 1);
    samples.push({ at: now, value });
    sorted.splice(this.placeOf(value), 0, value);
  }

  /** Where a value stands among the sorted, or would. */
  private placeOf(value: number): number {
    let low = 0;
    let high = this.sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.sorted[middle] < value) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  get mean(): number {
    const sum = this.samples.reduce((total, { value }) => total + value, 0);
    return this.samples.length === 0 ? 0 : sum / this.samples.length;
  }

  /** The value a share of the samples stay within; 1 is the worst. */
  within(share: number): number | null {
    const { length } = this.sorted;
    if (length === 0) return null;
    return this.sorted[Math.min(length - 1, Math.floor(share * length))];
  }
}

/** The least of recent values, each forgotten after a while. */
class RecentLeast {
  /** Growing values, each later than the one before: whatever a later and smaller one outlives is gone. */
  private readonly kept: { at: number; value: number }[] = [];

  constructor(private readonly forgetAfterMs: number) {}

  add(value: number, now: number): void {
    const { kept } = this;
    while (kept.length > 0 && kept[kept.length - 1].value >= value) kept.pop();
    kept.push({ at: now, value });
    while (now - kept[0].at > this.forgetAfterMs) kept.shift();
  }

  get value(): number | null {
    return this.kept.length === 0 ? null : this.kept[0].value;
  }
}

/** Answers later than the quickest by this much more, each time, halve the pace, then more. */
const EASE_EVERY_MS = 150;
const SLOWEST = 4;

/**
 * How many times longer to wait between messages on a line whose answers come
 * this much later than the quickest. A message bundles what it waited for, so
 * fewer of them take less of a line that has little left.
 */
export const easeOff = (delayedMs: number): number =>
  Math.min(SLOWEST, 1 + Math.floor(Math.max(0, delayedMs) / EASE_EVERY_MS));

/** What is under way on a line, and how long there and back takes at best. */
export class Flight {
  private readonly sent: { mark: number; at: number }[] = [];
  private readonly trips = new RecentLeast(30_000);

  /** Something was sent; `mark` grows with each. */
  sends(mark: number, now: number): void {
    this.sent.push({ mark, at: now });
  }

  /** The other side has everything up to `mark`. */
  arrived(mark: number, now: number): void {
    while (this.sent.length > 0 && this.sent[0].mark <= mark) {
      const { mark: sent, at } = this.sent.shift()!;
      if (sent === mark) this.trips.add(now - at, now);
    }
  }

  get empty(): boolean {
    return this.sent.length === 0;
  }

  /** The quickest there and back lately, or null before the first. */
  get quickestMs(): number | null {
    return this.trips.value;
  }

  /** How long the oldest thing still under way has been so. */
  waitedMs(now: number): number {
    return this.sent.length === 0 ? 0 : now - this.sent[0].at;
  }
}

/** Steps away at which a clock would run at twice its speed, had it no limit. */
const HURRY_STEPS = 40;
/** The share of its speed a clock loses at the most while it waits for one that stood. */
const NEARLY_STANDS = 0.9;
/** The share of its speed it gains or loses at least, while it is not there. */
const LEAST = 0.02;

/**
 * A clock counting steps that follows a target without ever jumping or
 * running backwards: it runs a little faster or slower until it is there.
 */
export class GentleClock {
  private at: number | null = null;
  private lastNow = 0;

  constructor(
    private readonly stepMs: number,
    /** The largest share of its speed it gains or loses. */
    private readonly most: { faster: number; slower: number },
    /** Further away than this many steps it gives up being gentle, and jumps there: on, or back. */
    private readonly jumps: { on: number; back: number },
  ) {}

  get steps(): number | null {
    return this.at;
  }

  /** Stands where it is, or at a step given, as if the time until now had not passed. */
  rest(now: number, at = this.at): void {
    this.lastNow = now;
    this.at = at;
  }

  /** `waits` once the target itself is known to have stood, and gentleness would only keep them apart. */
  follow(target: number, now: number, waits = false): number {
    const passed = Math.max(0, now - this.lastNow) / this.stepMs;
    this.lastNow = now;
    if (
      this.at === null ||
      target - this.at - passed > this.jumps.on ||
      this.at + passed - target > this.jumps.back
    )
      return (this.at = target);
    const behind = target - (this.at + passed);
    // The further away, the more it hurries, so small changes stay unseen.
    const hurry = behind / HURRY_STEPS;
    const slower = waits ? NEARLY_STANDS : this.most.slower;
    this.at += Math.max(
      passed * (1 + Math.max(-slower, Math.min(hurry, -LEAST))),
      Math.min(
        passed * (1 + Math.min(this.most.faster, Math.max(hurry, LEAST))),
        passed + behind,
      ),
    );
    return this.at;
  }
}
