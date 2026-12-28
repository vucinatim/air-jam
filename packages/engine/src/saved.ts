import { z } from "zod";
import type { Fields } from "./fields";
import type { Game } from "./game";
import { Hash } from "./hash";
import { ByteReader, ByteWriter } from "./net/bytes";
import { everything, readSnapshot, writeSnapshot } from "./net/snapshot";
import type { PastWorlds } from "./view";
import type { World } from "./world";

const SAVE_VERSION = 4;
/** Reaches past the furthest an aim is judged back, with a snapshot to spare. */
const REWIND_KEPT_STEPS = 50;
/** Friends begin to look anew at whatever goes on from a save, so it holds hardly more than the moment. */
const AWAITED_KEPT_STEPS = 2;

const shapeOf = (schema: z.ZodType, io: "input" | "output"): unknown =>
  z.toJSONSchema(schema, { io, unrepresentable: "any" });

const layoutOf = (fields: Fields): unknown =>
  Object.entries(fields).map(([name, { spec }]) => [
    name,
    spec.kind === "plain"
      ? { kind: spec.kind, shape: shapeOf(spec.schema, "output") }
      : spec,
  ]);

const fingerprints = new WeakMap<Game, number>();

/**
 * A number that changes when a game declares its data, controls, commands or
 * events differently: a save or a page of one version does not fit another.
 * Worked out once, for describing a whole game takes longer than many steps.
 */
export const fingerprintOf = (game: Game): number => {
  const known = fingerprints.get(game);
  if (known !== undefined) return known;
  const description = JSON.stringify([
    game.name,
    game.stepsPerSecond,
    game.input,
    game.world.map(({ type, name, fields }) => [type, name, layoutOf(fields)]),
    game.prefabs.map(({ name }) => name),
    game.commands.map(({ name, accepts }) => [name, shapeOf(accepts, "input")]),
    game.events.map(({ name, fields }) => [name, layoutOf(fields)]),
  ]);
  const { value } = new Hash().text(description);
  fingerprints.set(game, value);
  return value;
};

export interface SavedMatch {
  readonly seed: number;
  readonly secret: string;
}

/** Writes a whole match: its world, and the past that aiming still looks back on. */
export const saveMatch = (
  game: Game,
  { seed, secret }: SavedMatch,
  world: World,
  past: PastWorlds,
): Uint8Array => {
  const writer = new ByteWriter();
  writer.u8(SAVE_VERSION);
  writer.u32(fingerprintOf(game));
  writer.u32(seed);
  writer.json(secret);
  const kept = game.awaitsPlayers ? AWAITED_KEPT_STEPS : REWIND_KEPT_STEPS;
  const worlds = [...past.since(world.tick - kept), world];
  writer.u8(worlds.length);
  worlds.forEach((one, index) => {
    writer.u32(one.tick);
    writer.u32(one.revision);
    const before = worlds[index - 1];
    writeSnapshot(
      writer,
      { world: one, knowledge: everything(one) },
      before ? { world: before, knowledge: everything(before) } : null,
    );
  });
  for (let player = 0; player < 256; player += 1)
    writer.count(world.counterOf(player));
  return writer.finish();
};

/** A save, or a page, from before the game changed what it declares. */
export class OtherVersion extends Error {}

/** Reads a saved match back; one made by another version of the game is refused. */
export const loadMatch = (
  game: Game,
  bytes: Uint8Array,
  world: World,
  past: PastWorlds,
): SavedMatch => {
  const reader = new ByteReader(bytes);
  if (reader.u8() !== SAVE_VERSION || reader.u32() !== fingerprintOf(game))
    throw new OtherVersion(
      `This match was saved by another version of ${game.name} and cannot go on.`,
    );
  const seed = reader.u32();
  const secret = String(reader.json());
  const count = reader.u8();
  for (let index = 0; index < count; index += 1) {
    world.tick = reader.u32();
    world.revision = reader.u32();
    readSnapshot(reader, world, game);
    if (index < count - 1) past.keep(world);
  }
  for (let player = 0; player < 256; player += 1)
    world.setCounter(player, reader.count());
  return { seed, secret };
};

export const toBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

export const fromBase64 = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
