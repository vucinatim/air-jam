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
import { Hash } from "./hash";
import {
  createColumn,
  fieldDiffers,
  layColumns,
  Moments,
  refuseCopies,
  RowStore,
  Touches,
  type Column,
  type Gate,
  type StoredField,
} from "./rows";

/** Someone with a seat in the match. */
export interface Player {
  readonly id: PlayerId;
  readonly name: string;
  /** False while their connection is lost and their seat is kept. */
  readonly connected: boolean;
  /** Whether their page said they can see the game and play; see `Session.ready`. */
  readonly ready: boolean;
  /**
   * Whether their connection is too slow just now to play well. Only their own
   * page can tell that from a page that stands still, so it is what that says.
   */
  readonly slow: boolean;
  /** Whether they asked for a pause; see `Session.pause`. */
  readonly paused?: boolean;
  /** Whether they lead the room. */
  readonly leader: boolean;
}

type Shared = Component<string, Fields, "shared">;

/** The world to read. */
export interface ReadWorld<Known extends Component = Shared> {
  readonly tick: number;
  /**
   * Seconds of game time since the match began. In a picture, and in what a
   * player saw, that of the moment the others are shown at.
   */
  readonly time: number;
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
    values?: { readonly owner?: PlayerId | null } & Initial<Extract<C, Known>>,
  ): With<Extract<C, Known>>;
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
export interface RuleWorld extends ChangeableWorld<Component> {
  /**
   * Ends everything for another round: no entities, and all facts as they were
   * declared. The players stay, and so does the time.
   */
  clear(): void;
}

const FIRST_CAPACITY = 64;
const COUNTER_BITS = 24;
const COUNTER_LIMIT = 2 ** COUNTER_BITS;

const WORLD = Symbol("world");
const SLOT = Symbol("slot");

/**
 * An entity as systems hold it. It stays that entity: once its place belongs
 * to another, it carries nothing.
 */
class Handle implements Entity {
  readonly [WORLD]: World;
  readonly [SLOT]: number;
  readonly id: EntityId;

  constructor(world: World, slot: number) {
    this[WORLD] = world;
    this[SLOT] = slot;
    this.id = world.ids.array[slot];
    refuseCopies(this);
  }
  get owner(): PlayerId | null {
    const { ids, owners } = this[WORLD];
    const slot = this[SLOT];
    return (ids.array[slot] === this.id && owners.array[slot]) || null;
  }
  get prefab(): string {
    const world = this[WORLD];
    return world.game.prefabs[world.prefabs.array[this[SLOT]]].name;
  }
}

/**
 * One world: every entity's numbers in one block of memory, so copying it is
 * a copy of bytes. Ids say in their top byte for whom an entity was made and
 * count up from there, so a player's machine and the authority name the same
 * new entity alike.
 */
export class World implements RuleWorld {
  players: readonly Player[] = [];
  /** For whom entities are made now: the player whose system runs, or 0. */
  spawningFor = 0;
  /** Whether this world is worked out on a player's machine, where secrets are not even empty. */
  guessed = false;

  private readonly gate: Gate = { open: false };
  readonly touches = new Touches(this.gate);
  readonly moments: Moments;
  readonly ids = createColumn("u32");
  readonly owners = createColumn("u8");
  readonly prefabs = createColumn("u8");
  readonly jumps = createColumn("u8");
  readonly stores: readonly RowStore[];

  /**
   * Goes up with every step, and with what commands and players change while
   * the match stands and no time passes. It names a snapshot; the tick only
   * says what time it is.
   */
  revision = 0;

  private step = 0;
  private readonly order = createColumn("u32");
  private readonly places: readonly {
    has: Column;
    columns: readonly Column[];
  }[];
  private readonly storeOf = new Map<Component | Facts, RowStore>();
  private readonly columns: readonly Column[];
  /** The fields that hold plain data, which lies outside the block of memory. */
  private readonly plains: readonly StoredField[];
  private readonly counters = new Uint32Array(256);
  private readonly leaving = new Set<number>();
  private readonly slots = new Map<EntityId, number>();
  private readonly handles: Handle[] = [];
  private readonly Handle: typeof Handle;
  private bytes: Uint8Array = new Uint8Array(0);
  /** The same memory once more, to compare whole columns bit by bit. */
  private bits: readonly (Uint32Array | Uint8Array)[] = [];
  private count = 0;
  private slotsMade = 0;

