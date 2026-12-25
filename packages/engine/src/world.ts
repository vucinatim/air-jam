import type {
  Component,
  Entity,
  Facts,
  Initial,
  Prefab,
  ReadonlyRow,
  ReadonlyWith,
  Row,
  With,
} from "./declarations";
import type { EntityId, Fields, PlayerId } from "./fields";
import type { Game } from "./game";
import { createColumn, layColumns, RowStore, type Column } from "./rows";

/** Someone with a seat in the match. */
export interface Player {
  readonly id: PlayerId;
  readonly name: string;
  /** False while their connection is lost and their seat is kept. */
  readonly connected: boolean;
  /** Whether they lead the room. */
  readonly leader: boolean;
}

type Shared = Component<string, Fields, "shared">;

/** The world to read. */
export interface ReadWorld<Known extends Component = Shared> {
  readonly tick: number;
  readonly players: readonly Player[];
  player(id: PlayerId | null): Player | undefined;
  /** Every entity carrying all these components, oldest first within each owner. */
  each<const C extends readonly Known[]>(
    ...components: C
  ): ReadonlyWith<C[number]>[];
  /** One entity, unless it is gone or lacks one of the components. */
  get<const C extends readonly Known[]>(
    entity: EntityId | null,
    ...components: C
  ): ReadonlyWith<C[number]> | undefined;
  facts<F extends Fields>(
    facts: Facts<
      string,
      F,
      Known extends Shared ? "shared" : "shared" | "secret"
    >,
  ): ReadonlyRow<F>;
}

/** The world to read and change. */
export interface ChangeableWorld<Known extends Component> extends Omit<
  ReadWorld<Known>,
  "each" | "get" | "facts"
> {
  /** Every entity carrying all these components, oldest first within each owner. */
  each<const C extends readonly Known[]>(...components: C): With<C[number]>[];
  /** One entity, unless it is gone or lacks one of the components. */
  get<const C extends readonly Known[]>(
    entity: EntityId | null,
    ...components: C
  ): With<C[number]> | undefined;
  facts<F extends Fields>(
    facts: Facts<
      string,
      F,
      Component extends Known ? "shared" | "secret" : "shared"
    >,
  ): Row<F>;
  /** Makes an entity from a prefab, at the values given here over the prefab's. */
  spawn<C extends Component>(
    prefab: Prefab<C>,
    values?: { readonly owner?: PlayerId | null } & Initial<C>,
  ): With<C>;
  remove(entity: Entity | EntityId): void;
  /** Gives an entity one more component, or restarts the one it has. */
  add<C extends Known>(
    entity: Entity | EntityId,
    component: C,
    values?: Partial<ReadonlyRow<C["fields"]>>,
  ): With<C>;
  drop(entity: Entity | EntityId, component: Known): void;
  /** Says that an entity's new position is a jump, so nobody sees it glide there. */
  teleported(entity: Entity | EntityId): void;
}

export type SystemWorld = ChangeableWorld<Shared>;
export type RuleWorld = ChangeableWorld<Component>;

const FIRST_CAPACITY = 64;
const COUNTER_BITS = 24;
const COUNTER_LIMIT = 2 ** COUNTER_BITS;

class Handle implements Entity {
  constructor(
    private readonly world: World,
    readonly slot: number,
  ) {}
  get id(): EntityId {
    return this.world.ids.array[this.slot];
  }
  get owner(): PlayerId | null {
    return this.world.owners.array[this.slot] || null;
  }
  get prefab(): string {
    return this.world.game.prefabs[this.world.prefabs.array[this.slot]].name;
  }
}

/**
 * One world: every entity's numbers in one block of memory, so copying it is
 * a copy of bytes. Ids say in their top byte for whom an entity was made and
 * count up from there, so a player's machine and the authority name the same
 * new entity alike.
 */
export class World implements RuleWorld {
  tick = 0;
  players: readonly Player[] = [];
  /** For whom entities are made now: the player whose system runs, or 0. */
  spawningFor = 0;

