/** Recent samples, each forgotten after a while, and how bad they get. */
export class RecentSamples {
  private readonly samples: { at: number; value: number }[] = [];
  private sorted: readonly number[] | null = null;

  constructor(private readonly forgetAfterMs: number) {}

  add(value: number, now: number): void {
    const { samples } = this;
    while (samples.length > 0 && now - samples[0].at > this.forgetAfterMs)
      samples.shift();
    samples.push({ at: now, value });
    this.sorted = null;
  }

  /** The value a share of the samples stay within; 1 is the worst. */
  within(share: number): number | null {
    this.sorted ??= this.samples
      .map(({ value }) => value)
      .sort((one, other) => one - other);
    const { length } = this.sorted;
    if (length === 0) return null;
    return this.sorted[Math.min(length - 1, Math.floor(share * length))];
  }
}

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
    /** Further away than this many steps it gives up being gentle. */
    private readonly jumpBeyond: number,
  ) {}

  get steps(): number | null {
    return this.at;
  }

  follow(target: number, now: number): number {
    const passed = Math.max(0, now - this.lastNow) / this.stepMs;
    this.lastNow = now;
    if (
      this.at === null ||
      Math.abs(target - this.at - passed) > this.jumpBeyond
    )
      return (this.at = target);
    const behind = target - (this.at + passed);
    this.at += Math.max(
      passed * (1 - this.most.slower),
      Math.min(passed * (1 + this.most.faster), passed + behind),
    );
    return this.at;
  }
}
