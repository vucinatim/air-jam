import { secretChance } from "./chance";
import type { Sender } from "./declarations";
import type { EntityId, PlayerId } from "./fields";
import type { Game } from "./game";
import { completeInputState, ControlSampler, type StepControls } from "./input";
import { ownJson } from "./owned";
import { Recorder, type Recording } from "./recording";
import { loadMatch, saveMatch } from "./saved";
import {
  createEmit,
  GameFault,
  momentOf,
  requireDone,
  runSystems,
  type Happening,
} from "./step";
import { KEPT_SNAPSHOTS, paceOf, PastWorlds, type Sight } from "./view";
import { World, type Player, type ReadWorld } from "./world";

/** A command as it arrived; `from` is stamped by the room, never by the sender. */
export interface SentCommand {
  readonly from: PlayerId;
  readonly name: string;
  /** Plain JSON, or nothing. */
  readonly payload?: unknown;
  /** Its payload could not be taken in, so it can only be refused. */
  readonly unfit?: true;
}

/** Everything that reaches a match from outside before one step. */
export interface StepArrivals {
  /** Who is seated, when that changed. */
  readonly players?: readonly Player[];
  /** Each player's controls for this step; at rest when left out. */
  readonly controls?: ReadonlyMap<PlayerId, StepControls>;
  /**
   * What each player's screen was showing when they acted; the present when
   * left out.
   */
  readonly seen?: ReadonlyMap<PlayerId, Sight>;
  /**
   * In a game that awaits its players: the steps of each that are taken now,
   * oldest first, up to this one. Who is named here has no other controls, and
   * stands still when nothing came.
   */
  readonly own?: ReadonlyMap<PlayerId, readonly OwnStep[]>;
  readonly commands?: readonly SentCommand[];
  /** The match stands still: no time passes, only commands are carried out and who is seated is noted. */
  readonly still?: true;
}

/** One step of a player's own, as they lived it. */
export interface OwnStep {
  readonly tick: number;
  readonly controls: StepControls;
  readonly seen: Sight;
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
  /**
   * 32 random bytes in hexadecimal, drawn fresh for each match and known only
   * where it is decided; rules and commands draw their chance from it.
   */
  readonly secret: string;
  /** Steps the recording reaches back at least; the whole match when left out. */
  readonly recordSteps?: number;
}

const COMMAND_CHANCE = 0x10000;
/**
 * How far back an aim is judged. A player whose connection is worse than that
 * has to lead their target, rather than others being hit long after they left.
 */
const MAX_REWIND_STEPS = 45;

/** A payload as the match and its recording hold it: owned, or known to be unfit. */
export const takePayload = (
  name: string,
  payload: unknown,
): Pick<SentCommand, "payload" | "unfit"> => {
  if (payload === undefined) return {};
  try {
    return { payload: ownJson(payload, name) };
  } catch {
    return { unfit: true };
  }
};

/** Keeps what arrived from changing afterwards, in the world as in the recording. */
const ownArrivals = (given: StepArrivals): StepArrivals => ({
  ...given,
  ...(given.players && {
    players: ownJson(given.players, "The players") as readonly Player[],
  }),
  ...(given.commands && {
    commands: given.commands.map(({ from, name, payload, unfit }) => ({
      from,
      name,
      ...(unfit ? { unfit } : takePayload(name, payload)),
    })),
  }),
});

/** The controls of a player who touches nothing. */
export const controlsAtRest = (game: Game): StepControls =>
  new ControlSampler(game.input).sample(completeInputState(game.input, {}));

/**
 * One match of a game: a world and the steps that move it. It holds no clock
 * and touches nothing outside, so the same arrivals always give the same match.
 */
export class Match {
  readonly world: World;
  /** The world at the steps snapshots are taken of, for a second and more back. */
  readonly past: PastWorlds;
  /** The error that ended the match, or null. The world stays as it was before that step. */
  broken: GameFault | null = null;

  private readonly before: World;
  private readonly beforeCommand: World;
  private readonly atRest: StepControls;
  private readonly recorder: Recorder;
  private readonly views = new Map<PlayerId, World>();

  constructor(
    readonly game: Game,
    readonly options: MatchOptions,
  ) {
    this.world = new World(game);
    this.before = new World(game);
    this.beforeCommand = new World(game);
    this.past = new PastWorlds(game);
    this.atRest = controlsAtRest(game);
    this.recorder = new Recorder(game, options);
  }

  /** Goes on with a saved match, exactly where it was. */
  static resume(
    game: Game,
    saved: Uint8Array,
    options: Pick<MatchOptions, "recordSteps"> = {},
  ): Match {
    const world = new World(game);
    const past = new PastWorlds(game);
    const match = new Match(game, {
      ...options,
      ...loadMatch(game, saved, world, past),
    });
    match.world.copy(world);
    for (const one of past.since(0)) match.past.keep(one);
    match.recorder.startFrom(saved, world.revision);
    return match;
  }

  /** The whole match as bytes, to go on with after a restart. Its secret is in it. */
  save(): Uint8Array {
    return saveMatch(this.game, this.options, this.world, this.past);
  }

  step(given: StepArrivals = {}): StepResult {
    if (this.broken) throw this.broken;
    const arrivals = ownArrivals(given);
    const result = this.take(arrivals);
    this.recorder.note(result);
    return result;
  }