  readonly ids = createColumn("u32");
  readonly owners = createColumn("u8");
  readonly prefabs = createColumn("u8");
  readonly jumps = createColumn("u8");
  readonly stores: readonly RowStore[];

  private readonly order = createColumn("u32");
  private readonly storeOf = new Map<Component | Facts, RowStore>();
  private readonly columns: readonly Column[];
  private readonly counters = new Uint32Array(256);
  private readonly leaving = new Set<number>();
  private readonly slots = new Map<EntityId, number>();
  private readonly handles: Handle[] = [];
  private readonly Handle: typeof Handle;
  private bytes: Uint8Array = new Uint8Array(0);
  private capacity = 0;
  private count = 0;

  constructor(readonly game: Game) {
    this.stores = game.world.map((declaration) => new RowStore(declaration));
    for (const store of this.stores) this.storeOf.set(store.declaration, store);
    this.columns = [
      this.ids,
      this.owners,
      this.prefabs,
      this.jumps,
      this.order,
      ...this.stores.flatMap((store) => store.columns),
    ];
    this.Handle = class extends Handle {};
    for (const store of this.stores) {
      if (!store.has) continue;
      const has = store.has;
      Object.defineProperty(this.Handle.prototype, store.name, {
        get(this: Handle) {
          return has.array[this.slot] ? store.row(this.slot) : undefined;
        },
      });
    }
    this.resize(FIRST_CAPACITY);
    for (const store of this.stores) if (!store.has) store.start(0);
  }

  /** Slots of the living entities in the order of their ids. */
  *living(): Generator<number> {
    for (let index = 0; index < this.count; index += 1)
      yield this.order.array[index];
  }

  player(id: PlayerId | null): Player | undefined {
    return this.players.find((player) => player.id === id);
  }

  each<const C extends readonly Component[]>(
    ...components: C
  ): With<C[number]>[] {
    const presence = components.map((component) => this.presenceOf(component));
    const found: Handle[] = [];
    for (let index = 0; index < this.count; index += 1) {
      const slot = this.order.array[index];
      if (this.leaving.size > 0 && this.leaving.has(slot)) continue;
      let carries = true;
      for (const has of presence)
        if (has.array[slot] === 0) {
          carries = false;
          break;
        }
      if (carries) found.push(this.handle(slot));
    }
    return found as unknown as With<C[number]>[];
  }

  get<const C extends readonly Component[]>(
    entity: EntityId | null,
    ...components: C
  ): With<C[number]> | undefined {
    const slot = entity === null ? undefined : this.slotOf(entity);
    if (slot === undefined) return undefined;
    for (const component of components)
      if (this.presenceOf(component).array[slot] === 0) return undefined;
    return this.handle(slot) as unknown as With<C[number]>;
  }

  facts<F extends Fields>(facts: Facts<string, F>): Row<F> {
    return this.store(facts).row(0) as unknown as Row<F>;
  }

  spawn<C extends Component>(
    prefab: Prefab<C>,
    values: {
      readonly owner?: PlayerId | null;
    } & Initial<C> = {} as Initial<C>,
  ): With<C> {
    const prefabIndex = this.game.prefabs.indexOf(prefab);
    if (prefabIndex < 0)
      throw new Error(`The game does not list the prefab ${prefab.name}.`);
    const slot = this.place(this.nextId());
    this.owners.array[slot] = values.owner ?? 0;
    this.prefabs.array[slot] = prefabIndex;
    this.jumps.array[slot] = 0;
    for (const component of prefab.components) {
      const { name } = component;
      this.presenceOf(component).array[slot] = 1;
      this.store(component).start(
        slot,
        (prefab.initial as Record<string, object | undefined>)[name],
        (values as Record<string, object | undefined>)[name],
      );
    }
    return this.handle(slot) as unknown as With<C>;
  }

  remove(entity: Entity | EntityId): void {
    const slot = this.slotOf(idOf(entity));
    if (slot !== undefined) this.leaving.add(slot);
  }

