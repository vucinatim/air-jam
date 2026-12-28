import type { Component, Facts } from "./declarations";
import type { Blend, FieldSpec, Vec3 } from "./fields";
import { ownJson } from "./owned";

type ColumnArray = Float32Array | Int32Array | Uint32Array | Uint8Array;
type ColumnKind = "f32" | "i32" | "u32" | "u8";

/** One flat array of one part of one field, a cell per entity slot. */
export interface Column {
  readonly kind: ColumnKind;
  readonly blend: Blend;
  readonly single: boolean;
  /** See `Fineness`. */
  readonly grain: number | null;
  array: ColumnArray;
}

const arrayOf = {
  f32: Float32Array,
  i32: Int32Array,
  u32: Uint32Array,
  u8: Uint8Array,
} as const;

export const columnCell = (kind: ColumnKind): number => (kind === "u8" ? 1 : 4);

export const createColumn = (
  kind: ColumnKind,
  {
    blend = "step",
    single = false,
    grain = null,
  }: { blend?: Blend; single?: boolean; grain?: number | null } = {},
): Column => ({ kind, blend, single, grain, array: new arrayOf[kind](0) });

/** Points every column at its part of one buffer sized for `capacity` slots. */
export const layColumns = (
  columns: readonly Column[],
  capacity: number,
): Uint8Array => {
  const lengthOf = (column: Column) => (column.single ? 1 : capacity);
  const wide = columns.filter((column) => column.kind !== "u8");
  const narrow = columns.filter((column) => column.kind === "u8");
  const ordered = [...wide, ...narrow];
  const buffer = new ArrayBuffer(
    ordered.reduce(
      (size, column) => size + lengthOf(column) * columnCell(column.kind),
      0,
    ),
  );
  let offset = 0;
  for (const column of ordered) {
    const length = lengthOf(column);
    column.array = new arrayOf[column.kind](buffer, offset, length);
    offset += length * columnCell(column.kind);
  }
  return new Uint8Array(buffer);
};

export interface StoredField {
  readonly name: string;
  readonly spec: FieldSpec;
  /** The field's columns; none for plain data, which has `plain` instead. */
  readonly columns: readonly Column[];
  plain: unknown[];
  /** The vectors lent out, by slot. */
  readonly vectors: (Row | undefined)[];
}

const columnsOf = (spec: FieldSpec, single: boolean): Column[] => {
  switch (spec.kind) {
    case "number":
      return [
        createColumn(spec.whole ? "i32" : "f32", {
          blend: spec.blend,
          single,
          grain: spec.grain,
        }),
      ];
    case "stopwatch":
      return [createColumn("i32", { single })];
    case "flag":
    case "choice":
      return [createColumn("u8", { single })];
    case "reference":
      return [createColumn("u32", { single })];
    case "vector":
      return spec.axes.map(() =>
        createColumn("f32", { blend: "glide", single, grain: spec.grain }),
      );
    case "plain":
      return [];
  }
};

const finite = (value: unknown, path: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(
      `${path} takes a finite number, not ${String(value)}. A vector is copied as { x: v.x, y: v.y }, not spread.`,
    );
  return value;
};

/** Whether a world can be changed now: only while its own step's code runs. */
export interface Gate {
  open: boolean;
}

/** Notes which entities change while someone is watching. */
export class Touches {
  watching = false;
  readonly slots = new Set<number>();

  constructor(readonly gate: Gate) {}

  note(slot: number): void {
    if (this.watching) this.slots.add(slot);
  }
}

/** The step each entity stands at: everywhere the world's own, but not in a picture. */
export class Moments {
  /** Steps with their fraction. */
  world = 0;
  private others: number | null = null;
  private readonly slots = new Map<number, number>();

  constructor(
    readonly stepsPerSecond: number,
    /** Steps the slower clock has lost up to a moment. */
    readonly lost: (moment: number) => number = () => 0,
  ) {}

  at(slot: number | null): number {
    return slot === null ? this.world : (this.slots.get(slot) ?? this.rest);
  }

  set(slot: number, moment: number): void {
    this.slots.set(slot, moment);
  }

  /** Everything but what is said otherwise after this stands at a moment, while the world's facts stay at theirs. */
  entitiesAt(moment: number): void {
    this.others = moment;
    if (this.slots.size > 0) this.slots.clear();
  }

  /** The moment of what no other is known for. */
  get rest(): number {
    return this.others ?? this.world;
  }

  /** Everything stands at one moment again. */
  allAt(moment: number): void {
    this.world = moment;
    this.others = null;
    if (this.slots.size > 0) this.slots.clear();
  }
}

/** Stored for a stopwatch that was never set. */
const NEVER = -0x80000000;

const SLOT = Symbol("slot");

const COPIED = Symbol("copied");
const refusal: PropertyDescriptor = {
  enumerable: true,
  get() {
    throw new Error(
      "An entity and its components are lent, and a copy of one by { ...it } or Object.assign holds none of its fields. Name the fields you need: { health: it.health }.",
    );
  },
};

