import { describe, expect, it } from "vitest";
import {
  axis,
  component,
  defineAirJamInput,
  defineGame,
  Match,
  position2,
  prefab,
  rule,
  stopwatch,
  system,
} from "../src/index";
import { pretendMatch, type NetworkProfile } from "../src/testing";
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
