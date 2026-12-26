/** Lets a page send so much and no more, with some to spare for a burst; in whatever is counted. */
export class Allowance {
  private left: number;
  private lastAt: number;

  constructor(
    private readonly aSecond: number,
    private readonly atOnce: number,
    now: number,
  ) {
    this.left = atOnce;
    this.lastAt = now;
  }

  /** Takes from it. Returns false when that was more than is left. */
  take(now: number, amount = 1): boolean {
    this.left =
      Math.min(
        this.atOnce,
        this.left + ((now - this.lastAt) * this.aSecond) / 1000,
      ) - amount;
    this.lastAt = now;
    return this.left >= 0;
  }
}
