import { describe, expect, it } from "vitest";
import { closeCodes } from "../src/hosts/hello";
import { MatchTable, type SeatedSocket } from "../src/hosts/table";
import { Client } from "../src/net/client";
import { ballArena } from "./ball-arena";

/** A table and sockets that behave as Cloudflare's do: once closed, they throw at whoever sends. */
const lay = () => {
  let now = 0;
  const table = new MatchTable(
    ballArena,
    {},
    (numbers) => numbers.map((_, index) => index + 1),
    now,
  );
  const come = (name: string) => {
    const client = new Client(ballArena, name.length);
    const closed: number[] = [];
    const guest: SeatedSocket = table.accept(
      {
        congested: () => false,
        close: (code) => closed.push(code),
        send: (bytes) => {
          if (closed.length > 0) throw new TypeError("It is closed.");
          client.receive(bytes, now);
        },
      },
      now,
    );
    const seat = name.padEnd(22, "-");
    const greet = (before?: string) =>
      guest.receive(JSON.stringify({ seat, before, name }), now);
    client.connect({
      ordered: true,
      congested: () => false,
      send: (bytes) => guest.receive(bytes, now),
    });
    return { client, closed, guest, seat, greet };
  };
  const play = (seconds: number, clients: readonly Client[]) => {
    for (let frame = 0; frame < seconds * 60; frame += 1) {
      now += 1000 / 60;
      for (const client of clients) client.frame(now);
      table.advance(now);
    }
  };
  return { table, come, play, now: () => now };
};

describe("somebody who doesn't behave", () => {
  it("is shown out without the others noticing, and finds their seat again", () => {
    const { table, come, play, now } = lay();
    const ana = come("Ana");
    const bor = come("Borut");
    ana.greet();
    bor.greet();
    play(1, [ana.client, bor.client]);
    for (let index = 0; index < 1_000; index += 1)
      bor.guest.receive(new Uint8Array(9), now());
    expect(bor.closed).toEqual([closeCodes.misbehaved]);
    const { tick } = table.authority.match.world;
    play(1, [ana.client]);
    expect(table.authority.match.world.tick).toBeGreaterThan(tick + 55);
    expect(ana.closed).toEqual([]);

    const again = come("Borut");
    again.greet();
    play(1, [ana.client, again.client]);
    expect(again.client.me).toBe(bor.client.me);
  });

  it("cannot crowd the door for whoever comes to play", () => {
    const { come, play } = lay();
    const crowd = Array.from({ length: 500 }, (_, index) => come(`${index}`));
    const ana = come("Ana");
    ana.greet();
    play(1, [ana.client]);
    expect(ana.client.status.phase).toBe("playing");
    expect(
      crowd.filter(({ closed }) => closed.length === 0).length,
    ).toBeLessThan(65);
  });
});

it("gives whoever closed their page their seat again in a new one, but nobody who still sits there", () => {
  const { come, play, now } = lay();
  const ana = come("Ana");
  const bor = come("Borut");
  ana.greet();
  bor.greet();
  play(1, [ana.client, bor.client]);
  const second = come("Second tab");
  second.greet(ana.seat);
  play(1, [ana.client, bor.client, second.client]);
  expect(ana.closed).toEqual([]);
  expect(second.client.me).not.toBe(ana.client.me);

  bor.guest.closed(now());
  const back = come("Borut again");
  back.greet(bor.seat);
  play(1, [ana.client, back.client]);
  expect(back.client.me).toBe(bor.client.me);
});
