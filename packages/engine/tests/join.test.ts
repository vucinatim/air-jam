import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeCodes } from "../src/hosts/hello";
import { joinMatch, newSeatKey } from "../src/hosts/join";
import type { LineHearer } from "../src/hosts/line";
import { MatchTable } from "../src/hosts/table";
import { defineGame } from "../src/index";
import { ByteWriter } from "../src/net/bytes";
import { writeBroken } from "../src/net/messages";

const game = defineGame({ name: "quiet", input: {}, world: [], systems: [] });

/** A page at a place whose line does as the test says. */
const comeBy = () => {
  const said: unknown[] = [];
  const hearers: LineHearer[] = [];
  const reach = (hearer: LineHearer) => {
    hearers.push(hearer);
    return Promise.resolve({
      ordered: true,
      congested: () => false,
      send: (message: string | Uint8Array) => said.push(message),
      close: () => hearer.closed(1005, ""),
    });
  };
  const seat = newSeatKey();
  const session = joinMatch(game, { reach, seat }, { name: "Ana" });
  return { session, hearers, said, seat };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("comes again into the same seat when the line breaks, whatever the way there", async () => {
  const { hearers, said, seat } = comeBy();
  await vi.advanceTimersByTimeAsync(0);
  hearers[0].closed(1006, "");
  await vi.advanceTimersByTimeAsync(300);
  const greeting = JSON.stringify({ seat, name: "Ana" });
  expect(said).toEqual([greeting, greeting]);
});

it("says that it sat there before only once somebody has answered it", async () => {
  const { session, hearers, said, seat } = comeBy();
  const table = new MatchTable(game, {}, (numbers) => numbers.fill(1), 0);
  await vi.advanceTimersByTimeAsync(0);
  const guest = table.accept(
    {
      congested: () => false,
      close: () => {},
      send: (message) => hearers[0].received(message),
    },
    0,
  );
  session.frame(performance.now());
  for (const message of said as (string | Uint8Array)[])
    guest.receive(message, 0);
  for (const now of [0, 100]) table.advance(now);
  hearers[0].closed(1006, "");
  await vi.advanceTimersByTimeAsync(300);
  expect(JSON.parse(said.at(-1) as string)).toEqual({
    seat,
    name: "Ana",
    again: true,
  });
});

it("stays away once its part is over, so it keeps no seat from anybody", async () => {
  const turnedAway = comeBy();
  const ended = comeBy();
  await vi.advanceTimersByTimeAsync(0);
  turnedAway.hearers[0].closed(closeCodes.full, "Every seat is taken.");
  const writer = new ByteWriter().start();
  writeBroken(writer, "It broke.");
  ended.hearers[0].received(writer.finish());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(turnedAway.session.status.phase).toBe("refused");
  expect(ended.session.status.phase).toBe("broken");
  expect(turnedAway.hearers).toHaveLength(1);
  expect(ended.hearers).toHaveLength(1);
});