  private take(arrivals: StepArrivals): StepResult {
    const { world, game } = this;
    if (this.recorder.isFull(world.revision))
      this.recorder.startFrom(this.save(), world.revision);
    this.recorder.record(world.revision + 1, arrivals);
    this.before.copy(world);
    world.revision += 1;
    if (!arrivals.still) world.tick += 1;
    if (arrivals.players) world.players = arrivals.players;
    const happenings: Happening[] = [];
    const faults: GameFault[] = [];
    try {
      const answers = (arrivals.commands ?? []).map((sent, index) =>
        this.answer(sent, index, happenings, faults),
      );
      if (arrivals.still) {
        this.past.keep(world);
        return { happenings, answers, faults };
      }
      for (const view of this.views.values()) view.tick = -1;
      const { own } = arrivals;
      for (const [player, steps] of own ?? [])
        for (const step of steps) this.takeOwn(player, step, happenings);
      runSystems(game, {
        world,
        seed: this.options.seed,
        secret: this.options.secret,
        controls: (player) =>
          (player === null ? undefined : arrivals.controls?.get(player)) ??
          this.atRest,
        seen: (player) =>
          this.seenBy(
            player,
            player === null ? undefined : arrivals.seen?.get(player),
            world.tick,
          ),
        ...(own && {
          moves: ({ owner }) => owner === null || !own.has(owner),
        }),
        happenings,
      });
      if (world.tick % paceOf(world) === 0) this.past.keep(world);
      return { happenings, answers, faults };
    } catch (error) {
      if (!(error instanceof GameFault)) throw error;
      this.broken = error;
      world.copy(this.before);
      return { happenings: [], answers: [], faults: [error] };
    }
  }

  /** Takes one step of a player's own entities, at the time it was theirs. */
  private takeOwn(
    player: PlayerId,
    { tick, controls, seen }: OwnStep,
    happenings: Happening[],
  ): void {
    const { world, game } = this;
    const now = world.tick;
    const reported: Happening[] = [];
    world.tick = tick;
    try {
      runSystems(game, {
        world,
        seed: this.options.seed,
        secret: null,
        controls: () => controls,
        seen: () => this.seenBy(player, seen, now),
        moves: ({ owner }) => owner === player,
        happenings: reported,
      });
    } finally {
      world.tick = now;
    }
    for (const happening of reported)
      happenings.push(
        tick === now ? happening : { ...happening, tick: now, step: tick },
      );
  }

  /** What reached the match so far; `replay` plays it again exactly. */
  recording(): Recording {
    return this.recorder.recording(this.world);
  }

  /**
   * The world as the player's screen showed it: everything at the moment of
   * the others but what it names a moment for, and their own as it is.
   */
  private seenBy(
    player: PlayerId | null,
    sight: Sight | undefined,
    tick: number,
  ): ReadWorld {
    const { world, past } = this;
    if (player === null || !sight || past.newest === null) return world;
    // Friends hit what they saw, however long ago that was; it harms nobody.
    const oldest =
      tick - (this.game.awaitsPlayers ? KEPT_SNAPSHOTS - 2 : MAX_REWIND_STEPS);
    const view = this.views.get(player) ?? new World(this.game);
    this.views.set(player, view);
    if (view.tick !== world.tick) {
      const others = Math.max(sight.others, oldest);
      past.show(view, others, sight.between);
      if (sight.known !== undefined) past.dropGone(view, sight.known);
      view.showsAt(world.tick, others);
      // Between rivals a page could choose by this when one of them is judged,
      // and what nobody owns is nobody's friend.
      if (this.game.awaitsPlayers)
        for (const friend of sight.friends ?? [])
          if (friend[0] !== 0 && friend[1] >= oldest)
            past.showFriend(view, friend);
      for (const [id, step] of sight.things)
        past.takeUnowned(view, id, Math.max(step, oldest));
      view.takeFacts(world);
    }
    // What is shown now may have changed since the last look in this step.
    const now = new Set<EntityId>();
    for (const [id, step] of sight.things) if (step >= tick) now.add(id);
    const isNow = ({ owners, ids }: World, slot: number) =>
      owners.array[slot] === player ||
      // A page may name anything, but a moment only for what nobody owns.
      (owners.array[slot] === 0 && now.has(ids.array[slot]));
    for (const slot of view.living())
      if (isNow(view, slot)) view.removeAt(slot);
    view.sweep();
    for (const slot of world.living())
      if (isNow(world, slot))
        view.showEntityAt(view.take(world, slot), world.tick);
    return view;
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
    this.beforeCommand.copy(world);
    const caused: Happening[] = [];
    try {
      if (!this.maySend(command.from, sent.from))
        return refused(`You cannot send ${sent.name} now.`);
      const payload = command.accepts.safeParse(sent.payload);
      if (sent.unfit || !payload.success)
        return refused(`${sent.name} does not take that.`);
      const context = {
        ...momentOf(game, world.tick),
        world,
        from: sent.from,
        payload: payload.data as never,
        random: secretChance(
          this.options.secret,
          world.revision,
          COMMAND_CHANCE + index,
        ),
        emit: createEmit(world.tick, caused),
      };
      const refusal = world.change(() => command.run(context));
      requireDone(refusal);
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
