import { describe, expect, it } from "vitest";
import {
  component,
  defineGame,
  event,
  facts,
  float,
  Match,
  oneOf,
  prefab,
  replay,
  rule,
  stopwatch,
  system,
  type Player,
  type StepArrivals,
} from "../src/index";
import { Authority } from "../src/net/authority";
import type { Late } from "../src/net/punctuality";
import { playLocally } from "../src/play";
import { networkProfiles, pretendMatch } from "../src/testing";
import * as arena from "./arena";

const seated = (...names: string[]): Player[] =>
  names.map((name, index) => ({
    id: index + 1,
    name,
    connected: true,
    ready: true,
    slow: false,
    leader: index === 0,
  }));

const options = { seed: 7, secret: "ab".repeat(32) };

const right = { move: { x: 1, y: 0 }, hit: false };
const hitting = { move: { x: 0, y: 0 }, hit: true };

const steps = (match: Match, count: number, arrivals: StepArrivals = {}) =>
  Array.from({ length: count }, () => match.step(arrivals)).flatMap(
    ({ happenings }) => happenings,
  );

describe("a match", () => {
  it("moves, hits, ends and replays to the same world from its recording", () => {
    const match = new Match(arena.arena, options);
    match.step({ players: seated("Ana", "Bor") });
    match.step({ commands: [{ from: 1, name: "start", payload: {} }] });
    steps(match, 6, { controls: new Map([[1, right]]) });
    const [ana, bor] = match.world.each(arena.Fighter);
    expect(match.world.get(ana.id, arena.Body)?.body.position.x).toBeCloseTo(
      2.5,
      5,
    );

    const hits = steps(match, 65, { controls: new Map([[1, hitting]]) });
    expect(hits.map(({ values }) => values)).toMatchObject([
      { at: { x: 4, y: 0 }, left: 2 },
      { left: 1 },
      { left: 0 },
    ]);
    expect(match.world.get(ana.id, arena.Fighter)).toBeDefined();
    expect(match.world.facts(arena.Match).phase).toBe("ended");
    expect(bor.id).not.toBe(ana.id);

    const recording = JSON.parse(JSON.stringify(match.recording()));
    expect(replay(arena.arena, recording).world.toJSON()).toEqual(
      match.world.toJSON(),
    );
  });

  it("refuses a command that is malformed, not theirs to send or turned down, and leaves the world alone", () => {
    const match = new Match(arena.arena, options);
    match.step({ players: seated("Ana", "Bor") });
    const send = (from: number, name: string, payload: unknown) =>
      match.step({ commands: [{ from, name, payload }] }).answers[0];

    expect(send(1, "join-team", { team: "red" })).toEqual({ accepted: true });
    expect(send(2, "join-team", { team: "purple" }).accepted).toBe(false);
    expect(send(2, "start", {}).accepted).toBe(false);
    expect(send(9, "join-team", { team: "blue" }).accepted).toBe(false);
    expect(send(2, "join-team", { team: "red" })).toEqual({
      accepted: false,
      reason: "That team is full.",
    });
    expect(
      match.world.each(arena.Fighter).map(({ fighter }) => fighter.team),
    ).toEqual(["red", "none"]);
    expect(match.world.facts(arena.Match).phase).toBe("lobby");
  });

  it("stops at a step that breaks, keeps the world before it and records how to get there", () => {
    const Thing = component("thing", { size: float(1) });
    const Box = prefab("box", [Thing]);
    const grow = system("grow", [Thing], ({ self, tick }) => {
      self.thing.size = tick === 3 ? Number.NaN : self.thing.size + 1;
    });
    const boxes = defineGame({
      name: "boxes",
      input: {},
      world: [Thing],
      prefabs: [Box],
      systems: [
        rule("first", ({ world }) => {
          if (world.tick === 1) world.spawn(Box);
        }),
        grow,
      ],
    });
    const match = new Match(boxes, options);
    steps(match, 3);
    expect(match.broken?.message).toContain("The system grow broke at step 3");
    expect(match.world.each(Thing)[0].thing.size).toBe(3);
    expect(replay(boxes, match.recording()).broken?.message).toBe(
      match.broken?.message,
    );
  });

  it("refuses to replay a game that keeps something outside its world", () => {
    let outside = 0;
    const Thing = component("thing", { size: float() });
    const Box = prefab("box", [Thing]);
    const leaky = defineGame({
      name: "leaky",
      input: {},
      world: [Thing],
      prefabs: [Box],
      systems: [
        rule("leak", ({ world }) => {
          outside += 1;
          world.spawn(Box, { thing: { size: outside } });
        }),
      ],
    });
    const match = new Match(leaky, options);
    match.step();
    expect(() => replay(leaky, match.recording())).toThrow(/outside the world/);
  });

  it("lets a rule decide on what was reported in its own step, and nothing older", () => {
    const Target = component("target", { health: float(10) });
    const TargetPrefab = prefab("target", [Target]);
    const Struck = event("struck", { damage: float() });
    const range = defineGame({
      name: "range",
      input: {},
      world: [Target],
      prefabs: [TargetPrefab],
      events: [Struck],
      systems: [
        rule("enter", ({ world, tick }) => {
          if (tick === 1) world.spawn(TargetPrefab);
        }),
        system("shoot", [Target], ({ emit, tick }) => {
          if (tick === 2) for (const damage of [1, 2]) emit(Struck, { damage });
        }),
        rule("settle", ({ world, reported }) => {
          for (const { damage } of reported(Struck))
            world.each(Target)[0].target.health -= damage;
        }),
      ],
    });
    const match = new Match(range, options);
    steps(match, 4);
    expect(match.world.each(Target)[0].target.health).toBe(7);
  });

  it("keeps ids, references and values right while the world grows and shrinks", () => {
    const Thing = component("thing", { size: float() });
    const Box = prefab("box", [Thing]);
    const many = defineGame({
      name: "many",
      input: {},
      world: [Thing],
      prefabs: [Box],
      systems: [
        rule("churn", ({ world, tick }) => {
          for (const [index, box] of world.each(Thing).entries())
            if (index % 3 === 0) world.remove(box);
          for (let made = 0; made < 50; made += 1)
            world.spawn(Box, {
              owner: (made % 3) + 1,
              thing: { size: tick * 100 + made },
            });
        }),
      ],
    });
    const match = new Match(many, options);
    steps(match, 10);
    const boxes = match.world.each(Thing);
    const ids = boxes.map(({ id }) => id);
    expect(ids).toEqual([...new Set(ids)].sort((one, other) => one - other));
    for (const box of boxes)
      expect(match.world.get(box.id, Thing)?.thing.size).toBe(box.thing.size);
    expect(replay(many, match.recording()).world.hash()).toBe(
      match.world.hash(),
    );
  });
});

