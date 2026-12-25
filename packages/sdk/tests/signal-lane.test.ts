import { expect, it } from "vitest";
import { SignalLane } from "../src/room-session/signal-lane";

it.each([1, 2, 3, 4, 60])(
  "sends signals at %i a second: the first at once, and no second over the rate",
  (perSecond) => {
    const lane = new SignalLane(perSecond, 0);
    const sent: number[] = [];
    for (let now = 0; now < 10_000; now += 1) {
      lane.add(`signal ${now}`);
      if (lane.take(now) !== null) sent.push(now);
    }
    expect(sent[0]).toBe(0);
    expect(sent.length).toBeGreaterThanOrEqual(perSecond * 5);
    for (const from of sent)
      expect(
        sent.filter((at) => at >= from && at < from + 1_000).length,
      ).toBeLessThanOrEqual(perSecond);
  },
);