  constructor(readonly game: Game) {
    const { slowed } = game;
    this.moments = new Moments(
      game.stepsPerSecond,
      slowed && ((moment) => slowed(this, moment)),
    );
    this.stores = game.world.map(
      (declaration) => new RowStore(declaration, this.touches, this.moments),
    );
    for (const store of this.stores) this.storeOf.set(store.declaration, store);
    this.columns = [
      this.ids,
      this.owners,
      this.prefabs,
      this.jumps,
      this.order,
      ...this.stores.flatMap((store) => store.columns),
    ];
    this.plains = this.stores.flatMap(({ fields }) =>
      fields.filter(({ spec }) => spec.kind === "plain"),
    );
    this.places = this.stores.flatMap(({ has, fields }) =>
      fields.flatMap(({ spec, columns }) =>
        has && spec.kind === "vector" && spec.place ? [{ has, columns }] : [],
      ),
    );
    const { ids } = this;
    this.Handle = class extends Handle {};
    for (const store of this.stores) {
      if (!store.has) continue;
      const { has } = store;
      Object.defineProperty(this.Handle.prototype, store.name, {
        get(this: Handle) {
          const slot = this[SLOT];
          return has.array[slot] === 1 && ids.array[slot] === this.id
            ? store.row(slot)
            : undefined;
        },
      });
    }
    this.resize(FIRST_CAPACITY);
    for (const store of this.stores) if (!store.has) store.start(0);
  }

  get tick(): number {
    return this.step;
  }

  set tick(tick: number) {
    this.step = tick;
    this.moments.allAt(tick);
  }

  get time(): number {
    return this.moments.rest / this.game.stepsPerSecond;
  }

  /** Stands at a step, but shows its entities as they were at another moment. */
  showsAt(tick: number, moment: number): void {
    this.tick = tick;
    this.moments.entitiesAt(moment);
  }

  /** Says at which moment one entity is shown. */
  showEntityAt(slot: number, moment: number): void {
    this.moments.set(slot, moment);
  }

  /** Lets a step's own code change the world, for as long as `run` runs. */
  change<Result>(run: () => Result): Result {
    this.gate.open = true;
    try {
      return run();
    } finally {
      this.gate.open = false;
    }
  }

  private requireOpen(): void {
    if (!this.gate.open)
      throw new Error(
        "A world is changed only by the code of its own step, while that runs.",
      );
  }

  /** Slots of the living entities in the order of their ids. Lent until one comes or goes. */
  living(): Uint32Array {
    return (this.order.array as Uint32Array).subarray(0, this.count);
  }

  /** Where an entity is, one number per axis, or null when nothing says. */
  placeOf(slot: number): readonly number[] | null {
    for (const { has, columns } of this.places)
      if (has.array[slot] === 1)
        return columns.map((column) => column.array[slot]);
    return null;
  }

