import { expect, it } from "vitest";
import { LineWatch } from "../src/line-watch";

/** Looks sixty times a second for some seconds and says how often the sign changed. */
const live = (
  watch: LineWatch,
  from: number,
  seconds: number,
  ahead: (now: number) => number,
) => {
  let changes = 0;
  for (let now = from; now < from + seconds * 1000; now += 1000 / 60) {
    const before = watch.slow;
    watch.look(now, { aheadSteps: ahead(now), poor: false });
    if (watch.slow !== before) changes += 1;
  }
  return changes;
};

it("calls a line slow when answers stay away, not for one late packet, and never flickers", () => {
  const watch = new LineWatch();
  // A steady far line, with one answer in a while a second late.
  live(watch, 0, 10, (now) => (now % 5000 < 200 ? 60 : 15));
  expect(watch.slow).toBe(false);
  expect(live(watch, 10_000, 10, (now) => 40 + 15 * Math.sin(now / 90))).toBe(
    1,
  );
  expect(watch.slow).toBe(true);
  expect(live(watch, 20_000, 10, () => 15)).toBe(1);
  expect(watch.slow).toBe(false);
});

it("does not blame the line where the page itself hardly draws", () => {
  const watch = new LineWatch();
  for (let now = 0; now < 20_000; now += 250)
    watch.look(now, { aheadSteps: 50, poor: false });
  expect(watch.slow).toBe(false);
});