it("says so when an entity or its fields are copied, which would leave nothing of them", () => {
  const match = new Match(arena.arena, options);
  match.step({ players: seated("Ana") });
  const [ana] = match.world.each(arena.Body, arena.Fighter);
  for (const copy of [
    () => ({ ...ana }),
    () => ({ ...ana.fighter, health: 1 }),
    () => Object.assign({}, ana.body.position),
  ])
    expect(copy).toThrow(/Name the fields/);
  // Writing into one is another thing, and works.
  match.world.change(() => Object.assign(ana.fighter, { health: 1 }));
  expect(ana.fighter.health).toBe(1);
});

describe("a recording that keeps only the latest steps", () => {
  it("still leads to the end, from a save on the way", () => {
    const match = new Match(arena.arena, { ...options, recordSteps: 30 });
    match.step({ players: seated("Ana", "Bor") });
    steps(match, 100, { controls: new Map([[1, right]]) });
    const recording = match.recording();
    expect(recording.start).not.toBeNull();
    expect(recording.steps[0].revision).toBeGreaterThan(40);
    expect(replay(arena.arena, recording).world.toJSON()).toEqual(
      match.world.toJSON(),
    );
  });
});

it("says to its host when its steps come late, and with how much in the world", () => {
  const told: Late[] = [];
  const match = new Match(arena.arena, options);
  const authority = new Authority(match, 1, {
    onLate: (late) => told.push(late),
  });
  const play = (from: number, seconds: number, everyMs: number) => {
    for (let now = from; now < from + seconds * 1000; now += everyMs)
      authority.advance(now);
  };
  play(0, 21, 1000 / 60);
  expect(told).toEqual([]);
  play(21_000, 21, 400);
  expect(told.length).toBeGreaterThan(0);
  // It tries to catch up for a second at most, so it never falls far behind.
  expect(told.at(-1)!.longestMs).toBeGreaterThan(380);
  expect(told.at(-1)!.longestMs).toBeLessThan(1_000);
  expect(told.at(-1)!.lostMs).toBeGreaterThan(1000);
});

