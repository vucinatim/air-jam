import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  command,
  component,
  defineGame,
  event,
  facts,
  int,
  Match,
  plain,
  prefab,
  replay,
  rule,
  system,
  type Entity,
  type Player,
} from "../src/index";
import { playLocally } from "../src/play";
import * as cards from "./arena";

const options = { seed: 7, secret: "ab".repeat(32) };

const Notes = facts("notes", {
  said: plain(z.array(z.string()), []),
  count: int(),
});
const Said = event("said", { lines: plain(z.array(z.string()), []) });

const Bag = component("bag", { slot: int(3) });
const BagPrefab = prefab("bag", [Bag]);

const setCount = command("set-count", {
  accepts: z.object({
    count: z.string().transform((text) => {
      if (text === "boom") throw new Error("The schema itself broke.");
      return Number(text);
    }),
  }),
  from: "anyone",
  run: ({ world, payload }) => {
    world.facts(Notes).count = payload.count;
  },
});

const notesWith = (...systems: Parameters<typeof defineGame>[0]["systems"]) =>
  defineGame({
    name: "notes",
    input: {},
    world: [Notes, Bag],
    prefabs: [BagPrefab],
    systems,
    commands: [setCount],
    events: [Said],
  });

const ana: Player = {
  id: 1,
  name: "Ana",
  connected: true,
  ready: true,
  slow: false,
  leader: true,
};

describe("what a match holds", () => {
  it("does not change with what the caller does to it afterwards", () => {
    const watch = rule("watch", ({ world }) => {
      world.facts(Notes).count += world.players[0].connected ? 1 : 10;
    });
    const match = new Match(notesWith(watch), options);
    const roster = [{ ...ana }];
    match.step({ players: roster });
    roster[0].connected = false;
    match.step({ players: roster });
    expect(match.world.facts(Notes).count).toBe(11);
    expect(
      replay(notesWith(watch), match.recording()).world.facts(Notes).count,
    ).toBe(11);
  });

  it("is plain data of its own, in the world and in an event", () => {
    const lines = ["first"];
    const speak = rule("speak", ({ world, emit }) => {
      world.facts(Notes).said = lines;
      emit(Said, { lines });
    });
    const match = new Match(notesWith(speak), options);
    const { happenings } = match.step();
    lines.push("later");
    expect(match.world.facts(Notes).said).toEqual(["first"]);
    expect(happenings[0].values).toEqual({ lines: ["first"] });
    expect(() => plain(z.date(), new Date(0))).toThrow(/plain JSON/);
  });

  it("is over with its step: code that waits breaks the match", async () => {
    const slow = rule(
      "slow",
      // @ts-expect-error a step cannot wait
      async ({ world }) => {
        await null;
        world.facts(Notes).count = 5;
      },
    );
    const match = new Match(notesWith(slow), options);
    match.step();
    expect(match.broken?.message).toMatch(/asynchronous/);
    await new Promise((resolve) => setImmediate(resolve));
    expect(match.world.facts(Notes).count).toBe(0);
  });

  it("takes back what it lent: a row of an entity that is gone reaches no other", () => {
    let kept: { slot: number } | null = null;
    let refused: unknown = null;
    const lend = rule("lend", ({ world, tick }) => {
      if (tick === 1) kept = world.spawn(BagPrefab).bag;
      if (tick === 2) world.remove(world.each(Bag)[0]);
      if (tick !== 3) return;
      world.spawn(BagPrefab);
      try {
        kept!.slot = 99;
      } catch (error) {
        refused = error;
      }
    });
    const match = new Match(notesWith(lend), options);
    for (let tick = 1; tick <= 3; tick += 1) match.step();
    expect(String(refused)).toMatch(/is gone/);
    expect(match.world.each(Bag)[0].bag.slot).toBe(3);
    expect(() => {
      match.world.facts(Notes).count = 1;
    }).toThrow(/its own step/);
  });

  it("answers for what a command's own schema does, and takes what a page sends", async () => {
    const match = new Match(notesWith(), options);
    match.step({ players: [ana] });
    const [broken] = match.step({
      commands: [{ from: 1, name: "set-count", payload: { count: "boom" } }],
    }).faults;
    expect(broken.message).toContain("The schema itself broke.");
    expect(match.broken).toBeNull();

    const session = playLocally(notesWith(), { seed: 1 });
    session.frame(0);
    const answer = session.send(setCount, { count: "12" });
    session.frame(1000 / 60);
    expect(await answer).toEqual({ accepted: true });
  });

  it("replays only as the same match: what it reported and made counts too", () => {
    const game = (line: string, extra: boolean) =>
      notesWith(
        rule("speak", ({ world, emit, tick }) => {
          if (tick > 1) return;
          emit(Said, { lines: [line] });
          if (extra) world.remove(world.spawn(BagPrefab));
        }),
      );
    const match = new Match(game("hello", false), options);
    match.step();
    const recording = match.recording();
    replay(game("hello", false), recording);
    expect(() => replay(game("goodbye", false), recording)).toThrow();
    expect(() => replay(game("hello", true), recording)).toThrow();
  });

  it("lets a field have any name, and an entity stays the one it was", () => {
    let first: Entity | null = null;
    const swap = rule("swap", ({ world, tick }) => {
      if (tick === 1) first = world.spawn(BagPrefab, { bag: { slot: 9 } });
      if (tick === 2) world.remove(first!);
      if (tick === 3) world.spawn(BagPrefab);
    });
    const match = new Match(notesWith(swap), options);
    match.step();
    expect(match.world.each(Bag)[0].bag.slot).toBe(9);
    match.step();
    match.step();
    const [second] = match.world.each(Bag);
    expect(second.id).not.toBe(first!.id);
    expect(first).not.toHaveProperty("bag.slot");
    expect(() => component("thing", { toJSON: int() })).toThrow(/named toJSON/);
  });
});

describe("what a player may not know", () => {
  it("is missing from their picture on one machine too", () => {
    const session = playLocally(cards.arena, { bots: [() => ({})], seed: 3 });
    session.frame(0);
    session.frame(1000 / 60);
    const [mine, theirs] = session.world.each(cards.Fighter);
    expect(session.world.get(mine.id, cards.Hand)?.hand.cards).toHaveLength(1);
    expect(session.world.get(theirs.id, cards.Hand)).toBeUndefined();
  });

  it("cannot be read from what a system spawns", () => {
    const Trap = component("trap", { armed: int() }, { knownTo: "authority" });
    const TrapPrefab = prefab("trap", [Bag, Trap]);
    system("lay", [Bag], ({ world }) => {
      const made = world.spawn(TrapPrefab);
      made.bag.slot = 1;
      // @ts-expect-error a trap is known only to the authority
      made.trap.armed = 1;
    });
  });
});
