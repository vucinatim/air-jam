import { expect, it } from "vitest";
import { LineWatch } from "../src/net/line-watch";

/** Looks sixty times a second for some seconds and says how often the sign changed. */
const live = (
  watch: LineWatch,
  from: number,
  seconds: number,
  unanswered: (now: number) => number,
) => {
  let changes = 0;
  for (let now = from; now < from + seconds * 1000; now += 1000 / 60) {
    const before = watch.slow;
    watch.look(now, {
      unansweredMs: unanswered(now),
      isFull: false,
      struggles: false,
    });
    if (watch.slow !== before) changes += 1;
  }
  return changes;
};

it("calls a line slow when answers stay away, not for one late packet, and never flickers", () => {
  const watch = new LineWatch();
  // A steady far line, with one answer in a while a second late.
  live(watch, 0, 10, (now) => (now % 5000 < 200 ? 1000 : 250));
  expect(watch.slow).toBe(false);
  const swaying = (now: number) => 670 + 250 * Math.sin(now / 90);
  expect(live(watch, 10_000, 10, swaying)).toBe(1);
  expect(watch.slow).toBe(true);
  expect(live(watch, 20_000, 10, () => 250)).toBe(1);
  expect(watch.slow).toBe(false);
});

it("does not blame the line where the page itself hardly draws", () => {
  const watch = new LineWatch();
  const drawHardly = (from: number) => {
    for (let now = from; now < from + 10_000; now += 250)
      watch.look(now, { unansweredMs: 830, isFull: false, struggles: true });
  };
  drawHardly(0);
  expect(watch.slow).toBe(false);
  // What it said while it drew well is taken back once it cannot tell any more.
  live(watch, 10_000, 5, () => 830);
  expect(watch.slow).toBe(true);
  drawHardly(15_000);
  expect(watch.slow).toBe(false);
});
