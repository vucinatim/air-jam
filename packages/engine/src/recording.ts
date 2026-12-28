import type { PlayerId } from "./fields";
import type { Game } from "./game";
import { Hash } from "./hash";
import type { StepControls } from "./input";
import {
  Match,
  type MatchOptions,
  type OwnStep,
  type SentCommand,
  type StepArrivals,
  type StepResult,
} from "./match";
import { fromBase64, toBase64 } from "./saved";
import type { Sight } from "./view";
import type { Player, World } from "./world";

/** Goes up when an older recording can no longer be replayed. */
const VERSION = 3;

interface RecordedStep {
  /** See `World.revision`: what is done while the match stands has a place of its own. */
  readonly revision: number;
  readonly players?: readonly Player[];
  /** Controls that differ from the step before; null when a player's are at rest again. */
  readonly controls?: Readonly<Record<PlayerId, StepControls | null>>;
  /** What each player saw when they acted, as `StepArrivals` has it. */
  readonly seen?: Readonly<Record<PlayerId, Sight>>;
  /** Each player's own steps taken now, where the game awaits them. */
  readonly own?: Readonly<Record<PlayerId, readonly OwnStep[]>>;
  readonly commands?: readonly SentCommand[];
  readonly still?: true;
}

/** Everything that reached a match, as plain JSON. */
export interface Recording {
  readonly version: typeof VERSION;
  readonly game: string;
  readonly stepsPerSecond: number;
  readonly seed: number;
  readonly secret: string;
  /** The saved match the steps begin from, in base64; null from the very start. */
  readonly start: string | null;
  /** The last revision, counting a step that broke the match. */
  readonly revisions: number;
  /** The hash of the world the recording ended with. */
  readonly hash: number;
  /** A sum over every step of what it answered and reported. */
  readonly outcome: number;
  readonly steps: readonly RecordedStep[];
}

const sameControls = (one: StepControls, other: StepControls): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

/** A copy as the recording will hold it, untouched by what the caller does next. */
const kept = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface Stretch {
  readonly start: Uint8Array | null;
  readonly from: number;
  /** A sum, so that the stretches of a recording add up whatever was forgotten. */
  outcome: number;
  readonly steps: RecordedStep[];
}

export class Recorder {
  /** At most two when only the latest steps are kept: one filling, one full. */
  private stretches: Stretch[] = [
    { start: null, from: 0, outcome: 0, steps: [] },
  ];
  private readonly held = new Map<PlayerId, StepControls>();
  private revisions = 0;

  constructor(
    private readonly game: Game,
    private readonly options: MatchOptions,
  ) {}

  /** Whether the stretch being filled is as long as the recording has to reach back. */
  isFull(revision: number): boolean {
    const { recordSteps } = this.options;
    return (
      recordSteps !== undefined &&
      revision - this.stretches.at(-1)!.from >= recordSteps
    );
  }

  /** Begins a new stretch at a saved match and forgets all but the one before. */
  startFrom(start: Uint8Array, from: number): void {
    const last = this.stretches.at(-1)!;
    this.stretches = [
      ...(last.from < this.revisions ? [last] : []),
      { start, from, outcome: 0, steps: [] },
    ];
    this.held.clear();
  }

  /** Adds what the step just recorded came to. */
  note({ happenings, answers, faults }: StepResult): void {
    if (happenings.length + answers.length + faults.length === 0) return;
    const text = JSON.stringify([
      this.revisions,
      happenings.map(({ event, values, to }) => [event.name, values, to]),
      answers,
      faults.map(({ message }) => message),
    ]);
    const stretch = this.stretches.at(-1)!;
    stretch.outcome = (stretch.outcome + new Hash().text(text).value) >>> 0;
  }

  record(
    revision: number,
    { players, controls, seen, own, commands, still }: StepArrivals,
  ): void {
    this.revisions = revision;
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
      revision,
      ...(players && { players }),
      ...(Object.keys(changed).length > 0 && { controls: changed }),
      ...(seen?.size && {
        seen: Object.fromEntries(
          [...seen].map(([player, sight]) => [player, structuredClone(sight)]),
        ),
      }),
      ...(own && { own: kept(Object.fromEntries(own)) }),
      ...(commands?.length && { commands }),
      ...(still && { still }),
    };
    if (Object.keys(step).length > 1) this.stretches.at(-1)!.steps.push(step);
  }

  recording(world: World): Recording {
    const [{ start }] = this.stretches;
    return {
      version: VERSION,
      game: this.game.name,
      stepsPerSecond: this.game.stepsPerSecond,
      seed: this.options.seed,
      secret: this.options.secret,
      start: start && toBase64(start),
      revisions: this.revisions,
      hash: world.hash(),
      outcome: this.stretches.reduce(
        (sum, { outcome }) => (sum + outcome) >>> 0,
        0,
      ),
      steps: this.stretches.flatMap(({ steps }) => steps),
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
  // It may come from a file, whatever its type says.
  const version: number = recording.version;
  if (version !== VERSION)
    throw new Error(
      `This recording has version ${version}, and this engine replays version ${VERSION}. Replay it with the engine that made it.`,
    );
  const { seed, secret, start } = recording;
  const match =
    start === null
      ? new Match(game, { seed, secret })
      : Match.resume(game, fromBase64(start));
  const controls = new Map<PlayerId, StepControls>();
  let next = 0;
  for (
    let revision = match.world.revision + 1;
    revision <= recording.revisions;
    revision += 1
  ) {
    const recorded =
      recording.steps[next]?.revision === revision
        ? recording.steps[next]
        : null;
    if (recorded) next += 1;
    for (const [player, values] of Object.entries(recorded?.controls ?? {}))
      if (values) controls.set(Number(player), values);
      else controls.delete(Number(player));
    match.step({
      players: recorded?.players,
      commands: recorded?.commands,
      ...(recorded?.still && { still: true }),
      controls,
      ...(recorded?.seen && {
        seen: new Map(
          Object.entries(recorded.seen).map(([player, seen]) => [
            Number(player),
            seen,
          ]),
        ),
      }),
      ...(recorded?.own && {
        own: new Map(
          Object.entries(recorded.own).map(([player, own]) => [
            Number(player),
            own,
          ]),
        ),
      }),
    });
  }
  const { hash, outcome } = match.recording();
  if (hash !== recording.hash || outcome !== recording.outcome)
    throw new Error(
      `${game.name} did not replay the same. Something its systems read lives outside the world, such as Math.random, the time of day or a variable they keep.`,
    );
  return match;
};
