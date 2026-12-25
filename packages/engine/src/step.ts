import { chanceAt } from "./chance";
import type { Emit, GameEvent, Moment, ReadonlyRow } from "./declarations";
import type { Fields, FieldSpec, PlayerId } from "./fields";
import type { Game } from "./game";
import type { AirJamInput, AirJamInputValues, StepControls } from "./input";
import type { ReadWorld, World } from "./world";

/** An event as it was reported, addressed to everyone or to the players named. */
export interface Happening<F extends Fields = Fields> {
  readonly tick: number;
  readonly event: GameEvent<F>;
  readonly values: ReadonlyRow<F>;
  readonly to: readonly PlayerId[] | null;
}

/** A mistake in a game's own code, with where it happened. */
export class GameFault extends Error {
  constructor(
    readonly during: string,
    readonly tick: number,
    cause: unknown,
  ) {
    super(
      `${during} broke at step ${tick}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "GameFault";
  }
}

const eventValue = (spec: FieldSpec, value: unknown): unknown => {
  if (value === undefined)
    return spec.kind === "reference" ? null : spec.initial;
  if (spec.kind !== "vector") return value;
  const vector = value as Record<string, number>;
  return Object.fromEntries(spec.axes.map((axis) => [axis, vector[axis]]));
};

export const createEmit =
  (tick: number, happenings: Happening[]): Emit =>
  (event, values, to) => {
    happenings.push({
      tick,
      event,
      // Copied, because a row passed in goes on changing after this moment.
      values: Object.fromEntries(
        Object.entries(event.fields).map(([name, { spec }]) => [
          name,
          eventValue(spec, (values as Record<string, unknown>)[name]),
        ]),
      ) as ReadonlyRow<typeof event.fields>,
      to: to === undefined ? null : typeof to === "number" ? [to] : [...to],
    });
  };

export const momentOf = (game: Game, tick: number): Moment => ({
  tick,
  dt: 1 / game.stepsPerSecond,
  time: tick / game.stepsPerSecond,
});

export interface StepWork {
  readonly world: World;
  /** The seed every machine knows, for chance in systems. */
  readonly seed: number;
  /** The authority's own seed, for chance in rules; without it rules do not run. */
  readonly secret: number | null;
  readonly controls: (player: PlayerId | null) => StepControls;
  readonly seen: (player: PlayerId | null) => ReadWorld;
  /** Whether this machine moves the entities of an owner. */
  readonly moves?: (owner: PlayerId | null) => boolean;
  readonly emit: Emit;
}

/** Runs a game's systems and rules once, in their order, at the world's tick. */
export const runSystems = (game: Game, work: StepWork): void => {
  const { world, emit } = work;
  const moment = momentOf(game, world.tick);
  game.systems.forEach((one, index) => {
    try {
      if (one.type === "rule") {
        if (work.secret === null) return;
        const random = chanceAt(work.secret, world.tick, index);
        one.run({ ...moment, world, random, emit });
        return;
      }
      for (const self of world.each(...one.components)) {
        const { id, owner } = self;
        if (world.slotOf(id) === undefined) continue;
        if (work.moves && !work.moves(owner)) continue;
        world.spawningFor = owner ?? 0;
        one.run({
          ...moment,
          self,
          world,
          seen: work.seen(owner),
          input: <I extends AirJamInput>() =>
            work.controls(owner) as AirJamInputValues<I>,
          random: chanceAt(work.seed, world.tick, index, id),
          emit,
        });
      }
    } catch (error) {
      throw new GameFault(`The ${one.type} ${one.name}`, world.tick, error);
    } finally {
      world.spawningFor = 0;
    }
  });
  world.sweep();
};