  entityAt(slot: number): Entity {
    return this.handle(slot);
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
    this.requireOpen();
    const prefabIndex = this.game.prefabs.indexOf(prefab);
    if (prefabIndex < 0)
      throw new Error(`The game does not list the prefab ${prefab.name}.`);
    const slot = this.place(this.nextId());
    this.owners.array[slot] = values.owner ?? 0;
    this.prefabs.array[slot] = prefabIndex;
    this.jumps.array[slot] = 0;
    for (const component of prefab.components) {
      if (this.guessed && component.knownTo === "authority") continue;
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
    this.requireOpen();
    const slot = this.slotOf(idOf(entity));
    if (slot !== undefined) this.leaving.add(slot);
  }

  add<C extends Component>(
    entity: Entity | EntityId,
    component: C,
    values?: Partial<ReadonlyRow<C["fields"]>>,
  ): With<C> {
    this.requireOpen();
    const slot = this.requireSlot(entity);
    this.presenceOf(component).array[slot] = 1;
    this.store(component).start(slot, values);
    return this.handle(slot) as unknown as With<C>;
  }

  drop(entity: Entity | EntityId, component: Component): void {
    this.requireOpen();
    this.presenceOf(component).array[this.requireSlot(entity)] = 0;
  }

  teleported(entity: Entity | EntityId): void {
    this.requireOpen();
    this.jumps.array[this.requireSlot(entity)] += 1;
  }

  clear(): void {
    this.requireOpen();
    for (const slot of this.living()) this.leaving.add(slot);
    for (const store of this.stores) if (!store.has) store.start(0);
  }

  /** Like `remove`, for what a snapshot says is gone. */
  removeId(id: EntityId): void {
    const slot = this.slotOf(id);
    if (slot !== undefined) this.leaving.add(slot);
  }

  removeAt(slot: number): void {
    this.leaving.add(slot);
  }

  /** Leaves only what a player may know, worked out for a world with the same slots. */
  keepKnown({ capacity, entities, data }: Knowledge): void {
    this.stores.forEach((store, index) => {
      if (!store.has) {
        if (data[index * capacity] === 0) store.start(0);
        return;
      }
      for (const slot of this.living())
        if (data[index * capacity + slot] === 0) store.has.array[slot] = 0;
    });
    for (const slot of this.living())
      if (entities[slot] === 0) this.leaving.add(slot);
    this.sweep();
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
        store.release(slot);
        for (const field of store.fields) field.plain[slot] = undefined;
      }
    }
    this.count = kept;
    this.leaving.clear();
  }

  /** Becomes an exact copy of another world of the same game. */
  copy(from: World): void {
    this.unfold(from.lent());
  }

  /** The world as bare memory, a small part of what a whole one takes; `unfold` makes a world of it again. */
  fold(into?: FoldedWorld): FoldedWorld {
    const lent = this.lent();
    const fits = into?.bytes.byteLength === this.bytes.byteLength;
    const bytes = fits ? into.bytes : new Uint8Array(this.bytes.byteLength);
    bytes.set(this.bytes);
    return {
      ...lent,
      bytes,
      counters: lent.counters.slice(),
      plain: lent.plain.map((values) => values.slice()),
    };
  }

  private lent(): FoldedWorld {
    return {
      tick: this.tick,
      revision: this.revision,
      players: this.players,
      capacity: this.capacity,
      count: this.count,
      bytes: this.bytes,
      counters: this.counters,
      plain: this.plains.map(({ plain }) => plain),
    };
  }

  /** Becomes the world that was folded. */
  unfold(from: FoldedWorld): void {
    const mine = this.ids.array;
    // Ids lie at the very start of the memory.
    const theirs = new Uint32Array(
      from.bytes.buffer,
      from.bytes.byteOffset,
      from.capacity,
    );
    const changed: number[] = [];
    // One of them may have more slots than the other, and what is beyond it is empty.
    const most = Math.max(this.capacity, from.capacity);
    for (let slot = 0; slot < most; slot += 1) {
      const id = mine[slot] ?? 0;
      if (id === (theirs[slot] ?? 0)) continue;
      changed.push(slot);
      if (id === 0) continue;
      this.slots.delete(id);
      for (const store of this.stores) if (store.has) store.release(slot);
    }
    if (this.capacity !== from.capacity) this.resize(from.capacity);
    for (const slot of changed)
      if (theirs[slot]) this.slots.set(theirs[slot], slot);
    this.bytes.set(from.bytes);
    this.counters.set(from.counters);
    this.tick = from.tick;
    this.revision = from.revision;
    this.players = from.players;
    this.count = from.count;
    if (this.leaving.size > 0) this.leaving.clear();
    this.plains.forEach((field, index) => {
      field.plain = from.plain[index].slice();
    });
  }

  /**
   * Which slots hold the same entity in exactly the same state in another
   * world: 1 for each. Most of a world stands still, and this looks at whole
   * columns, so whoever compares worlds asks here first.
   */
  sameAs(other: World): Uint8Array {
    const { capacity } = this;
    const same = new Uint8Array(capacity);
    if (other.capacity !== capacity) return same;
    same.fill(1);
    const used =
      1 + this.living().reduce((most, slot) => Math.max(most, slot), -1);
    this.bits.forEach((mine, index) => {
      if (mine.length !== capacity) return;
      if (mine instanceof Uint32Array)
        clearChanged(same, used, mine, other.bits[index] as Uint32Array);
      else clearChanged(same, used, mine, other.bits[index] as Uint8Array);
    });
    this.stores.forEach((store, index) => {
      if (store.has)
        store.fields.forEach(({ spec, plain }, position) => {
          if (spec.kind === "plain")
            clearChanged(
              same,
              used,
              plain,
              other.stores[index].fields[position].plain,
            );
        });
    });
    return same;
  }

  /** Whether another world holds the entity just as this one does. */
  sameEntity(other: World, id: EntityId): boolean {
    const slot = this.slotOf(id);
    const there = other.slotOf(id);
    if (slot === undefined || there === undefined) return slot === there;
    return (
      this.owners.array[slot] === other.owners.array[there] &&
      this.jumps.array[slot] === other.jumps.array[there] &&
      this.stores.every((store, index) => {
        if (!store.has) return true;
        const twin = other.stores[index];
        const carries = store.has.array[slot];
        return (
          carries === twin.has!.array[there] &&
          (carries === 0 ||
            store.fields.every(
              (field, position) =>
                !fieldDiffers(field, slot, twin.fields[position], there),
            ))
        );
      })
    );
  }

  /** Takes over one entity from another world of the same game, whole, and says where it is now. */
  take(from: World, slotThere: number): number {
    const id = from.ids.array[slotThere];
    const slot = this.slots.get(id) ?? this.place(id);
    this.leaving.delete(slot);
    this.owners.array[slot] = from.owners.array[slotThere];
    this.prefabs.array[slot] = from.prefabs.array[slotThere];
    this.jumps.array[slot] = from.jumps.array[slotThere];
    this.stores.forEach((store, index) => {
      if (!store.has) return;
      const other = from.stores[index];
      store.has.array[slot] = other.has!.array[slotThere];
      if (store.has.array[slot] === 0) return;
      store.fields.forEach((field, position) => {
        const otherField = other.fields[position];
        field.columns.forEach((column, part) => {
          column.array[slot] = otherField.columns[part].array[slotThere];
        });
        if (field.spec.kind === "plain")
          field.plain[slot] = otherField.plain[slotThere];
      });
    });
    return slot;
  }

  /** Takes over the facts and players of another world. */
  takeFacts(from: World): void {
    this.players = from.players;
    this.stores.forEach((store, index) => {
      if (store.has) return;
      store.fields.forEach((field, position) => {
        const other = from.stores[index].fields[position];
        field.columns.forEach((column, part) => {
          column.array[0] = other.columns[part].array[0];
        });
        if (field.spec.kind === "plain") field.plain[0] = other.plain[0];
      });
    });
  }

  /** Goes on counting ids for a player where another world stopped. */
  takeCounter(from: World, player: PlayerId): void {
    this.counters[player] = from.counters[player];
  }

  counterOf(player: PlayerId): number {
    return this.counters[player];
  }

  setCounter(player: PlayerId, count: number): void {
    this.counters[player] = count;
  }

  /**
   * Shows the world somewhere between two others: `amount` from 0 to 1 on the
   * way from `before` to `after`, or a little further when nothing newer is
   * known. What changes at once is as in `before` until `after` is reached;
   * what appeared or jumped is as in `after`. `same` is `after.sameAs(before)`.
   */
  blend(
    before: World,
    after: World,
    amount: number,
    same: Uint8Array = after.sameAs(before),
  ): void {
    this.copy(after);
    if (amount === 1 || before === after) return;
    const moment = before.tick + (after.tick - before.tick) * amount;
    this.tick = Math.floor(moment);
    this.moments.allAt(moment);
    this.stores.forEach((store, index) => {
      if (!store.has) this.mixRow(before, index, 0, 0, amount);
    });
    for (const slot of this.living())
      if (same[slot] === 0) this.mixEntity(before, slot, amount);
  }

  /** Takes over one entity from between two other worlds; see `blend`. */
  takeBlend(before: World, after: World, id: EntityId, amount: number): void {
    const there = after.slotOf(id);
    if (there === undefined) return;
    this.take(after, there);
    const slot = this.slots.get(id)!;
    this.moments.set(slot, before.tick + (after.tick - before.tick) * amount);
    if (amount !== 1 && before !== after) this.mixEntity(before, slot, amount);
  }

  private mixEntity(before: World, slot: number, amount: number): void {
    const old = before.slotOf(this.ids.array[slot]);
    if (old === undefined || before.jumps.array[old] !== this.jumps.array[slot])
      return;
    this.stores.forEach((store, index) => {
      if (
        store.has?.array[slot] === 1 &&
        before.stores[index].has!.array[old] === 1
      )
        this.mixRow(before, index, slot, old, amount);
    });
  }

  private mixRow(
    before: World,
    storeIndex: number,
    slot: number,
    oldSlot: number,
    amount: number,
  ): void {
    const { fields } = this.stores[storeIndex];
    const oldFields = before.stores[storeIndex].fields;
    for (let index = 0; index < fields.length; index += 1) {
      const { columns } = fields[index];
      const old = oldFields[index];
      // What changes at once has not changed yet, all of it together: an act
      // must never be seen with the stopwatch of the one before.
      if (amount < 1 && fields[index].spec.kind === "plain")
        fields[index].plain[slot] = old.plain[oldSlot];
      for (let part = 0; part < columns.length; part += 1) {
        const { blend, array } = columns[part];
        if (blend === "glide" || blend === "turn")
          mix(columns[part], old.columns[part], slot, oldSlot, amount);
        else if (amount < 1) array[slot] = old.columns[part].array[oldSlot];
      }
    }
  }

  /** A number that two worlds share exactly when they hold the same and go on the same. */
  hash(): number {
    const hash = new Hash();
    const addRow = (store: RowStore, slot: number) => {
      for (const field of store.fields) {
        for (const column of field.columns)
          hash.add(
            column.kind === "f32"
              ? floatBits(column.array[slot])
              : column.array[slot],
          );
        if (field.spec.kind === "plain")
          hash.text(JSON.stringify(field.plain[slot]));
      }
    };
    hash.add(this.tick).add(this.revision).text(JSON.stringify(this.players));
    for (const made of this.counters) hash.add(made);
    for (const store of this.stores) if (!store.has) addRow(store, 0);
    for (const slot of this.living()) {
      hash
        .add(this.ids.array[slot])
        .add(this.owners.array[slot])
        .add(this.prefabs.array[slot])
        .add(this.jumps.array[slot]);
      this.stores.forEach((store, index) => {
        if (store.has?.array[slot] !== 1) return;
        hash.add(index);
        addRow(store, slot);
      });
    }
    return hash.value;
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
    const known = this.handles[slot];
    if (known?.id === this.ids.array[slot]) return known;
    return (this.handles[slot] = new this.Handle(this, slot));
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

  /** Makes room for an entity by the id it has. It carries nothing yet. */
  place(id: EntityId): number {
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
    this.bits = this.columns
      .filter((column) => column !== this.order)
      .map(({ array: { buffer, byteOffset, length }, kind }) =>
        kind === "u8"
          ? new Uint8Array(buffer, byteOffset, length)
          : new Uint32Array(buffer, byteOffset, length),
      );
    this.slotsMade = capacity;
  }

  /** Slots the world has room for before it grows. */
  get capacity(): number {
    return this.slotsMade;
  }
}

/** All a world holds, without anything to read it by. */
export interface FoldedWorld {
  readonly tick: number;
  readonly revision: number;
  readonly players: readonly Player[];
  readonly capacity: number;
  readonly count: number;
  readonly bytes: Uint8Array;
  readonly counters: Uint32Array;
  readonly plain: readonly (readonly unknown[])[];
}

/** What one player may know of one world: a byte per slot, then per store and slot. */
export interface Knowledge {
  readonly capacity: number;
  /** `[slot]` whether the entity is known at all; facts are always. */
  readonly entities: Uint8Array;
  /** `[store * capacity + slot]` whether that data is known. */
  readonly data: Uint8Array;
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

const clearChanged = <Cells extends ArrayLike<unknown>>(
  same: Uint8Array,
  used: number,
  one: Cells,
  other: Cells,
): void => {
  for (let slot = 0; slot < used; slot += 1)
    if (one[slot] !== other[slot]) same[slot] = 0;
};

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
