import { describe, expect, it } from "vitest";
import { z } from "zod";
import { newSeatKey } from "../src/hosts/join";
import { MatchTable } from "../src/hosts/table";
import {
  button,
  command,
  component,
  defineAirJamInput,
  defineGame,
  event,
  facts,
  int,
  Match,
  plain,
  player,
  position2,
  prefab,
  replay,
  rule,
  system,
  type Vec2,
} from "../src/index";
import { ByteWriter } from "../src/net/bytes";
import { Client } from "../src/net/client";
import type { Link } from "../src/net/link";
import { networkProfiles, pretendMatch, type Bot } from "../src/testing";

const still: Bot = () => ({});
const options = { seed: 7, secret: "ab".repeat(32) };

const Score = facts("score", {
  points: int(),
  names: plain(z.array(z.string()), ["first"]),
});
const add = command("add", {
  accepts: z.undefined(),
  from: "anyone",
  run: ({ world }) => {
    world.facts(Score).points += 1;
  },
});
const counting = defineGame({
  name: "counting",
  input: {},
  world: [Score],
  systems: [],
  commands: [add],
});

describe("a command and its answer", () => {
  const start = () => {
    const match = pretendMatch(counting, {
      bots: [still, still],
      network: networkProfiles.far,
      seed: 3,
    });
    match.play(2);
    let answer: unknown = "none";
    void match.clients
      .get(1)!
      .send(add, undefined)
      .then((given) => (answer = given));
    const points = () => match.authority.match.world.facts(Score).points;
    const untilCounted = () => {
      for (let step = 0; step < 120 && points() === 0; step += 1)
        match.play(1 / 60);
      expect(points()).toBe(1);
    };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return {
      match,
      points,
      untilCounted,
      answered: async () => (await settle(), answer),
    };
  };

  it("survive a connection lost for longer than snapshots are kept", async () => {
    const { match, points, untilCounted, answered } = start();
    untilCounted();
    match.disconnect(1);
    match.play(3);
    expect(await answered()).toBe("none");
    match.reconnect(1);
    match.play(1);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });

  it("count once when the server restarts between the two", async () => {
    const { match, points, untilCounted, answered } = start();
    untilCounted();
    match.restart(match.authority.save());
    match.play(2);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });

  it("come from the page again when the server restarts from before it", async () => {
    const { match, points, untilCounted, answered } = start();
    const saved = match.authority.save();
    untilCounted();
    match.restart(saved);
    expect(points()).toBe(0);
    match.play(2);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });
});

it("carries out every one of many commands sent at once", async () => {
  const match = pretendMatch(counting, {
    bots: [still],
    network: networkProfiles.far,
    seed: 3,
  });
  match.play(2);
  const answers = Promise.all(
    Array.from({ length: 100 }, () =>
      match.clients.get(1)!.send(add, undefined),
    ),
  );
  match.play(4);
  expect(match.authority.match.world.facts(Score).points).toBe(100);
  expect((await answers).every(({ accepted }) => accepted)).toBe(true);
});

it.each(["the line is full", "the connection is lost"])(
  "does not save up what is pressed while %s",
  (trouble) => {
    let struck = 0;
    const input = defineAirJamInput({ strike: button("pressed") });
    const Hand = component("hand", { strikes: int() });
    const HandPrefab = prefab("hand", [Hand]);
    const drum = defineGame({
      name: "drum",
      input,
      world: [Hand],
      prefabs: [HandPrefab],
      systems: [
        rule("seat", ({ world }) => {
          for (const { id } of world.players)
            if (world.each(Hand).length === 0)
              world.spawn(HandPrefab, { owner: id });
        }),
        system("strike", [Hand], ({ self, input: read }) => {
          if (read(input).strike) self.hand.strikes += 1;
        }),
      ],
    });
    let tapping = false;
    const match = pretendMatch(drum, {
      bots: [
        ({ now }) => {
          const strike = tapping && Math.floor(now / 150) % 2 === 0;
          return { strike };
        },
      ],
      network: networkProfiles.good,
      seed: 3,
    });
    const strikes = () =>
      match.authority.match.world.each(Hand)[0].hand.strikes;
    match.play(2);
    tapping = true;
    match.play(1);
    tapping = false;
    match.play(0.5);
    struck = strikes();
    expect(struck).toBeGreaterThan(2);

    if (trouble === "the line is full") match.upload = networkProfiles.crowded;
    else match.disconnect(1);
    match.play(3);
    tapping = true;
    match.play(2);
    tapping = false;
    match.play(0.5);
    match.upload = null;
    if (trouble !== "the line is full") match.reconnect(1);
    match.play(4);
    expect(match.clients.get(1)!.report.poor).toBe(false);
    expect(strikes()).toBe(struck);

    tapping = true;
    match.play(1);
    expect(strikes()).toBeGreaterThan(struck);
  },
);