it("makes up for a pause of its machine instead of leaving every page ahead of it", () => {
  const match = new Match(arena.arena, options);
  const authority = new Authority(match, 1);
  let now = 0;
  const play = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end; now += 1000 / 60)
      authority.advance(now);
  };
  play(2);
  now += 1_000;
  play(1);
  expect(match.world.tick).toBeGreaterThan(4 * 60 - 3);
});

describe("playing on one machine", () => {
  it("deals other things with another seed, and the same with the same", () => {
    const Hand = component("hand", { card: float() });
    const HandPrefab = prefab("hand", [Hand]);
    const table = defineGame({
      name: "table",
      input: {},
      world: [Hand],
      prefabs: [HandPrefab],
      systems: [
        rule("deal", ({ world, random, tick }) => {
          if (tick === 1) world.spawn(HandPrefab, { hand: { card: random() } });
        }),
      ],
    });
    const cardOf = (seed: number) => {
      const session = playLocally(table, { seed });
      session.frame(0);
      return session.world.each(Hand)[0].hand.card;
    };
    expect(cardOf(1)).toBe(cardOf(1));
    expect(cardOf(1)).not.toBe(cardOf(2));
  });

  it("draws smoothly between steps, never loses a tap and answers commands", async () => {
    const session = playLocally(arena.arena, {
      bots: [() => ({})],
      seed: 3,
    });
    const heard: number[] = [];
    session.on(arena.Hit, ({ left }) => heard.push(left));
    const step = 1000 / 60;
    session.frame(0);
    const answer = session.send(arena.joinTeam, { team: "blue" });
    session.control({ move: { x: 1, y: 0 } });
    const xs: number[] = [];
    for (let frame = 1; frame <= 24; frame += 1) {
      session.frame((frame * step) / 2);
      xs.push(session.world.each(arena.Fighter, arena.Body)[0].body.position.x);
    }
    expect(await answer).toEqual({ accepted: true });
    const moves = xs.slice(4).map((x, index) => x - xs[index + 3]);
    for (const distance of moves) expect(distance).toBeCloseTo(5 / 120, 5);

    // Pressed and let go between two steps.
    session.control({ hit: true });
    session.control({ hit: false });
    for (let frame = 13; frame <= 20; frame += 1) session.frame(frame * step);
    expect(heard).toEqual([2]);
  });

  it("runs a stopwatch smoothly in the picture and restarts it without a half-way value", () => {
    const Bell = component("bell", { rung: stopwatch() });
    const BellPrefab = prefab("bell", [Bell]);
    const tower = defineGame({
      name: "tower",
      input: {},
      world: [Bell],
      prefabs: [BellPrefab],
      systems: [
        rule("hang", ({ world, tick }) => {
          if (tick === 1) world.spawn(BellPrefab);
        }),
        system("ring", [Bell], ({ self, tick }) => {
          if (tick % 10 === 0) self.bell.rung = 0;
        }),
      ],
    });
    const session = playLocally(tower, { seed: 1 });
    const read: number[] = [];
    // Frames twice as often as steps, drawn from one step behind.
    for (let frame = 0; frame < 48; frame += 1) {
      session.frame((frame * 1000) / 120);
      read.push(session.world.each(Bell)[0].bell.rung);
    }
    const rings = read.flatMap((value, index) =>
      value < (read[index - 1] ?? 0) ? [index] : [],
    );
    expect(read[0]).toBe(Number.POSITIVE_INFINITY);
    expect(rings).toHaveLength(2);
    expect(rings[1] - rings[0]).toBe(20);
    const [first] = rings;
    read
      .slice(first, first + 20)
      .forEach((value, index) =>
        expect(value - read[first]).toBeCloseTo(index / 120, 5),
      );
    expect(read[first]).toBeLessThan(1 / 100);
  });

  it("never shows an act with the stopwatch of the one before", () => {
    const Dancer = component("dancer", {
      act: oneOf("rest", "leap"),
      began: stopwatch(),
    });
    const DancerPrefab = prefab("dancer", [Dancer]);
    const stage = defineGame({
      name: "stage",
      input: {},
      world: [Dancer],
      prefabs: [DancerPrefab],
      systems: [
        rule("enter", ({ world, tick }) => {
          // One nobody owns, and one worked out on its player's own machine.
          if (tick === 1)
            for (const owner of [null, 1])
              world.spawn(DancerPrefab, { owner, dancer: { began: 0 } });
        }),
        system("leap", [Dancer], ({ self, tick }) => {
          // A long rest, then a short leap that would show the rest's age.
          const act = tick % 51 < 41 ? "rest" : "leap";
          if (self.dancer.act === act) return;
          self.dancer.act = act;
          self.dancer.began = 0;
        }),
      ],
    });
    const oldest = { rest: 0, leap: 0 };
    const match = pretendMatch(stage, {
      // So many that snapshots are two steps apart.
      bots: Array.from({ length: 9 }, () => () => ({})),
      framesPerSecond: 144,
      network: networkProfiles.good,
      seed: 2,
    });
    match.play(1);
    match.play(2, ({ client, player }) => {
      if (player > 2) return;
      for (const { dancer } of client.world.each(Dancer))
        oldest[dancer.act] = Math.max(oldest[dancer.act], dancer.began);
    });
    expect(oldest.rest).toBeGreaterThan(30 / 60);
    expect(oldest.leap).toBeLessThan(12 / 60);
  });
});

