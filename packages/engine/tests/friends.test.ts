import { describe, expect, it } from "vitest";
import {
  axis,
  component,
  defineAirJamInput,
  defineGame,
  float,
  int,
  Match,
  position2,
  prefab,
  rule,
  stopwatch,
  system,
} from "../src/index";
import {
  networkProfiles,
  pretendMatch,
  type NetworkProfile,
} from "../src/testing";
import type { World } from "../src/world";

const controls = defineAirJamInput({ run: axis() });
const Body = component("body", {
  position: position2(),
  threw: stopwatch(),
});
const Stone = component("stone", { place: position2(), flies: stopwatch() });
const Runner = prefab("runner", [Body]);
const Thrown = prefab("thrown", [Stone]);
const SPEED = 9;
const THROWN = 14;

/** Everybody runs, and throws a stone ahead every second. */
const field = defineGame({
  name: "field",
  players: 5,
  awaitsPlayers: true,
  input: controls,
  world: [Body, Stone],
  prefabs: [Runner, Thrown],
  systems: [
    rule("seat", ({ world }) => {
      for (const { id } of world.players)
        if (!world.each(Body).some(({ owner }) => owner === id))
          world.spawn(Runner, { owner: id, body: { threw: 0 } });
    }),
    system("run", [Body], ({ self, input, world, dt }) => {
      const { position } = self.body;
      position.x += input(controls).run * SPEED * dt;
      if (self.body.threw < 1) return;
      self.body.threw = 0;
      const place = { x: position.x, y: 1 };
      world.spawn(Thrown, { owner: self.owner, stone: { place, flies: 0 } });
    }),
    system("fly", [Stone], ({ self, world, dt }) => {
      self.stone.place.x += THROWN * dt;
      if (self.stone.flies > 0.8) world.remove(self);
    }),
  ],
});

/** A phone that lends its connection: it stalls again and again, and now and then for longer. */
const hotspot: NetworkProfile = {
  delayMs: 45,
  jitterMs: 35,
  loss: 0.01,
  carries: "stream",
  pauses: { everyMs: 5_000, lastMs: 450 },
};

describe("friends on lines that stall", () => {
  it("walk evenly on the others' screens, with what they throw, and hear soon what they did", () => {
    const match = pretendMatch(field, {
      bots: Array.from({ length: 5 }, () => () => ({ run: 1 })),
      network: hotspot,
      seed: 5,
    });
    match.play(5);
    const last = new Map<number, number>();
    const most = { runner: 0, thrown: 0 };
    const waits: number[] = [];
    match.play(20, ({ player, client }) => {
      if (player !== 1) return;
      waits.push(client.report.aheadSteps);
      const world = client.world as World;
      for (const slot of world.living()) {
        if (world.owners.array[slot] === 1) continue;
        const [x] = world.placeOf(slot)!;
        const id = world.ids.array[slot];
        const { prefab } = world.entityAt(slot);
        const moved = Math.abs(x - (last.get(id) ?? x));
        last.set(id, x);
        const kind = prefab as keyof typeof most;
        most[kind] = Math.max(most[kind], moved);
      }
    });
    // After a stall they hurry, and never twice as fast as they run.
    expect(most.runner).toBeLessThan((SPEED / 60) * 2);
    expect(most.thrown).toBeLessThan((THROWN / 60) * 2);
    expect(waits.sort((one, other) => one - other)[600]).toBeLessThan(15);
  });
});