it("a saved match comes back as owned data, and only to a game that declares the same", () => {
  const match = new Match(counting, options);
  match.step();
  const saved = match.save();
  const { names } = Match.resume(counting, saved).world.facts(Score);
  expect(names).toEqual(["first"]);
  expect(Object.isFrozen(names)).toBe(true);
  const changed = defineGame({
    ...counting,
    world: [
      facts("score", {
        points: int(),
        names: plain(z.array(z.number()), [1]),
      }),
    ],
  });
  expect(() => Match.resume(changed, saved)).toThrow(/another version/);
});

it("somebody new never gets the number, nor the belongings, of somebody who left", () => {
  const Tower = component("tower", { height: int() });
  const TowerPrefab = prefab("tower", [Tower]);
  const towers = defineGame({
    name: "towers",
    input: {},
    world: [Tower],
    prefabs: [TowerPrefab],
    systems: [
      rule("build", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Tower).some(({ owner }) => owner === id))
            world.spawn(TowerPrefab, { owner: id });
      }),
    ],
  });
  let now = 0;
  const table = new MatchTable(
    towers,
    { maxPlayers: 1, keepSeatMs: 1000 },
    (numbers) => numbers.map((_, index) => index + 1),
    now,
  );
  const visit = () => {
    const client = new Client(towers, 1);
    const link: Link = {
      ordered: true,
      send: () => {},
      congested: () => false,
    };
    const guest = table.accept(
      { ...link, close: () => {}, send: (bytes) => client.receive(bytes, now) },
      now,
    );
    guest.receive(JSON.stringify({ seat: newSeatKey(), name: "Someone" }), now);
    client.connect({ ...link, send: (bytes) => guest.receive(bytes, now) });
    for (let frame = 0; frame < 30; frame += 1) {
      now += 1000 / 60;
      client.frame(now);
      table.advance(now);
    }
    guest.closed(now);
    return client.me;
  };
  const first = visit();
  for (let second = 0; second < 3; second += 1) table.advance((now += 1000));
  const second = visit();
  expect(first).toBeGreaterThan(0);
  expect(second).toBeGreaterThan(0);
  expect(second).not.toBe(first);
});

it("judges each strike by where the rival stood on the striker's screen just then", () => {
  const input = defineAirJamInput({ strike: button("pressed") });
  const Runner = component("runner", { position: position2() });
  const RunnerPrefab = prefab("runner", [Runner]);
  const Struck = event("struck", { by: int(), at: position2() });
  const field = defineGame({
    name: "field",
    input,
    world: [Runner],
    prefabs: [RunnerPrefab],
    events: [Struck],
    systems: [
      rule("arrive", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Runner).some(({ owner }) => owner === id))
            world.spawn(RunnerPrefab, { owner: id });
      }),
      system("run", [Runner], ({ self, tick }) => {
        self.runner.position = {
          x: Math.sin(tick / 23) * 10,
          y: Math.cos(tick / 17) * 10,
        };
      }),
      system("strike", [Runner], ({ self, seen, input: read, emit }) => {
        if (!read(input).strike) return;
        for (const { owner, runner } of seen.each(Runner))
          if (owner !== self.owner)
            emit(Struck, { by: self.owner!, at: runner.position });
      }),
    ],
  });
  const agreement = (network: (typeof networkProfiles)["far" | "bad"]) => {
    let strikes = 0;
    const match = pretendMatch(field, {
      bots: [
        ({ now }) => {
          const strike = now > 3000 && Math.floor(now / 200) > strikes;
          if (strike) strikes = Math.floor(now / 200);
          return { strike };
        },
        still,
      ],
      network,
      seed: 5,
    });
    const shown: Vec2[] = [];
    const judged: Vec2[] = [];
    match.clients.get(1)!.on(Struck, ({ at }) => shown.push({ ...at }));
    const { match: decided } = match.authority;
    const step = decided.step.bind(decided);
    decided.step = (arrivals) => {
      const result = step(arrivals);
      for (const { values } of result.happenings)
        judged.push((values as { at: Vec2 }).at);
      return result;
    };
    match.play(15);
    expect(judged.length).toBeGreaterThan(50);
    expect(Math.abs(judged.length - shown.length)).toBeLessThanOrEqual(3);
    return judged
      .slice(0, shown.length)
      .map((at, index) =>
        Math.hypot(at.x - shown[index].x, at.y - shown[index].y),
      )
      .sort((one, other) => one - other);
  };
  const far = agreement(networkProfiles.far);
  // The rival runs up to 0.7 a step, so this is a twentieth of a step.
  expect(far.at(-1)).toBeLessThan(0.05);
  const bad = agreement(networkProfiles.bad);
  expect(bad[Math.floor(bad.length * 0.8)]).toBeLessThan(0.05);
});

