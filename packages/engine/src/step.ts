import { secretChance, sharedChance } from "./chance";
import type {
  Emit,
  Entity,
  GameEvent,
  Moment,
  ReadonlyRow,
  RuleContext,
} from "./declarations";
import type { EntityId, Fields, FieldSpec, PlayerId } from "./fields";
import type { Game } from "./game";
import type { AirJamInput, AirJamInputValues, StepControls } from "./input";
import { ownJson } from "./owned";
import type { ReadWorld, World } from "./world";

/** An event as it was reported, addressed to everyone or to the players named. */
export interface Happening<F extends Fields = Fields> {
  readonly tick: number;
  /** The player's own step it happened in, when that was taken late; see `awaitsPlayers`. */
  readonly step?: number;
  readonly event: GameEvent<F>;
  readonly values: ReadonlyRow<F>;
  readonly to: readonly PlayerId[] | null;
  /** Which system or rule reported it, by position, and for which entity; 0 for none. */
  readonly source: { readonly system: number; readonly entity: EntityId };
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
  if (spec.kind === "plain")
    return ownJson(spec.schema.parse(value), "An event's value");
  if (spec.kind !== "vector") return value;
  const vector = value as Record<string, number>;
  return Object.fromEntries(spec.axes.map((axis) => [axis, vector[axis]]));
};

type Reported = RuleContext["reported"];

const COMMAND_SOURCE = { system: 255, entity: 0 };

export const createEmit =
  (
    tick: number,
    happenings: Happening[],
    source: Happening["source"] = COMMAND_SOURCE,
  ): Emit =>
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
      source,
    });
  };

/** Holds code to its step: what it does later could not be replayed. */
export const requireDone = (returned: unknown): void => {
  if (returned instanceof Promise) {
    // It is refused here, so what becomes of it later is nobody's business.
    returned.catch(() => {});
    throw new Error("It is asynchronous, and a step cannot wait.");
  }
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
  readonly secret: string | null;
  readonly controls: (player: PlayerId | null) => StepControls;
  readonly seen: (player: PlayerId | null) => ReadWorld;
  /** Whether this machine works an entity out; every entity when left out. */
  readonly moves?: (entity: Entity) => boolean;
  /** The player whose systems' changes the world's `touches` note, if any. */
  readonly watch?: PlayerId;
  /** Where reported events are collected. */
  readonly happenings: Happening[];
}

/** Runs a game's systems and rules once, in their order, at the world's tick. */
export const runSystems = (game: Game, work: StepWork): void =>
  work.world.change(() => runEach(game, work));

const runEach = (game: Game, work: StepWork): void => {
  const { world, happenings } = work;
  const moment = momentOf(game, world.tick);
  game.systems.forEach((one, index) => {
    try {
      if (one.type === "rule") {
        if (work.secret === null) return;
        const random = secretChance(work.secret, world.tick, index);
        const emit = createEmit(world.tick, happenings, {
          system: index,
          entity: 0,
        });
        const reported: Reported = (event) =>
          happenings
            .filter((happening) => happening.event === event)
            .map(({ values }) => values as ReadonlyRow<typeof event.fields>);
        requireDone(one.run({ ...moment, world, random, emit, reported }));
        return;
      }
      for (const self of world.each(...one.components)) {
        const { id, owner } = self;
        if (world.slotOf(id) === undefined) continue;
        if (work.moves && !work.moves(self)) continue;
        world.spawningFor = owner ?? 0;
        world.touches.watching = owner !== null && owner === work.watch;
        const returned = one.run({
          ...moment,
          self,
          world,
          get seen() {
            return work.seen(owner);
          },
          input: <I extends AirJamInput>() =>
            work.controls(owner) as AirJamInputValues<I>,
          random: sharedChance(work.seed, world.tick, index, id),
          emit: createEmit(world.tick, happenings, {
            system: index,
            entity: id,
          }),
        });
        requireDone(returned);
      }
    } catch (error) {
      throw new GameFault(`The ${one.type} ${one.name}`, world.tick, error);
    } finally {
      world.touches.watching = false;
      world.spawningFor = 0;
    }
  });
  world.sweep();
};