  add<C extends Component>(
    entity: Entity | EntityId,
    component: C,
    values?: Partial<ReadonlyRow<C["fields"]>>,
  ): With<C> {
    const slot = this.requireSlot(entity);
    this.presenceOf(component).array[slot] = 1;
    this.store(component).start(slot, values);
    return this.handle(slot) as unknown as With<C>;
  }

  drop(entity: Entity | EntityId, component: Component): void {
    this.presenceOf(component).array[this.requireSlot(entity)] = 0;
  }

  teleported(entity: Entity | EntityId): void {
    this.jumps.array[this.requireSlot(entity)] += 1;
  }

  /** The slot of a living entity. */
  slotOf(id: EntityId): number | undefined {
    const slot = this.slots.get(id);
    return slot === undefined || this.leaving.has(slot) ? undefined : slot;
  }

  /** Frees what was removed; rows handed out before stay readable until then. */
  sweep(): void {
    if (this.leaving.size === 0) return;
    let kept = 0;
    for (let index = 0; index < this.count; index += 1) {
      const slot = this.order.array[index];
      if (!this.leaving.has(slot)) {
        this.order.array[kept] = slot;
        kept += 1;
        continue;
      }
      this.slots.delete(this.ids.array[slot]);
      this.ids.array[slot] = 0;
      for (const store of this.stores) {
        if (!store.has) continue;
        store.has.array[slot] = 0;
        for (const field of store.fields) field.plain[slot] = undefined;
      }
    }
    this.count = kept;
    this.leaving.clear();
  }

  /** Becomes an exact copy of another world of the same game. */
  copy(from: World): void {
    if (this.capacity !== from.capacity) this.resize(from.capacity);
    this.bytes.set(from.bytes);
    this.counters.set(from.counters);
    this.tick = from.tick;
    this.players = from.players;
    this.count = from.count;
    this.leaving.clear();
    this.slots.clear();
    for (const slot of this.living())
      this.slots.set(this.ids.array[slot], slot);
    this.stores.forEach((store, index) =>
      store.fields.forEach((field, position) => {
        if (field.spec.kind === "plain")
          field.plain = [...from.stores[index].fields[position].plain];
      }),
    );
  }

  /**
   * Shows the world somewhere between two others: `amount` from 0 to 1 on the
   * way from `before` to `after`. What appeared, jumped or changes at once
   * stands as it is in `after`.
   */
  blend(before: World, after: World, amount: number): void {
    this.copy(after);
    if (amount >= 1) return;
    for (const store of this.stores)
      for (const field of store.fields)
        for (const [index, column] of field.columns.entries()) {
          if (column.blend === "step") continue;
          const old =
            before.stores[this.stores.indexOf(store)].fields[
              store.fields.indexOf(field)
            ].columns[index];
          if (!store.has) mix(column, old, 0, 0, amount);
          else
            for (const slot of this.living()) {
              const oldSlot = before.slotOf(this.ids.array[slot]);
              if (
                oldSlot !== undefined &&
                store.has.array[slot] === 1 &&
                before.stores[this.stores.indexOf(store)].has!.array[
                  oldSlot
                ] === 1 &&
                before.jumps.array[oldSlot] === this.jumps.array[slot]
              )
                mix(column, old, slot, oldSlot, amount);
            }
        }
  }

  /** A number that two worlds share exactly when they hold the same things. */
  hash(): number {
    let hash = 0x811c9dc5;
    const add = (value: number) => {
      hash = Math.imul(hash ^ value, 0x01000193) >>> 0;
      hash ^= hash >>> 15;
    };
    const addText = (text: string) => {
      for (let index = 0; index < text.length; index += 1)
        add(text.charCodeAt(index));
    };
    const addRow = (store: RowStore, slot: number) => {
      for (const field of store.fields) {
        for (const column of field.columns)
          add(
            column.kind === "f32"
              ? floatBits(column.array[slot])
              : column.array[slot],
          );
        if (field.spec.kind === "plain")
          addText(JSON.stringify(field.plain[slot]) ?? "");
      }
    };
    add(this.tick);
    addText(JSON.stringify(this.players));
    for (const store of this.stores) if (!store.has) addRow(store, 0);
    for (const slot of this.living()) {
      add(this.ids.array[slot]);
      add(this.owners.array[slot]);
      add(this.prefabs.array[slot]);
      this.stores.forEach((store, index) => {
        if (store.has?.array[slot] !== 1) return;
        add(index);
        addRow(store, slot);
      });
    }
    return hash >>> 0;
  }

