import type { PlayerId } from "./fields";
import type { Game } from "./game";
import type { StepControls } from "./input";
import {
  Match,
  type MatchOptions,
  type SentCommand,
  type StepArrivals,
} from "./match";
import type { Player, World } from "./world";

interface RecordedStep {
  readonly tick: number;
  readonly players?: readonly Player[];
  /** Controls that differ from the step before; null when a player's are at rest again. */
  readonly controls?: Readonly<Record<PlayerId, StepControls | null>>;
  /** The step each player saw of the others when they acted, as `StepArrivals` has it. */
  readonly seen?: Readonly<Record<PlayerId, number>>;
  readonly commands?: readonly SentCommand[];
}

/** Everything that reached a match, as plain JSON. */
export interface Recording extends MatchOptions {
  readonly version: 1;
  readonly game: string;
  readonly stepsPerSecond: number;
  /** Steps taken, counting one that broke the match. */
  readonly ticks: number;
  /** The hash of the world the recording ended with. */
  readonly hash: number;
  readonly steps: readonly RecordedStep[];
}

const sameControls = (one: StepControls, other: StepControls): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

/** A copy as the recording will hold it, untouched by what the caller does next. */
const kept = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class Recorder {
  private readonly steps: RecordedStep[] = [];
  private readonly held = new Map<PlayerId, StepControls>();
  private ticks = 0;

  constructor(
    private readonly game: Game,
    private readonly options: MatchOptions,
  ) {}

  record(
    tick: number,
    { players, controls, seen, commands }: StepArrivals,
  ): void {
    this.ticks = tick;
    const changed: Record<PlayerId, StepControls | null> = {};
    for (const [player, values] of controls ?? []) {
      const before = this.held.get(player);
      if (before && sameControls(before, values)) continue;
      const copy = kept(values);
      changed[player] = copy;
      this.held.set(player, copy);
    }
    for (const player of this.held.keys())
      if (!controls?.has(player)) {
        changed[player] = null;
        this.held.delete(player);
      }
    const step = {
      tick,
      ...(players && { players }),
      ...(Object.keys(changed).length > 0 && { controls: changed }),
      ...(seen?.size && { seen: Object.fromEntries(seen) }),
      ...(commands?.length && { commands: kept(commands) }),
    };
    if (Object.keys(step).length > 1) this.steps.push(step);
  }

  recording(world: World): Recording {
    return {
      version: 1,
      game: this.game.name,
      stepsPerSecond: this.game.stepsPerSecond,
      ...this.options,
      ticks: this.ticks,
      hash: world.hash(),
      steps: [...this.steps],
    };
  }
}

/**
 * Plays a recording again and returns the match at its end. A game that does
 * not come out the same reads something outside its world, and is refused.
 */
export const replay = (game: Game, recording: Recording): Match => {
  if (
    recording.game !== game.name ||
    recording.stepsPerSecond !== game.stepsPerSecond
  )
    throw new Error(
      `This is a recording of ${recording.game}, not ${game.name}.`,
    );
  const { seed, secret } = recording;
  const match = new Match(game, { seed, secret });
  const controls = new Map<PlayerId, StepControls>();
  let next = 0;
  for (let tick = 1; tick <= recording.ticks; tick += 1) {
    const recorded =
      recording.steps[next]?.tick === tick ? recording.steps[next] : null;
    if (recorded) next += 1;
    for (const [player, values] of Object.entries(recorded?.controls ?? {}))
      if (values) controls.set(Number(player), values);
      else controls.delete(Number(player));
    match.step({
      players: recorded?.players,
      commands: recorded?.commands,
      controls,
      ...(recorded?.seen && {
        seen: new Map(
          Object.entries(recorded.seen).map(([player, seen]) => [
            Number(player),
            seen,
          ]),
        ),
      }),
    });
  }
  if (match.world.hash() !== recording.hash)
    throw new Error(
      `${game.name} did not replay the same. Something its systems read lives outside the world, such as Math.random, the time of day or a variable they keep.`,
    );
  return match;
};
