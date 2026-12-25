import type { PlayerId } from "../fields";
import type { Game } from "../game";
import { fieldDiffers, type RowStore } from "../rows";
import type { Player, World } from "../world";
import type { ByteReader, ByteWriter } from "./bytes";
import { readField, writeField } from "./values";

/** What one player knew of one world: a byte per slot, then per store and slot. */
export interface Knowledge {
  readonly capacity: number;
  /** `[slot]` whether the entity is known at all; facts are always. */
  readonly entities: Uint8Array;
  /** `[store * capacity + slot]` whether that data is known. */
  readonly data: Uint8Array;
}

const knowsStore = (
  store: RowStore,
  world: World,
  player: PlayerId,
  owner: PlayerId | null,
): boolean => {
  const { knownTo } = store.declaration;
  if (knownTo === "everyone") return true;
  if (knownTo === "authority") return false;
  if (knownTo === "owner") return owner === player;
  return knownTo({ player, owner, world });
};

/** Works out what a player may know of a world. Everything else is never sent. */
export const knowledgeOf = (world: World, player: PlayerId): Knowledge => {
  const { capacity, stores, game } = world;
  const entities = new Uint8Array(capacity);
  const data = new Uint8Array(capacity * stores.length);
  stores.forEach((store, index) => {
    if (!store.has && knowsStore(store, world, player, null))
      data[index * capacity] = 1;
  });
  for (const slot of world.living()) {
    const entity = world.entityAt(slot);
    if (
      entity.owner !== player &&
      game.sight &&
      !game.sight({ player, entity, world })
    )
      continue;
    entities[slot] = 1;
    stores.forEach((store, index) => {
      if (
        store.has?.array[slot] === 1 &&
        knowsStore(store, world, player, entity.owner)
      )
        data[index * capacity + slot] = 1;
    });
  }
  return { capacity, entities, data };
};

/** Knowing all there is, as the authority does and a saved match has to. */
export const everything = (world: World): Knowledge => {
  const { capacity, stores } = world;
  const entities = new Uint8Array(capacity);
  const data = new Uint8Array(capacity * stores.length);
  stores.forEach((store, index) => {
    if (store.has) data.set(store.has.array, index * capacity);
    else data[index * capacity] = 1;
  });
  for (const slot of world.living()) entities[slot] = 1;
  return { capacity, entities, data };
};

/** The slot argument that means the world's facts rather than an entity. */
const FACTS = -1;

const WHOLE = 0;
const CHANGED = 1;
const GONE = 2;

const writeRow = (
  writer: ByteWriter,
  store: RowStore,
  slot: number,
  before: RowStore | null,
  beforeSlot: number,
): void => {
  const changed = store.fields.filter(
    (field, index) =>
      !before || fieldDiffers(field, slot, before.fields[index], beforeSlot),
  );
  if (before) {
    writer.count(changed.length);
    for (const field of changed) {
      writer.u8(store.fields.indexOf(field));
      writeField(writer, field, slot);
    }
  } else for (const field of store.fields) writeField(writer, field, slot);
};

const rowDiffers = (
  one: RowStore,
  slot: number,
  other: RowStore,
  otherSlot: number,
): boolean =>
  one.fields.some((field, index) =>
    fieldDiffers(field, slot, other.fields[index], otherSlot),
  );

export interface Seen {
  readonly world: World;
  readonly knowledge: Knowledge;
}

/**
 * Writes what a player may know of a world, as the difference from what they
 * knew of an earlier one, or whole when there is none.
 */