/** Has whoever copies something lent hear of it: its fields are read through its prototype, so a copy would be silently empty. */
export const refuseCopies = (lent: object): void => {
  Object.defineProperty(lent, COPIED, refusal);
};

/** In place of a slot once the entity a row was lent for is gone. */
const NOWHERE = -1;

/**
 * What one entity has of one component, read from and written to its columns.
 * It is lent: once the entity is gone it holds nothing and refuses writes.
 */
class Row {
  /** Not a name, so that no field of a game can meet it. */
  [SLOT]: number;

  constructor(slot: number) {
    this[SLOT] = slot;
    refuseCopies(this);
  }
}

type Accessor = {
  get: (this: Row) => unknown;
  set: (this: Row, value: never) => void;
};

const defineAccessors = (
  target: new (slot: number) => Row,
  accessors: Record<string, Accessor>,
) => {
  for (const [name, accessor] of Object.entries(accessors))
    Object.defineProperty(target.prototype, name, {
      enumerable: true,
      ...accessor,
    });
  Object.defineProperty(target.prototype, "toJSON", {
    value(this: Record<string, unknown>) {
      return Object.fromEntries(
        Object.keys(accessors).map((name) => [name, this[name]]),
      );
    },
  });
};

const requireWritable = (slot: number, { gate }: Touches): void => {
  if (!gate.open)
    throw new Error(
      "A world is changed only by the code of its own step, while that runs.",
    );
  if (slot === NOWHERE) throw new Error("The entity this belonged to is gone.");
};

const writeCell = (
  column: Column,
  slot: number,
  value: number,
  touches: Touches,
): void => {
  requireWritable(slot, touches);
  const { grain } = column;
  const before = column.array[slot];
  column.array[slot] = grain ? Math.round(value / grain) * grain : value;
  if (column.array[slot] !== before) touches.note(slot);
};

const vectorAccessor = (
  { spec, columns, vectors }: StoredField,
  path: string,
  touches: Touches,
): Accessor => {
  const axes = (spec as Extract<FieldSpec, { kind: "vector" }>).axes;
  class Vector extends Row {}
  defineAccessors(
    Vector,
    Object.fromEntries(
      axes.map((axis, index) => {
        const column = columns[index];
        const partPath = `${path}.${axis}`;
        return [
          axis,
          {
            get() {
              return column.array[this[SLOT]];
            },
            set(value: unknown) {
              writeCell(column, this[SLOT], finite(value, partPath), touches);
            },
          } satisfies Accessor,
        ];
      }),
    ),
  );
  return {
    get() {
      const slot = this[SLOT];
      if (slot === NOWHERE) return undefined;
      return (vectors[slot] ??= new Vector(slot));
    },
    set(value: Vec3) {
      const parts = axes.map((axis) =>
        finite(value[axis as keyof Vec3], `${path}.${axis}`),
      );
      for (let index = 0; index < parts.length; index += 1)
        writeCell(columns[index], this[SLOT], parts[index], touches);
    },
  };
};

/** A stopwatch keeps the step it began at on everybody's clock, and only reads slower. */
const slowStopwatch = (
  column: Column,
  path: string,
  touches: Touches,
  moments: Moments,
  single: boolean,
): Accessor => {
  const ranFrom = (began: number, moment: number) =>
    moment - began - moments.lost(moment) + moments.lost(began);
  return {
    get() {
      const began = column.array[this[SLOT]];
      if (began === NEVER) return Number.POSITIVE_INFINITY;
      const moment = moments.at(single ? null : this[SLOT]);
      return Math.max(0, ranFrom(began, moment)) / moments.stepsPerSecond;
    },
    set(value: unknown) {
      if (value === Number.POSITIVE_INFINITY)
        return writeCell(column, this[SLOT], NEVER, touches);
      const moment = moments.at(single ? null : this[SLOT]);
      const wanted = finite(value, path) * moments.stepsPerSecond;
      let late = moment;
      let early = moment - wanted - (wanted > 0 ? moments.lost(moment) : 0);
      while (late - early > 0.5) {
        const middle = (late + early) / 2;
        if (ranFrom(middle, moment) > wanted) early = middle;
        else late = middle;
      }
      writeCell(column, this[SLOT], Math.round(late), touches);
    },
  };
};