describe("a clock that slows", () => {
  const Breeze = facts("breeze", { from: float(), until: float() });
  const Leaf = component("leaf", {
    fell: stopwatch({ slows: true }),
    grew: stopwatch(),
  });
  const LeafBody = prefab("leaf", [Leaf]);
  /** Between two steps it runs at a quarter of its speed. */
  const game = defineGame({
    name: "breeze",
    input: arena.arena.input,
    world: [Breeze, Leaf],
    prefabs: [LeafBody],
    slowed: (world, moment) => {
      const { from, until } = world.facts(Breeze);
      return Math.max(0, Math.min(moment, until) - from) * 0.75;
    },
    systems: [
      rule("ring", ({ world, tick }) => {
        if (tick === 1) {
          Object.assign(world.facts(Breeze), { from: 11, until: 51 });
          world.spawn(LeafBody, { leaf: { fell: 0, grew: 0 } });
        }
        if (tick === 31) world.spawn(LeafBody, { leaf: { fell: 2 / 60 } });
      }),
    ],
  });

  it("is read slower while it lasts, smoothly and without being written", () => {
    const match = new Match(game, options);
    steps(match, 31);
    const [first, second] = match.world.each(Leaf);
    expect(first.leaf.grew * 60).toBeCloseTo(30);
    expect(first.leaf.fell * 60).toBeCloseTo(15);
    expect(second.leaf.fell * 60).toBeCloseTo(2, 0);

    const between = match.past.blank();
    match.past.show(between, 30.5);
    expect(between.each(Leaf)[0].leaf.fell * 60).toBeCloseTo(14.875);

    steps(match, 30);
    expect(first.leaf.fell * 60).toBeCloseTo(30);
  });
});
