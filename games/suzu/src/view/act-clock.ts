/**
 * How old a ringer's act is in the picture. Between two steps an act shows
 * already while its stopwatch still runs from the act before, until it starts
 * over; for so long the new act is at its very beginning.
 */
export class ActClock {
  private stale = false;

  constructor(
    private act: string,
    private last: number,
  ) {}

  read(act: string, clock: number): number {
    if (act !== this.act) this.stale = clock >= this.last;
    else if (clock < this.last) this.stale = false;
    this.act = act;
    this.last = clock;
    return this.stale ? 0 : clock;
  }
}