const reaching = defineAirJamInput({ strike: button("pressed") });
const Body = component("body", { position: position2() });
const RunnerPrefab = prefab("runner", [Body]);
const FlyPrefab = prefab("fly", [Body]);
const Struck = event("struck", { at: position2(), owner: player() });
const orbit = (tick: number, radius: number) => ({
  x: 30 + Math.sin(tick / 20) * radius,
  y: Math.cos(tick / 20) * radius,
});
const pond = defineGame({
  name: "pond",
  input: reaching,
  world: [Body],
  prefabs: [RunnerPrefab, FlyPrefab],
  events: [Struck],
  systems: [
    rule("arrive", ({ world, tick }) => {
      if (tick === 1) world.spawn(FlyPrefab);
      for (const { id } of world.players)
        if (!world.each(Body).some(({ owner }) => owner === id))
          world.spawn(RunnerPrefab, { owner: id });
    }),
    // The second player circles far away, and the fly beside them.
    system("move", [Body], ({ self, tick }) => {
      if (self.owner === 1) self.body.position = { x: tick % 2, y: 0 };
      else self.body.position = orbit(tick, self.owner === null ? 9 : 8);
    }),
    system("strike", [Body], ({ self, seen, input: read, emit }) => {
      if (!read(reaching).strike) return;
      for (const { owner, body } of seen.each(Body))
        if (owner !== self.owner) emit(Struck, { at: body.position, owner });
    }),
  ],
});
it("shows a strike what nobody owns where the striker's screen drew it, beside a rival too", () => {
  const drawn: Vec2[] = [];
  let strikes = 0;
  const match = pretendMatch(pond, {
    bots: [
      ({ session, now }) => {
        const strike = now > 3000 && Math.floor(now / 200) > strikes;
        if (!strike) return {};
        strikes = Math.floor(now / 200);
        const fly = session.world.each(Body).find(({ owner }) => !owner)!;
        drawn.push({ x: fly.body.position.x, y: fly.body.position.y });
        return { strike };
      },
      still,
    ],
    network: networkProfiles.far,
    seed: 5,
  });
  const judged: Vec2[] = [];
  const { match: decided } = match.authority;
  const step = decided.step.bind(decided);
  decided.step = (arrivals) => {
    const result = step(arrivals);
    for (const { values } of result.happenings)
      if (values.owner === null) judged.push(values.at as Vec2);
    return result;
  };
  match.play(10);
  expect(judged.length).toBeGreaterThan(30);
  const apart = judged.map((at, index) =>
    Math.hypot(at.x - drawn[index].x, at.y - drawn[index].y),
  );
  // The fly moves 0.45 a step, and was drawn a frame before the strike.
  expect(Math.max(...apart)).toBeLessThan(1);
  const recording = JSON.parse(JSON.stringify(decided.recording()));
  expect(replay(pond, recording).world.hash()).toBe(decided.world.hash());
});

it("does not let a page choose the moment one rival is judged at", () => {
  const strikes = (stepsAgo: number) => {
    const match = new Match(pond, options);
    const players = [1, 2].map((id) => ({
      id,
      name: "",
      connected: true,
      leader: id === 1,
    }));
    for (let step = 0; step < 40; step += 1) match.step({ players });
    const { tick } = match.world;
    const things = match.world
      .each(Body)
      .map(({ id }) => [id, tick - stepsAgo] as const);
    const { happenings } = match.step({
      controls: new Map([[1, { strike: true }]]),
      seen: new Map([[1, { others: tick, things }]]),
    });
    const at = (owner: number | null) =>
      happenings.find(({ values }) => values.owner === owner)!.values.at;
    return { fly: at(null), rival: at(2) };
  };
  expect(strikes(20).fly).not.toEqual(strikes(0).fly);
  expect(strikes(20).rival).toEqual(strikes(0).rival);
});

it("a recording of commands that carry nothing, or what no command can, replays", () => {
  const match = new Match(counting, options);
  match.step({
    players: [{ id: 1, name: "Ana", connected: true, leader: true }],
  });
  const { answers } = match.step({
    commands: [
      { from: 1, name: "add", payload: undefined },
      { from: 1, name: "add", payload: new Date(0) },
    ],
  });
  expect(answers.map(({ accepted }) => accepted)).toEqual([true, false]);
  const recording = JSON.parse(JSON.stringify(match.recording()));
  expect(replay(counting, recording).world.facts(Score).points).toBe(1);
});

it("a message grows its buffer without losing what comes next", () => {
  const writer = new ByteWriter();
  writer.json("x".repeat(5000));
  writer.u32(7);
  expect(writer.finish().at(-1)).toBe(7);
});
