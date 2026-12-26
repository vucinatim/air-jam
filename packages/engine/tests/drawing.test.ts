import { Object3D } from "three";
import { expect, it } from "vitest";
import { drawWorld, look } from "../src/drawing/three";
import { MatchTable } from "../src/hosts/table";
import {
  component,
  defineGame,
  int,
  prefab,
  rule,
  type Prefab,
} from "../src/index";
import { Client } from "../src/net/client";
import type { Link } from "../src/net/link";

const Runner = component("runner", { speed: int(3) });
const Ball = component("ball", { weight: int(9) });
const RunnerPrefab = prefab("runner", [Runner]);
const BallPrefab = prefab("ball", [Ball]);
const field = defineGame({
  name: "field",
  input: {},
  world: [Runner, Ball],
  prefabs: [RunnerPrefab, BallPrefab],
  systems: [
    rule("arrive", ({ world }) => {
      for (const { id } of world.players)
        if (!world.each(Runner).some(({ owner }) => owner === id))
          world.spawn(RunnerPrefab, { owner: id });
      if (world.each(Ball).length === 0) world.spawn(BallPrefab);
    }),
  ],
});

/** A match that `client` joins after `before` others did, played for a second. */
const visit = (
  client: Client,
  run: number,
  before: number,
  frame: () => void,
) => {
  const table = new MatchTable(
    field,
    {},
    (numbers) => numbers.map((_, index) => index + run),
    0,
  );
  const quiet: Link = { ordered: true, send: () => {}, congested: () => false };
  const sit = (seat: string, receive: (bytes: Uint8Array) => void) => {
    const guest = table.accept(
      { ...quiet, close: () => {}, send: receive },
      now,
    );
    guest.receive(JSON.stringify({ seat: seat.repeat(32), name: seat }), now);
    return guest;
  };
  let now = run * 10_000;
  for (let other = 0; other < before; other += 1) sit(String(other), () => {});
  const guest = sit("a", (bytes) => client.receive(bytes, now));
  client.connect({ ...quiet, send: (bytes) => guest.receive(bytes, now) });
  for (let step = 0; step < 60; step += 1) {
    now += 1000 / 60;
    client.frame(now);
    frame();
    table.advance(now);
  }
};

it("draws a fresh match anew, though its things have the ids of the last one's", () => {
  const client = new Client(field, 1);
  const scene = new Object3D();
  const drawn: { prefab: string; owner: number | null }[] = [];
  const lookOf = (kind: Prefab, name: "runner" | "ball") =>
    look(kind, (self) => {
      const object = new Object3D();
      object.name = name;
      drawn.push({ prefab: name, owner: self.owner });
      return {
        object,
        frame: (now) => {
          expect(now).toHaveProperty(name);
          expect(now.owner).toBe(self.owner);
        },
        leaving: () => true,
      };
    });
  const drawing = drawWorld(client, scene, [
    lookOf(RunnerPrefab, "runner"),
    lookOf(BallPrefab, "ball"),
  ]);
  const inScene = () => scene.children.map(({ name }) => name).sort();

  visit(client, 1, 0, () => drawing.frame(1 / 60));
  expect(inScene()).toEqual(["ball", "runner"]);
  const ids = client.world
    .each()
    .map(({ id, prefab: name }) => `${id} ${name}`);

  visit(client, 2, 1, () => drawing.frame(1 / 60));
  expect(inScene()).toEqual(["ball", "runner", "runner"]);
  expect(
    client.world.each().map(({ id, prefab: name }) => `${id} ${name}`),
  ).not.toEqual(expect.arrayContaining(ids));
  expect(drawn).toHaveLength(5);
});