export const writeSnapshot = (
  writer: ByteWriter,
  now: Seen,
  before: Seen | null,
): void => {
  const { world, knowledge } = now;
  const samePlayers = before?.world.players === world.players;
  writer.u8(samePlayers ? 0 : 1);
  if (!samePlayers) writer.json(world.players);

  const knew = (index: number, slot: number) =>
    before !== null &&
    before.knowledge.data[index * before.knowledge.capacity + slot] === 1;
  const knows = (index: number, slot: number) =>
    knowledge.data[index * knowledge.capacity + slot] === 1;

  const operations = (slot: number, beforeSlot: number | null) => {
    const found: { index: number; operation: number }[] = [];
    world.stores.forEach((store, index) => {
      if (Boolean(store.has) !== slot >= 0) return;
      const at = Math.max(slot, 0);
      const known = knows(index, at);
      const known0 =
        beforeSlot !== null && knew(index, Math.max(beforeSlot, 0));
      if (known && !known0) found.push({ index, operation: WHOLE });
      else if (!known && known0) found.push({ index, operation: GONE });
      else if (
        known &&
        rowDiffers(
          store,
          at,
          before!.world.stores[index],
          Math.max(beforeSlot!, 0),
        )
      )
        found.push({ index, operation: CHANGED });
    });
    return found;
  };
  const writeOperations = (
    slot: number,
    beforeSlot: number | null,
    found: ReturnType<typeof operations>,
  ) => {
    writer.u8(found.length);
    for (const { index, operation } of found) {
      writer.u8(index);
      writer.u8(operation);
      if (operation === GONE) continue;
      writeRow(
        writer,
        world.stores[index],
        Math.max(slot, 0),
        operation === CHANGED ? before!.world.stores[index] : null,
        Math.max(beforeSlot ?? 0, 0),
      );
    }
  };

  writeOperations(FACTS, before && FACTS, operations(FACTS, before && FACTS));

  if (before)
    for (const slot of before.world.living()) {
      if (before.knowledge.entities[slot] === 0) continue;
      const id = before.world.ids.array[slot];
      const slotNow = world.slotOf(id);
      if (slotNow === undefined || knowledge.entities[slotNow] === 0)
        writer.count(id);
    }
  writer.count(0);

  for (const slot of world.living()) {
    if (knowledge.entities[slot] === 0) continue;
    const id = world.ids.array[slot];
    const slot0 = before?.world.slotOf(id);
    const beforeSlot =
      slot0 !== undefined && before!.knowledge.entities[slot0] === 1
        ? slot0
        : null;
    const found = operations(slot, beforeSlot);
    const headed =
      beforeSlot === null ||
      before!.world.owners.array[beforeSlot] !== world.owners.array[slot] ||
      before!.world.jumps.array[beforeSlot] !== world.jumps.array[slot];
    if (found.length === 0 && !headed) continue;
    writer.count(id);
    writer.u8(headed ? 1 : 0);
    if (headed) {
      writer.u8(world.owners.array[slot]);
      writer.u8(world.prefabs.array[slot]);
      writer.u8(world.jumps.array[slot]);
    }
    writeOperations(slot, beforeSlot, found);
  }
  writer.count(0);
};

/** Applies a snapshot to a copy of the world it is the difference from. */
export const readSnapshot = (
  reader: ByteReader,
  world: World,
  game: Game,
): void => {
  if (reader.u8() === 1) world.players = reader.json() as readonly Player[];
  const readOperations = (slot: number) => {
    const count = reader.u8();
    for (let read = 0; read < count; read += 1) {
      const store = world.stores[reader.u8()];
      const operation = reader.u8();
      if (operation === GONE) {
        if (store.has) store.has.array[slot] = 0;
        else store.start(slot);
        continue;
      }
      if (store.has) store.has.array[slot] = 1;
      if (operation === WHOLE)
        for (const field of store.fields) readField(reader, field, slot);
      else {
        const changed = reader.count();
        for (let index = 0; index < changed; index += 1)
          readField(reader, store.fields[reader.u8()], slot);
      }
    }
  };
  readOperations(0);
  for (let id = reader.count(); id !== 0; id = reader.count()) world.remove(id);
  world.sweep();
  for (let id = reader.count(); id !== 0; id = reader.count()) {
    const headed = reader.u8() === 1;
    const slot = world.slotOf(id) ?? world.place(id);
    if (headed) {
      world.owners.array[slot] = reader.u8();
      const prefab = reader.u8();
      if (prefab >= game.prefabs.length)
        throw new RangeError(`There is no prefab ${prefab}.`);
      world.prefabs.array[slot] = prefab;
      world.jumps.array[slot] = reader.u8();
    }
    readOperations(slot);
  }
};
