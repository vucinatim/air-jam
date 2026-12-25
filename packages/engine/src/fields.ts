import type { z } from "zod";
import { ownJson } from "./owned";

/** A seated player's number, from 1 to 255. */
export type PlayerId = number;
/** An entity's id. Store ids in fields, never the entity itself. */
export type EntityId = number;

export type Vec2 = { x: number; y: number };
export type Vec3 = { x: number; y: number; z: number };

/**
 * How a field is shown between two steps: gliding, turning the short way
 * round, changing at once, or a step something began, once that step is shown.
 */
export type Blend = "glide" | "turn" | "step" | "since";

export type FieldSpec =
  | { kind: "number"; whole: boolean; blend: Blend; initial: number }
  | { kind: "stopwatch"; initial: number }
  | { kind: "flag"; initial: boolean }
  | { kind: "choice"; options: readonly string[]; initial: string }
  | { kind: "reference" }
  | {
      kind: "vector";
      axes: readonly string[];
      initial: Vec2 | Vec3;
      /** Whether it says where the entity is. */
      place: boolean;
    }
  | { kind: "plain"; schema: z.ZodType; initial: unknown };

declare const fieldValue: unique symbol;

/** One declared value of a component. */
export interface Field<out Value = unknown> {
  readonly spec: FieldSpec;
  readonly [fieldValue]?: Value;
}

export type Fields = Readonly<Record<string, Field>>;
export type ValueOf<F> = F extends Field<infer Value> ? Value : never;

const field = <Value>(spec: FieldSpec): Field<Value> => ({ spec });

/** A number with a fraction, kept in 32 bits: what is stored is exactly what travels. */
export const float = (initial = 0) =>
  field<number>({ kind: "number", whole: false, blend: "glide", initial });

/** A direction in radians, which turns the short way round when it is shown. */
export const angle = (initial = 0) =>
  field<number>({ kind: "number", whole: false, blend: "turn", initial });

/** A whole number: health, a score, a step count. */
export const int = (initial = 0) =>
  field<number>({ kind: "number", whole: true, blend: "step", initial });

/**
 * Seconds since something began: a swing, a dash, the last hit. Set it to 0
 * when it begins and only read it after that; it runs by itself and is sent
 * once. It reads `Infinity` until it is first set, so `rest < 0.4` is false.
 * In a picture it runs smoothly at the moment the entity is shown at.
 */
export const stopwatch = () =>
  field<number>({ kind: "stopwatch", initial: Number.POSITIVE_INFINITY });

export const flag = (initial = false) =>
  field<boolean>({ kind: "flag", initial });

/** One of a few names, starting at the first. */
export const oneOf = <const Options extends readonly [string, ...string[]]>(
  ...options: Options
) => field<Options[number]>({ kind: "choice", options, initial: options[0] });

export const vec2 = (x = 0, y = 0) =>
  field<Vec2>({
    kind: "vector",
    axes: ["x", "y"],
    initial: { x, y },
    place: false,
  });

export const vec3 = (x = 0, y = 0, z = 0) =>
  field<Vec3>({
    kind: "vector",
    axes: ["x", "y", "z"],
    initial: { x, y, z },
    place: false,
  });

/**
 * Where an entity is. The engine reads it to know what is near a player: a
 * ball beside them answers at once, one beside a rival moves with the rival.
 */
export const position2 = (x = 0, y = 0) =>
  field<Vec2>({
    kind: "vector",
    axes: ["x", "y"],
    initial: { x, y },
    place: true,
  });

/** Where an entity is, in three dimensions; see `position2`. */
export const position3 = (x = 0, y = 0, z = 0) =>
  field<Vec3>({
    kind: "vector",
    axes: ["x", "y", "z"],
    initial: { x, y, z },
    place: true,
  });

/** A player, or null. */
export const player = () => field<PlayerId | null>({ kind: "reference" });

/** Another entity's id, or null. It may be gone by the time you look it up. */
export const entity = () => field<EntityId | null>({ kind: "reference" });

type DeepReadonly<T> = T extends (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/**
 * Slow, irregular data such as a name or a quiz question. It is replaced
 * whole, never changed in place, and travels only when it was replaced.
 */
export const plain = <Schema extends z.ZodType>(
  schema: Schema,
  initial: z.input<Schema>,
) =>
  field<DeepReadonly<z.output<Schema>>>({
    kind: "plain",
    schema,
    initial: ownJson(schema.parse(initial), "The first value"),
  });
