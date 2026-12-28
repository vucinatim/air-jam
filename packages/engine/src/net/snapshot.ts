import type { PlayerId } from "../fields";
import type { Game } from "../game";
import { fieldDiffers, type RowStore } from "../rows";
import type { Knowledge, Player, World } from "../world";
import type { ByteReader, ByteWriter } from "./bytes";
import { readField, writeField } from "./values";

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
  const isOpen = (store: RowStore) =>
    !game.sight && store.declaration.knownTo === "everyone";
  stores.forEach((store, index) => {
    if (store.has && isOpen(store)) data.set(store.has.array, index * capacity);
  });
  const others = stores.flatMap((store, index) =>
    isOpen(store) ? [] : [{ store, index }],
  );
  for (const slot of world.living()) {
    if (!game.sight && others.length === 0) {
      entities[slot] = 1;
      continue;
    }
    const entity = world.entityAt(slot);
    if (
      entity.owner !== player &&
      game.sight &&
      !game.sight({ player, entity, world })
    )
      continue;
    entities[slot] = 1;
    for (const { store, index } of others)
      if (
        store.has?.array[slot] === 1 &&
        knowsStore(store, world, player, entity.owner)
      )
        data[index * capacity + slot] = 1;
  }
  return { capacity, entities, data };
};

const sameBytes = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length &&
  one.every((byte, index) => byte === other[index]);

/** Whether two players may know the very same, and can be told in the same words. */
export const sameKnowledge = (one: Knowledge, other: Knowledge): boolean =>
  one === other ||
  (one.capacity === other.capacity &&
    sameBytes(one.entities, other.entities) &&
    sameBytes(one.data, other.data));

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
/** Which fields of a component changed is told in bits, so many to a number. */
const FIELDS_AT_ONCE = 28;

const writeRow = (
  writer: ByteWriter,
  store: RowStore,
  slot: number,
  before: RowStore | null,
  beforeSlot: number,
): void => {
  if (!before) {
    for (const field of store.fields) writeField(writer, field, slot, null);
    return;
  }
  const { fields } = store;
  for (let first = 0; first < fields.length; first += FIELDS_AT_ONCE) {
    const some = fields.slice(first, first + FIELDS_AT_ONCE);
    const changed = some.map((field, index) =>
      fieldDiffers(field, slot, before.fields[first + index], beforeSlot),
    );
    writer.count(
      changed.reduce((bits, is, index) => (is ? bits | (1 << index) : bits), 0),
    );
    some.forEach((field, index) => {
      if (changed[index])
        writeField(writer, field, slot, {
          field: before.fields[first + index],
          slot: beforeSlot,
        });
    });
  }
};

const readChanges = (reader: ByteReader, store: RowStore, slot: number) => {
  const { fields } = store;
  for (let first = 0; first < fields.length; first += FIELDS_AT_ONCE) {
    const changed = reader.count();
    fields.slice(first, first + FIELDS_AT_ONCE).forEach((field, index) => {
      if ((changed & (1 << index)) !== 0) readField(reader, field, slot, true);
    });
  }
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
  /** `now.world.sameAs(before.world)`, where somebody has worked it out already. */
  same = before && now.world.sameAs(before.world),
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
    for (const { index, operation } of found) {
      writer.count(index * 3 + operation);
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

  const facts = operations(FACTS, before && FACTS);
  writer.count(facts.length);
  writeOperations(FACTS, before && FACTS, facts);

  // Ids go up, so each is told by how much further it is than the last.
  let last = 0;
  if (before)
    for (const slot of before.world.living()) {
      if (before.knowledge.entities[slot] === 0) continue;
      const id = before.world.ids.array[slot];
      const slotNow = world.slotOf(id);
      if (slotNow !== undefined && knowledge.entities[slotNow] === 1) continue;
      writer.count(id - last);
      last = id;
    }
  writer.count(0);
  last = 0;

  const knowsTheSame = (slot: number) =>
    before!.knowledge.entities[slot] === 1 &&
    world.stores.every((_, index) => knows(index, slot) === knew(index, slot));
  for (const slot of world.living()) {
    if (knowledge.entities[slot] === 0) continue;
    if (same?.[slot] === 1 && knowsTheSame(slot)) continue;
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
    writer.count(id - last);
    last = id;
    writer.count(found.length * 2 + (headed ? 1 : 0));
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
  const readOperations = (slot: number, count: number) => {
    for (let read = 0; read < count; read += 1) {
      const told = reader.count();
      const store = world.stores[Math.floor(told / 3)];
      if (!store) throw new RangeError("There is no such component.");
      const operation = told % 3;
      if (operation === GONE) {
        if (store.has) store.has.array[slot] = 0;
        else store.start(slot);
        continue;
      }
      if (store.has) store.has.array[slot] = 1;
      if (operation === WHOLE)
        for (const field of store.fields) readField(reader, field, slot, false);
      else readChanges(reader, store, slot);
    }
  };
  readOperations(0, reader.count());
  let id = 0;
  for (let next = reader.count(); next !== 0; next = reader.count())
    world.removeId((id += next));
  world.sweep();
  id = 0;
  for (let next = reader.count(); next !== 0; next = reader.count()) {
    id += next;
    const told = reader.count();
    const headed = told % 2 === 1;
    const slot = world.slotOf(id) ?? world.place(id);
    if (headed) {
      world.owners.array[slot] = reader.u8();
      const prefab = reader.u8();
      if (prefab >= game.prefabs.length)
        throw new RangeError(`There is no prefab ${prefab}.`);
      world.prefabs.array[slot] = prefab;
      world.jumps.array[slot] = reader.u8();
    }
    readOperations(slot, Math.floor(told / 2));
  }
};