  /** The whole world as plain data, for agents, tests and tools. */
  toJSON(): WorldDescription {
    const rowsAt = (slot: number, facts: boolean) =>
      Object.fromEntries(
        this.stores
          .filter((store) =>
            facts ? !store.has : store.has?.array[slot] === 1,
          )
          .map((store) => [
            store.name,
            JSON.parse(JSON.stringify(store.row(slot))) as unknown,
          ]),
      );
    return {
      tick: this.tick,
      players: this.players,
      facts: rowsAt(0, true),
      entities: [...this.living()].map((slot) => {
        const { id, owner, prefab } = this.handle(slot);
        return { id, owner, prefab, ...rowsAt(slot, false) };
      }),
    };
  }

  private store(declaration: Component | Facts): RowStore {
    const store = this.storeOf.get(declaration);
    if (!store)
      throw new Error(`The game's world does not list ${declaration.name}.`);
    return store;
  }

  private presenceOf(component: Component): Column {
    const { has } = this.store(component);
    if (!has)
      throw new Error(`${component.name} are facts: read world.facts(...).`);
    return has;
  }

  private handle(slot: number): Handle {
    return (this.handles[slot] ??= new this.Handle(this, slot));
  }

  private requireSlot(entity: Entity | EntityId): number {
    const slot = this.slotOf(idOf(entity));
    if (slot === undefined)
      throw new Error(`Entity ${idOf(entity)} is no longer in the world.`);
    return slot;
  }

  private nextId(): EntityId {
    const lane = this.spawningFor;
    for (;;) {
      this.counters[lane] = (this.counters[lane] + 1) % COUNTER_LIMIT;
      const id = lane * COUNTER_LIMIT + this.counters[lane];
      if (this.counters[lane] !== 0 && !this.slots.has(id)) return id;
    }
  }

  private place(id: EntityId): number {
    if (this.count === this.capacity) this.resize(this.capacity * 2);
    const slot = this.ids.array.indexOf(0);
    this.ids.array[slot] = id;
    this.slots.set(id, slot);
    let index = this.count;
    while (index > 0 && this.ids.array[this.order.array[index - 1]] > id) {
      this.order.array[index] = this.order.array[index - 1];
      index -= 1;
    }
    this.order.array[index] = slot;
    this.count += 1;
    return slot;
  }

  private resize(capacity: number): void {
    const before = this.columns.map((column) => column.array);
    this.bytes = layColumns(this.columns, capacity);
    this.columns.forEach((column, index) => {
      const old = before[index];
      column.array.set(old.subarray(0, column.array.length));
    });
    this.capacity = capacity;
  }
}

export interface WorldDescription {
  tick: number;
  players: readonly Player[];
  facts: Record<string, unknown>;
  entities: ({
    id: EntityId;
    owner: PlayerId | null;
    prefab: string;
  } & Record<string, unknown>)[];
}

const idOf = (entity: Entity | EntityId): EntityId =>
  typeof entity === "number" ? entity : entity.id;

const floatScratch = new Float32Array(1);
const floatScratchBits = new Uint32Array(floatScratch.buffer);
const floatBits = (value: number): number => {
  floatScratch[0] = value;
  return floatScratchBits[0];
};

const TURN = Math.PI * 2;

const mix = (
  target: Column,
  old: Column,
  slot: number,
  oldSlot: number,
  amount: number,
): void => {
  const from = old.array[oldSlot];
  let distance = target.array[slot] - from;
  if (target.blend === "turn") distance -= TURN * Math.round(distance / TURN);
  target.array[slot] = from + distance * amount;
};
