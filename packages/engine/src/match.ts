import { chanceAt } from "./chance";
import type { Command, Sender } from "./declarations";
import type { PlayerId } from "./fields";
import type { Game } from "./game";
import { completeInputState, ControlSampler, type StepControls } from "./input";
import { Recorder, type Recording } from "./recording";
import {
  createEmit,
  GameFault,
  momentOf,
  runSystems,
  type Happening,
} from "./step";
import { World, type Player } from "./world";

/** A command as it arrived; `from` is stamped by the room, never by the sender. */
export interface SentCommand {
  readonly from: PlayerId;
  readonly name: string;
  readonly payload: unknown;
}

/** Everything that reaches a match from outside before one step. */
export interface StepArrivals {
  /** Who is seated, when that changed. */
  readonly players?: readonly Player[];
  /** Each player's controls for this step; at rest when left out. */
  readonly controls?: ReadonlyMap<PlayerId, StepControls>;
  readonly commands?: readonly SentCommand[];
}

export type Answer =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: string };

export interface StepResult {
  readonly happenings: readonly Happening[];
  /** One answer per command, in their order. */
  readonly answers: readonly Answer[];
  /** Commands whose own code broke. Their sender was refused and nobody else noticed. */
  readonly faults: readonly GameFault[];
}

export interface MatchOptions {
  /** Known to every machine; systems draw their chance from it. */
  readonly seed: number;
  /** Known only where the match is decided; rules and commands draw from it. */
  readonly secret: number;
}

const COMMAND_CHANCE = 0x10000;

/**
 * One match of a game: a world and the steps that move it. It holds no clock
 * and touches nothing outside, so the same arrivals always give the same match.
 */
export class Match {
  readonly world: World;
  /** The error that ended the match, or null. The world stays as it was before that step. */
  broken: GameFault | null = null;

  private readonly before: World;
  private readonly beforeCommand: World;
  private readonly atRest: StepControls;
  private readonly recorder: Recorder;

  constructor(
    readonly game: Game,
    readonly options: MatchOptions,
  ) {
    this.world = new World(game);
    this.before = new World(game);
    this.beforeCommand = new World(game);
    this.atRest = new ControlSampler(game.input).sample(
      completeInputState(game.input, {}),
    );
    this.recorder = new Recorder(game, options);
  }

  step(arrivals: StepArrivals = {}): StepResult {
    if (this.broken) throw this.broken;
    const { world, game } = this;
    this.recorder.record(world.tick + 1, arrivals);
    this.before.copy(world);
    world.tick += 1;
    if (arrivals.players) world.players = arrivals.players;
    const happenings: Happening[] = [];
    const faults: GameFault[] = [];
    try {
      const answers = (arrivals.commands ?? []).map((sent, index) =>
        this.answer(sent, index, happenings, faults),
      );
      runSystems(game, {
        world,
        ...this.options,
        controls: (player) =>
          (player === null ? undefined : arrivals.controls?.get(player)) ??
          this.atRest,
        seen: () => world,
        emit: createEmit(world.tick, happenings),
      });
      return { happenings, answers, faults };
    } catch (error) {
      if (!(error instanceof GameFault)) throw error;
      this.broken = error;
      world.copy(this.before);
      return { happenings: [], answers: [], faults: [error] };
    }
  }

  /** What reached the match so far; `replay` plays it again exactly. */
  recording(): Recording {
    return this.recorder.recording(this.world);
  }

  private answer(
    sent: SentCommand,
    index: number,
    happenings: Happening[],
    faults: GameFault[],
  ): Answer {
    const refused = (reason: string): Answer => ({ accepted: false, reason });
    const { world, game } = this;
    const command = game.commands.find(({ name }) => name === sent.name);
    if (!command) return refused(`There is no command ${sent.name}.`);
    const payload = command.accepts.safeParse(sent.payload);
    if (!payload.success) return refused(`${sent.name} does not take that.`);
    this.beforeCommand.copy(world);
    const caused: Happening[] = [];
    try {
      if (!this.maySend(command.from, sent.from))
        return refused(`You cannot send ${sent.name} now.`);
      const refusal = (command as Command<unknown>).run({
        ...momentOf(game, world.tick),
        world,
        from: sent.from,
        payload: payload.data as never,
        random: chanceAt(
          this.options.secret,
          world.tick,
          COMMAND_CHANCE + index,
        ),
        emit: createEmit(world.tick, caused),
      });
      world.sweep();
      if (!refusal) {
        happenings.push(...caused);
        return { accepted: true };
      }
      world.copy(this.beforeCommand);
      return refused(refusal.refused);
    } catch (error) {
      world.copy(this.beforeCommand);
      faults.push(new GameFault(`The command ${sent.name}`, world.tick, error));
      return refused(`${sent.name} did not work.`);
    }
  }

  private maySend(rule: Sender, from: PlayerId): boolean {
    const player = this.world.player(from);
    if (!player) return false;
    if (rule === "anyone") return true;
    if (rule === "leader") return player.leader;
    return rule({ player: from, world: this.world });
  }
}