describe("a match whose machine loses time", () => {
  const runners = () => {
    const match = pretendMatch(field, {
      bots: [() => ({ run: 1 }), () => ({ run: 1 })],
      network: networkProfiles.good,
      seed: 5,
    });
    match.play(5);
    const at = (world: Pick<World, "each">) =>
      world.each(Body).find(({ owner }) => owner === 1)!.body.position.x;
    /** Metres somebody ran as the match counts it, and the most in one picture of their own. */
    const run = (seconds: number) => {
      const from = at(match.authority.match.world);
      let last = at(match.clients.get(1)!.world as World);
      let most = 0;
      match.play(seconds, ({ player, client }) => {
        if (player !== 1) return;
        const now = at(client.world as World);
        most = Math.max(most, Math.abs(now - last));
        last = now;
      });
      return { ran: at(match.authority.match.world) - from, most };
    };
    return { match, run };
  };

  it("is played by everybody from the first moment after it stood, however long", () => {
    for (const seconds of [1.5, 10]) {
      const { match, run } = runners();
      match.stall(seconds);
      expect(run(seconds).most).toBeLessThan(0.35);
      for (let half = 0; half < 6; half += 1) {
        const { ran, most } = run(0.5);
        expect(ran).toBeGreaterThan(SPEED * 0.5 * 0.9);
        expect(most).toBeLessThan(0.35);
      }
      expect(match.clients.get(1)!.report.aheadSteps).toBeLessThan(30);
    }
  });

  it("is played by everybody also while its machine is too slow all the time", () => {
    const { match, run } = runners();
    const { authority } = match;
    const advance = authority.advance.bind(authority);
    let last = 0;
    // It comes to its steps so seldom that only four in ten are taken.
    authority.advance = (now) => {
      if (now - last < 640) return;
      last = now;
      advance(now);
    };
    run(10);
    const { ran, most } = run(10);
    expect(ran).toBeGreaterThan(SPEED * 10 * 0.35);
    expect(most).toBeLessThan(0.35);
    expect(match.clients.get(1)!.report.aheadSteps).toBeLessThan(120);
  });
});

it("judge an aim at a friend by where their screen drew them, however late that friend's line is", () => {
  const Eye = component("eye", { at: int(), sees: float() });
  const Seer = prefab("seer", [Body, Eye]);
  const looked = defineGame({
    name: "looked",
    players: 3,
    awaitsPlayers: true,
    input: controls,
    world: [Body, Eye],
    prefabs: [Seer],
    systems: [
      rule("seat", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Body).some(({ owner }) => owner === id))
            world.spawn(Seer, { owner: id });
      }),
      system("run", [Body, Eye], ({ self, input, seen, tick, dt }) => {
        self.body.position.x += input(controls).run * SPEED * dt;
        const friend = seen.each(Body).find(({ owner }) => owner === 2);
        self.eye.at = tick;
        self.eye.sees = friend?.body.position.x ?? 0;
      }),
    ],
  });
  const match = pretendMatch(looked, {
    bots: Array.from({ length: 3 }, () => () => ({ run: 1 })),
    network: networkProfiles.good,
    seed: 5,
  });
  match.lines.set(2, hotspot);
  match.play(5);
  const judged = new Map<number, number>();
  const step = match.authority.match.step.bind(match.authority.match);
  match.authority.match.step = (arrivals) => {
    const result = step(arrivals);
    const { world } = match.authority.match;
    const { eye } = world.each(Eye).find(({ owner }) => owner === 1)!;
    judged.set(eye.at, eye.sees);
    return result;
  };
  const drawn = new Map<number, number>();
  match.play(15, ({ player, client }) => {
    if (player !== 1) return;
    const { eye } = client.world.each(Eye).find(({ owner }) => owner === 1)!;
    const friend = client.world.each(Body).find(({ owner }) => owner === 2)!;
    drawn.set(eye.at, friend.body.position.x);
  });
  const apart = [...drawn].flatMap(([at, x]) =>
    judged.has(at) ? [Math.abs(judged.get(at)! - x)] : [],
  );
  expect(apart.length).toBeGreaterThan(500);
  // A picture lies between two steps, and a mistake may still be bending right.
  expect(Math.max(...apart)).toBeLessThan((SPEED / 60) * 3);
});

it("remembers the world of two seconds ago exactly as it was", () => {
  const match = new Match(field, { seed: 1, secret: "ab".repeat(32) });
  const player = { id: 1, name: "Ana", connected: true, ready: true };
  match.step({ players: [{ ...player, slow: false, leader: true }] });
  const were = new Map<number, number>();
  for (let step = 0; step < 200; step += 1) {
    match.step({ own: new Map() });
    were.set(match.world.tick, match.world.hash());
  }
  for (const back of [0, 23, 24, 25, 90, 127]) {
    const tick = match.world.tick - back;
    expect(match.past.at(tick)!.hash()).toBe(were.get(tick));
  }
});
