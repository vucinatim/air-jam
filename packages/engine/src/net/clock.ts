/** The worst of recent samples, forgetting each after a while. */
export class RecentWorst {
  private readonly samples: { at: number; value: number }[] = [];

  constructor(private readonly forgetAfterMs: number) {}

  add(value: number, now: number): void {
    const { samples } = this;
    while (samples.length > 0 && now - samples[0].at > this.forgetAfterMs)
      samples.shift();
    // Only a sample no later one exceeds can still become the worst.
    while (samples.length > 0 && samples[samples.length - 1].value <= value)
      samples.pop();
    samples.push({ at: now, value });
  }

  get value(): number | null {
    return this.samples[0]?.value ?? null;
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