const accessorOf = (
  stored: StoredField,
  path: string,
  touches: Touches,
  moments: Moments,
  single: boolean,
): Accessor => {
  const { spec, columns } = stored;
  const [column] = columns;
  switch (spec.kind) {
    case "number":
      return {
        get() {
          return column.array[this[SLOT]];
        },
        set(value: unknown) {
          const number = finite(value, path);
          if (spec.whole && number !== (number | 0))
            throw new Error(`${path} takes a whole number, not ${number}.`);
          writeCell(column, this[SLOT], number, touches);
        },
      };
    case "stopwatch":
      if (spec.slows)
        return slowStopwatch(column, path, touches, moments, single);
      return {
        get() {
          const began = column.array[this[SLOT]];
          if (began === NEVER) return Number.POSITIVE_INFINITY;
          const moment = moments.at(single ? null : this[SLOT]);
          return Math.max(0, moment - began) / moments.stepsPerSecond;
        },
        set(value: unknown) {
          const began =
            value === Number.POSITIVE_INFINITY
              ? NEVER
              : Math.round(
                  moments.at(single ? null : this[SLOT]) -
                    finite(value, path) * moments.stepsPerSecond,
                );
          writeCell(column, this[SLOT], began, touches);
        },
      };
    case "flag":
      return {
        get() {
          return column.array[this[SLOT]] === 1;
        },
        set(value: unknown) {
          writeCell(column, this[SLOT], value ? 1 : 0, touches);
        },
      };
    case "choice":
      return {
        get() {
          return spec.options[column.array[this[SLOT]]];
        },
        set(value: string) {
          const index = spec.options.indexOf(value);
          if (index < 0)
            throw new Error(
              `${path} is one of ${spec.options.join(", ")}, not ${String(value)}.`,
            );
          writeCell(column, this[SLOT], index, touches);
        },
      };
    case "reference":
      return {
        get() {
          return column.array[this[SLOT]] || null;
        },
        set(value: unknown) {
          writeCell(
            column,
            this[SLOT],
            value === null ? 0 : finite(value, path),
            touches,
          );
        },
      };
    case "vector":
      return vectorAccessor(stored, path, touches);
    case "plain":
      return {
        get() {
          return stored.plain[this[SLOT]];
        },
        set(value: unknown) {
          requireWritable(this[SLOT], touches);
          stored.plain[this[SLOT]] = ownJson(spec.schema.parse(value), path);
          touches.note(this[SLOT]);
        },
      };
  }
};

/** The stored fields of one component or of facts, and a stable row for each slot. */
export class RowStore {
  readonly name: string;
  /** Which slots carry the component; facts, being one row, need none. */
  readonly has: Column | null;
  readonly fields: readonly StoredField[];
  private readonly gate: Gate;
  private readonly rows: (Row | undefined)[] = [];
  private readonly OwnRow: new (slot: number) => Row;

  constructor(
    readonly declaration: Component | Facts,
    touches: Touches,
    moments: Moments,
  ) {
    // Facts belong to no entity, so nobody watches them.
    if (declaration.type === "facts") touches = new Touches(touches.gate);
    this.gate = touches.gate;
    const single = declaration.type === "facts";
    this.name = declaration.name;
    this.has = single ? null : createColumn("u8");
    this.fields = Object.entries(declaration.fields).map(
      ([name, { spec }]) => ({
        name,
        spec,
        columns: columnsOf(spec, single),
        plain: [],
        vectors: [],
      }),
    );
    this.OwnRow = class extends Row {};
    defineAccessors(
      this.OwnRow,
      Object.fromEntries(
        this.fields.map((stored) => [
          stored.name,
          accessorOf(
            stored,
            `${this.name}.${stored.name}`,
            touches,
            moments,
            single,
          ),
        ]),
      ),
    );
  }

  get columns(): Column[] {
    return [
      ...(this.has ? [this.has] : []),
      ...this.fields.flatMap((stored) => stored.columns),
    ];
  }

  row(slot: number): Row {
    return (this.rows[slot] ??= new this.OwnRow(slot));
  }

  /** Takes back what was lent of a slot, which goes to another entity. */
  release(slot: number): void {
    for (const lent of [
      this.rows,
      ...this.fields.map(({ vectors }) => vectors),
    ]) {
      if (!lent[slot]) continue;
      lent[slot][SLOT] = NOWHERE;
      lent[slot] = undefined;
    }
  }

  /** Puts a slot at its declared values, then at those given over them. */
  start(slot: number, ...given: (object | undefined)[]): void {
    const { open } = this.gate;
    this.gate.open = true;
    try {
      this.fill(slot, given);
    } finally {
      this.gate.open = open;
    }
  }

  private fill(slot: number, given: (object | undefined)[]): void {
    const row = this.row(slot) as unknown as Record<string, unknown>;
    for (const stored of this.fields)
      if (stored.spec.kind === "plain")
        stored.plain[slot] = stored.spec.initial;
      else
        row[stored.name] =
          stored.spec.kind === "reference" ? null : stored.spec.initial;
    for (const values of given)
      for (const [name, value] of Object.entries(values ?? {})) {
        if (!this.fields.some((stored) => stored.name === name))
          throw new Error(`${this.name} has no field ${name}.`);
        if (value !== undefined) row[name] = value;
      }
  }
}

/** Whether two worlds hold different values in a field. */
export const fieldDiffers = (
  one: StoredField,
  slot: number,
  other: StoredField,
  otherSlot: number,
): boolean =>
  one.spec.kind === "plain"
    ? one.plain[slot] !== other.plain[otherSlot]
    : one.columns.some(
        (column, index) =>
          !Object.is(column.array[slot], other.columns[index].array[otherSlot]),
      );
