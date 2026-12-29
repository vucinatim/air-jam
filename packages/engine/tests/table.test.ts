import { describe, expect, it } from "vitest";
import type { Game } from "../src/game";
import { closeCodes } from "../src/hosts/hello";
import { MatchTable, type SeatedSocket } from "../src/hosts/table";
import { Client } from "../src/net/client";
import { ballArena } from "./ball-arena";

/** A table and sockets that behave as Cloudflare's do: once closed, they throw at whoever sends. */
const lay = (game: Game = ballArena) => {
  let now = 0;
  const table = new MatchTable(
    game,
    {},
    (numbers) => numbers.map((_, index) => index + 1),
    now,
  );
  const come = (name: string) => {
    const client = new Client(game, name.length);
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

describe("whoever closed their page and opens the link again", () => {
  /** A table for two, both of whom play. */
  const full = () => {
    const { come, play, now } = lay({ ...ballArena, players: 2 });
    const ana = come("Ana");
    const bor = come("Borut");
    ana.greet();
    bor.greet();
    play(1, [ana.client, bor.client]);
    return { come, play, now, ana, bor };
  };

  it("has their seat back, also when the old page's goodbye comes only after them", () => {
    const { come, play, now, ana, bor } = full();
    const back = come("Borut again");
    back.greet(bor.seat);
    play(0.5, [ana.client, back.client]);
    expect(back.client.status.phase).toBe("joining");
    expect(back.closed).toEqual([]);
    bor.guest.closed(now());
    play(0.5, [ana.client, back.client]);
    expect(back.client.me).toBe(bor.client.me);
  });

  it("has it back also when the new page's line breaks before it heard that it sits", () => {
    const { come, play, now, ana, bor } = full();
    const cut = come("Cut off");
    cut.greet(bor.seat);
    bor.guest.closed(now());
    // The seat is theirs at the table, and nothing of that reaches the browser.
    play(1 / 60, [ana.client]);
    cut.guest.closed(now());
    const back = come("Borut again");
    back.greet(bor.seat);
    play(0.5, [ana.client, back.client]);
    expect(back.client.me).toBe(bor.client.me);

    // The page that was closed first is no way to push them out.
    const old = come("Borut");
    old.greet();
    play(4, [ana.client, back.client, old.client]);
    expect(back.closed).toEqual([]);
    expect(old.closed).toEqual([closeCodes.full]);
  });

  it("has it back when the old page falls silent without a goodbye", () => {
    const { come, play, ana, bor } = full();
    const back = come("Borut again");
    back.greet(bor.seat);
    play(4, [ana.client, back.client]);
    expect(back.client.me).toBe(bor.client.me);
    expect(bor.closed).toEqual([closeCodes.moved]);
  });

  it("takes it from nobody who still plays there", () => {
    const { come, play, ana, bor } = full();
    const second = come("Second tab");
    second.greet(ana.seat);
    play(4, [ana.client, bor.client, second.client]);
    expect(ana.closed).toEqual([]);
    expect(second.closed).toEqual([closeCodes.full]);
  });
});

it("lets everybody play again at once after all of them had no line for a while", () => {
  const { table, come, play, now } = lay();
  const names = ["Ana", "Borut"];
  const first = names.map((name) => come(name));
  for (const { greet } of first) greet();
  const pages = first.map(({ client }) => client);
  play(2, pages);
  for (const { client, guest } of first) {
    client.connect(null);
    guest.closed(now());
  }
  // Nobody is there, so the match rests, while the clocks of the pages run on.
  play(9, pages);
  first.forEach(({ client }, index) => {
    const guest = table.accept(
      {
        congested: () => false,
        close: () => {},
        send: (bytes) => client.receive(bytes, now()),
      },
      now(),
    );
    const seat = first[index].seat;
    guest.receive(JSON.stringify({ seat, name: names[index] }), now());
    client.connect({
      ordered: true,
      congested: () => false,
      send: (bytes) => guest.receive(bytes, now()),
    });
  });
  play(3, pages);
  for (const { report } of pages) expect(report.aheadSteps).toBeLessThan(20);
});
