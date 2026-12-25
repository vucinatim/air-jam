import type { Component, Facts } from "./declarations";
import type { Blend, FieldSpec, Vec3 } from "./fields";

type ColumnArray = Float32Array | Int32Array | Uint32Array | Uint8Array;
type ColumnKind = "f32" | "i32" | "u32" | "u8";

/** One flat array of one part of one field, a cell per entity slot. */
export interface Column {
  readonly kind: ColumnKind;
  readonly blend: Blend;
  readonly single: boolean;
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
  { blend = "step", single = false }: { blend?: Blend; single?: boolean } = {},
): Column => ({ kind, blend, single, array: new arrayOf[kind](0) });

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
}

const columnsOf = (spec: FieldSpec, single: boolean): Column[] => {
  switch (spec.kind) {
    case "number":
      return [
        createColumn(spec.whole ? "i32" : "f32", { blend: spec.blend, single }),
      ];
    case "stopwatch":
      return [createColumn("i32", { blend: "since", single })];
    case "flag":
    case "choice":
      return [createColumn("u8", { single })];
    case "reference":
      return [createColumn("u32", { single })];
    case "vector":
      return spec.axes.map(() =>
        createColumn("f32", { blend: "glide", single }),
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

const freeze = (value: unknown): unknown => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
};

/** Notes which entities change while someone is watching. */
export class Touches {
  watching = false;
  readonly slots = new Set<number>();

  note(slot: number): void {
    if (this.watching) this.slots.add(slot);
  }
}

/** The step each entity stands at: everywhere the world's own, but not in a picture. */
export class Moments {
  /** Steps with their fraction. */
  world = 0;
  private readonly slots = new Map<number, number>();

  constructor(readonly stepsPerSecond: number) {}

  at(slot: number | null): number {
    return slot === null ? this.world : (this.slots.get(slot) ?? this.world);
  }

  set(slot: number, moment: number): void {
    this.slots.set(slot, moment);
  }

  /** Everything stands at one moment again. */
  allAt(moment: number): void {
    this.world = moment;
    this.slots.clear();
  }
}

/** Stored for a stopwatch that was never set. */
const NEVER = -0x80000000;

/** What a row reads and writes: its slot in the columns of its component. */
class Slot {
  constructor(readonly slot: number) {}
}

type Accessor = {
  get: (this: Slot) => unknown;
  set: (this: Slot, value: never) => void;
};

const defineAccessors = (
  target: { new (slot: number): Slot },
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

const writeCell = (
  column: Column,
  slot: number,
  value: number,
  touches: Touches,
): void => {
  const before = column.array[slot];
  column.array[slot] = value;
  if (column.array[slot] !== before) touches.note(slot);
};

const vectorAccessor = (
  { spec, columns }: StoredField,
  path: string,
  touches: Touches,
): Accessor => {
  const axes = (spec as Extract<FieldSpec, { kind: "vector" }>).axes;
  class Vector extends Slot {}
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
              return column.array[this.slot];
            },
            set(value: unknown) {
              writeCell(column, this.slot, finite(value, partPath), touches);
            },
          } satisfies Accessor,
        ];
      }),
    ),
  );
  const vectors: Vector[] = [];
  return {
    get() {
      return (vectors[this.slot] ??= new Vector(this.slot));
    },
    set(value: Vec3) {
      const parts = axes.map((axis) =>
        finite(value[axis as keyof Vec3], `${path}.${axis}`),
      );
      for (let index = 0; index < parts.length; index += 1)
        writeCell(columns[index], this.slot, parts[index], touches);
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
          return column.array[this.slot];
        },
        set(value: unknown) {
          const number = finite(value, path);
          if (spec.whole && number !== (number | 0))
            throw new Error(`${path} takes a whole number, not ${number}.`);
          writeCell(column, this.slot, number, touches);
        },
      };
    case "stopwatch":
      return {
        get() {
          const began = column.array[this.slot];
          if (began === NEVER) return Number.POSITIVE_INFINITY;
          const moment = moments.at(single ? null : this.slot);
          return Math.max(0, moment - began) / moments.stepsPerSecond;
        },
        set(value: unknown) {
          const began =
            value === Number.POSITIVE_INFINITY
              ? NEVER
              : Math.round(
                  moments.at(single ? null : this.slot) -
                    finite(value, path) * moments.stepsPerSecond,
                );
          writeCell(column, this.slot, began, touches);
        },
      };
    case "flag":
      return {
        get() {
          return column.array[this.slot] === 1;
        },
        set(value: unknown) {
          writeCell(column, this.slot, value ? 1 : 0, touches);
        },
      };
    case "choice":
      return {
        get() {
          return spec.options[column.array[this.slot]];
        },
        set(value: string) {
          const index = spec.options.indexOf(value);
          if (index < 0)
            throw new Error(
              `${path} is one of ${spec.options.join(", ")}, not ${String(value)}.`,
            );
          writeCell(column, this.slot, index, touches);
        },
      };
    case "reference":
      return {
        get() {
          return column.array[this.slot] || null;
        },
        set(value: unknown) {
          writeCell(
            column,
            this.slot,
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
          return stored.plain[this.slot];
        },
        set(value: unknown) {
          stored.plain[this.slot] = freeze(spec.schema.parse(value));
          touches.note(this.slot);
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
  private readonly rows: Slot[] = [];
  private readonly Row: new (slot: number) => Slot;

  constructor(
    readonly declaration: Component | Facts,
    touches: Touches,
    moments: Moments,
  ) {
    // Facts belong to no entity, so nobody watches them.
    if (declaration.type === "facts") touches = new Touches();
    const single = declaration.type === "facts";
    this.name = declaration.name;
    this.has = single ? null : createColumn("u8");
    this.fields = Object.entries(declaration.fields).map(
      ([name, { spec }]) => ({
        name,
        spec,
        columns: columnsOf(spec, single),
        plain: [],
      }),
    );
    this.Row = class extends Slot {};
    defineAccessors(
      this.Row,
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

  row(slot: number): Slot {
    return (this.rows[slot] ??= new this.Row(slot));
  }

  /** Puts a slot at its declared values, then at those given over them. */
  start(slot: number, ...given: (object | undefined)[]): void {
    const row = this.row(slot) as unknown as Record<string, unknown>;
    for (const stored of this.fields)
      if (stored.spec.kind === "plain")
        stored.plain[slot] = freeze(stored.spec.initial);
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
