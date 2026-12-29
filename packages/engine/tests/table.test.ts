import { describe, expect, it } from "vitest";
import type { Game } from "../src/game";
import { closeCodes } from "../src/hosts/hello";
import { MatchTable, type SeatedSocket } from "../src/hosts/table";
import { Client } from "../src/net/client";
import { ballArena } from "./ball-arena";

const keyOf = (name: string) => name.padEnd(22, "-");

/** A table and sockets that behave as Cloudflare's do: once closed, they throw at whoever sends. */
const lay = (game: Game = ballArena) => {
  let now = 0;
  const open = (saved?: string) =>
    new MatchTable(
      game,
      { saved },
      (numbers) => numbers.map((_, index) => index + 1),
      now,
    );
  let table = open();
  /** A page in a tab of its own, which reaches the table as long as its line passes on what is said. */
  const come = (
    tab: string,
    passes: () => boolean = () => true,
    client = new Client(game, tab.length),
  ) => {
    const closed: number[] = [];
    const guest: SeatedSocket = table.accept(
      {
        congested: () => false,
        close: (code) => closed.push(code),
        send: (bytes) => {
          if (closed.length > 0) throw new TypeError("It is closed.");
          if (passes()) client.receive(bytes, now);
        },
      },
      now,
    );
    const greet = (more: { browser?: string; again?: true } = {}) => {
      const hello = JSON.stringify({ seat: keyOf(tab), name: tab, ...more });
      if (passes()) guest.receive(hello, now);
    };
    client.connect({
      ordered: true,
      congested: () => false,
      send: (bytes) => void (passes() && guest.receive(bytes, now)),
    });
    return { client, closed, guest, greet };
  };
  const play = (seconds: number, clients: readonly Client[]) => {
    for (let frame = 0; frame < seconds * 60; frame += 1) {
      now += 1000 / 60;
      for (const client of clients) client.frame(now);
      table.advance(now);
    }
  };
  return {
    come,
    play,
    now: () => now,
    get table() {
      return table;
    },
    /** The machine is gone, and another goes on from what was saved. */
    replace: (saved: string) => void (table = open(saved)),
  };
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
  const browser = keyOf("Borut's browser");

  /** A table for two, both of whom play. */
  const full = () => {
    const at = lay({ ...ballArena, players: 2 });
    const ana = at.come("Ana");
    const bor = at.come("Borut");
    ana.greet({ browser: keyOf("Ana's browser") });
    bor.greet({ browser });
    at.play(0.5, [ana.client, bor.client]);
    return { at, ana, bor };
  };

  it("has their seat back, also when the old page's goodbye comes only after them", () => {
    const { at, ana, bor } = full();
    const back = at.come("New tab");
    back.greet({ browser });
    at.play(0.5, [ana.client, back.client]);
    expect(back.client.status.phase).toBe("joining");
    expect(back.closed).toEqual([]);
    bor.guest.closed(at.now());
    at.play(0.5, [ana.client, back.client]);
    expect(back.client.me).toBe(bor.client.me);
  });

  it("has it back when the old page falls silent without a goodbye", () => {
    const { at, ana, bor } = full();
    const back = at.come("New tab");
    back.greet({ browser });
    at.play(4, [ana.client, back.client]);
    expect(back.client.me).toBe(bor.client.me);
    expect(bor.closed).toEqual([closeCodes.moved]);
  });

  it("has it back whichever message was the last to pass, also from a machine that goes on from before", () => {
    const { at, ana, bor } = full();
    const seat = bor.client.me;
    bor.guest.closed(at.now());
    const before = at.table.save();
    for (const isReplaced of [false, true])
      for (let messages = 0; messages <= 4; messages += 1) {
        let left = messages;
        const lost = at.come(`Tab ${messages}`, () => (left -= 1) >= 0);
        lost.greet({ browser });
        at.play(0.1, [ana.client, lost.client]);
        lost.guest.closed(at.now());
        if (isReplaced) at.replace(before);
        const last = at.come("Last tab");
        last.greet({ browser });
        at.play(0.1, [last.client]);
        expect(last.closed).toEqual([]);
        expect(last.client.me).toBe(seat);
        last.guest.closed(at.now());
      }
  });

  it("is not pushed out by the page that was left behind, which is no other player either", () => {
    const { at, ana, bor } = full();
    bor.guest.closed(at.now());
    ana.guest.closed(at.now());
    const back = at.come("New tab");
    back.greet({ browser });
    at.play(0.5, [back.client]);
    const old = at.come("Borut");
    old.greet({ browser, again: true });
    at.play(4, [back.client, old.client]);
    expect(back.closed).toEqual([]);
    expect(old.closed).toEqual([closeCodes.moved]);
  });

  it("plays as somebody else in a second tab, if a seat is free, and keeps that one too", () => {
    const at = lay();
    const first = at.come("First tab");
    first.greet({ browser });
    at.play(0.5, [first.client]);
    const second = at.come("Second tab");
    second.greet({ browser });
    at.play(4, [first.client, second.client]);
    expect(first.closed).toEqual([]);
    expect(second.client.me).not.toBe(first.client.me);

    second.guest.closed(at.now());
    const reloaded = at.come("Second tab");
    reloaded.greet({ browser });
    at.play(0.5, [first.client, reloaded.client]);
    expect(reloaded.client.me).toBe(second.client.me);
  });

  it("is told that it is full when somebody still plays there and no other seat is free", () => {
    const { at, ana, bor } = full();
    const second = at.come("Second tab");
    second.greet({ browser });
    at.play(4, [ana.client, bor.client, second.client]);
    expect(bor.closed).toEqual([]);
    expect(second.closed).toEqual([closeCodes.full]);
  });
});

it("lets everybody play again at once after all of them had no line for a while", () => {
  const { come, play, now } = lay();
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
  names.forEach((name, index) =>
    come(name, undefined, pages[index]).greet({ again: true }),
  );
  play(3, pages);
  for (const { report } of pages) expect(report.aheadSteps).toBeLessThan(20);
});
