import { expect, it } from "vitest";
import {
  component,
  defineAirJamInput,
  defineGame,
  position2,
  prefab,
  vec2,
  type Game,
} from "../src/index";
import { ByteReader, ByteWriter } from "../src/net/bytes";
import { knowledgeOf, readSnapshot, writeSnapshot } from "../src/net/snapshot";
import { World } from "../src/world";

const Marker = component("marker", {
  at: position2(0, 0, { grain: 1 / 65536 }),
  goes: vec2(0, 0, { grain: 1 / 64 }),
});
const MarkerBody = prefab("marker", [Marker]);
const map = defineGame({
  name: "map",
  input: defineAirJamInput({}),
  world: [Marker],
  prefabs: [MarkerBody],
  systems: [],
});

/** What a page that has `before` makes of the news of `now`. */
const told = (game: Game, now: World, before: World | null) => {
  const seen = (world: World) => ({ world, knowledge: knowledgeOf(world, 1) });
  const writer = new ByteWriter().start();
  writeSnapshot(writer, seen(now), before && seen(before));
  const bytes = writer.finish();
  const page = new World(game);
  if (before) page.copy(before);
  readSnapshot(new ByteReader(bytes), page, game);
  return { page, bytes: bytes.byteLength };
};

it("tells exactly where something is, however far away and however far it went", () => {
  const world = new World(map);
  const { marker } = world.change(() =>
    world.spawn(MarkerBody, { marker: { at: { x: 40_000, y: -40_000 } } }),
  );
  const whole = told(map, world, null).page;
  expect(whole.toJSON()).toEqual(world.toJSON());

  world.change(() => (marker.at = { x: -40_000, y: -39_999.5 }));
  expect(told(map, world, whole).page.toJSON()).toEqual(world.toJSON());

  // What moves a little still travels in a few bytes.
  const before = new World(map);
  before.copy(world);
  world.change(() => (marker.goes.x = 0.5));
  const near = told(map, world, before);
  expect(near.page.toJSON()).toEqual(world.toJSON());
  expect(near.bytes).toBeLessThan(12);
});

it("tells nobody of what they may not see, even when it carries nothing", () => {
  const Ghost = prefab("ghost", []);
  const haunted = defineGame({
    name: "haunted",
    input: defineAirJamInput({}),
    world: [],
    prefabs: [Ghost],
    systems: [],
    sight: () => false,
  });
  const world = new World(haunted);
  world.change(() => world.spawn(Ghost));
  expect(told(haunted, world, null).page.living()).toHaveLength(0);
});

it("holds nothing any more of what a smaller world does not have", () => {
  const world = new World(map);
  const all = world.change(() =>
    Array.from({ length: 65 }, () => world.spawn(MarkerBody)),
  );
  const last = all[64];
  const { id, marker } = last;
  world.copy(new World(map));
  expect(world.get(id)).toBeUndefined();
  expect(last.marker).toBeUndefined();
  expect(marker.at).toBeUndefined();
  world.change(() => world.spawn(MarkerBody));
  expect(world.each(Marker)).toHaveLength(1);
});
