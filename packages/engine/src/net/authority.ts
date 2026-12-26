import type { PlayerId } from "../fields";
import { MAX_PLAYERS, type Game } from "../game";
import type { StepControls } from "../input";
import {
  controlsAtRest,
  Match,
  type Answer,
  type MatchOptions,
  type SentCommand,
} from "../match";
import { fingerprintOf } from "../saved";
import type { GameFault, Happening } from "../step";
import { paceOf, type Sight } from "../view";
import type { Knowledge, Player } from "../world";
import { ByteReader, ByteWriter } from "./bytes";
import { easeOff, Flight } from "./clock";
import { heldControls, pressesAny } from "./controls";
import type { Link } from "./link";
import {
  MAX_COMMANDS_OPEN,
  readClientMessage,
  runMeant,
  writeBroken,
  writeSnapshotHeader,
  type ClientMessage,
  type StampedControls,
} from "./messages";
import { knowledgeOf, writeSnapshot } from "./snapshot";

/** How far ahead of the match a client's controls are kept. */
const MAX_STEPS_AHEAD = 180;
/** How late a press may come and still count, played at the next step. */
const MAX_PRESS_LATE_STEPS = 30;
/** Without word from a player for this long they are told only so often. */
const UNHEARD_STEPS = 90;
const UNHEARD_EVERY_STEPS = 16;
/** A snapshot this much later than the quickest waits in a queue somewhere. */
const LATE_MS = 250;
/** The longest a player may confirm nothing before no more is sent. */
const SILENT_MS = 4_000;
/** One snapshot goes out as often as this, whatever the line looks like. */
const LONELY_MS = 1_000;
/** Steps a player's controls are held on when none arrive. */
const HOLD_STEPS = 12;
/** Steps taken at once after a pause of the machine; the rest of the pause is dropped. */
const MAX_STEPS_AT_ONCE = 15;

/** What the authority noticed about one player's controls, for measuring feel. */
export interface ControlsReport {
  /** Steps that had to go on without their controls. */
  missed: number;
  steps: number;
}

class Seat {
  readonly waiting = new Map<number, StampedControls>();
  readonly report: ControlsReport = { missed: 0, steps: 0 };
  link: Link | null = null;
  last: StampedControls | null = null;
  /** Steps that came too late but pressed something, oldest first. */
  late: StampedControls[] = [];
  stepsReceived = 0;
  slack: number | null = null;
  confirmed = 0;
  echo = 0;
  heardAt: number | null = null;
  /** The newest command taken in, and the newest whose effect is in the match. */
  commandsSeen = 0;
  commandsDone = 0;
  commands: { number: number; sent: SentCommand }[] = [];
  /** Answers kept until the page says it has them. */
  answers: { number: number; answer: Answer }[] = [];
  readonly known = new Map<number, Knowledge>();
  page: number | null = null;
  /** The newest snapshot sent on this connection; 0 for none. */
  told = 0;
  toldAt = Number.NEGATIVE_INFINITY;
  /** Snapshots under way, by step. */
  flight = new Flight();
  lateMs = 0;
  /** Whether the page has shown that it follows this very run. */
  follows = false;

  constructor(
    public player: Player,
    /** Whether anybody has followed the match from here, before a restart or since. */
    public played = false,
  ) {}
}

/** What a screen shows some steps on, as far as anyone knows. */
const laterBy = (steps: number, { others, things }: Sight): Sight => ({
  others: others + steps,
  things: things.map(([id, step]) => [id, step + steps]),
});

/** One player's connection as its host drives it. */
export interface Connection {
  /** Hands over a message that arrived now. A malformed one throws, and its sender should be cut off. */
  receive(message: Uint8Array, now: number): void;
  /**
   * The connection ended. The seat stays until `leave`. Returns whether the
   * player is gone, which they are not when they came back on a newer one.
   */
  closed(): boolean;
}

/** Who has a seat now, which the world only learns with its next step. */
interface SavedSeat {
  readonly player: Player;
  readonly played: boolean;
  readonly page: number | null;
  readonly commandsDone: number;
  readonly answers: Seat["answers"];
}

/**
 * Decides one match for players elsewhere: takes their controls, steps the
 * match on the clock it is given and tells each player what they may know.
 */
export class Authority {
  readonly game: Game;
  private readonly fingerprint: number;
  private readonly seats = new Map<PlayerId, Seat>();
  private readonly atRest: StepControls;
  private readonly writer = new ByteWriter();
  private readonly happenings: Happening[] = [];
  /** The longest the host has let the match wait between two calls of `advance`. */
  longestPauseMs = 0;
  /** The player whose own machine this runs on, when it is one's. */
  decidedBy: PlayerId | null = null;
  private seatsChanged = false;
  private lastPlayer = 0;
  private startedAt: number | null = null;
  private now = 0;

  constructor(
    readonly match: Match,
    /** A random number of the host's, new for every run even of the same match. */
    private readonly run: number,
    /** Hears of every mistake in the game's own code. */
    private readonly onFault: (fault: GameFault) => void = () => {},
  ) {
    this.game = match.game;
    this.atRest = controlsAtRest(match.game);
    this.fingerprint = fingerprintOf(match.game);
  }

  /**
   * Goes on from a save: the match, who has a seat to come back to, and which
   * commands are already in it, so a page that asks again is answered rather
   * than obeyed twice.
   */
  static resume(
    game: Game,
    saved: Uint8Array,
    run: number,
    onFault?: (fault: GameFault) => void,
    options?: Pick<MatchOptions, "recordSteps">,
  ): Authority {
    const reader = new ByteReader(saved);
    const { seats, lastPlayer } = reader.json() as {
      seats: SavedSeat[];
      lastPlayer: number;
    };
    const match = Match.resume(game, reader.rest(), options);
    const authority = new Authority(match, run, onFault);
    authority.lastPlayer = lastPlayer;
    for (const { player, played, page, commandsDone, answers } of seats) {
      const away = { connected: false, ready: false, slow: false };
      const seat = new Seat({ ...player, ...away }, played);
      Object.assign(seat, { page, commandsDone, answers });
      seat.commandsSeen = commandsDone;
      authority.seats.set(player.id, seat);
    }
    authority.seatsChanged = true;
    return authority;
  }

  /** Everything to `resume` from. The match's secret is in it. */
  save(): Uint8Array {
    const writer = new ByteWriter();
    writer.json({
      lastPlayer: this.lastPlayer,
      seats: [...this.seats.values()].map(
        ({ player, played, page, commandsDone, answers }): SavedSeat => ({
          player,
          played,
          page,
          commandsDone,
          answers,
        }),
      ),
    });
    writer.all(this.match.save());
    return writer.finish();
  }

  /**
   * A number for somebody new, or null when all are taken. It was nobody's
   * for as long as possible, and never still means someone in the world:
   * what an entity or a secret belongs to must not pass to a stranger.
   */
  newPlayer(): PlayerId | null {
    const { world } = this.match;
    const owners = new Set<PlayerId>();
    for (const slot of world.living()) owners.add(world.owners.array[slot]);
    for (let tried = 0; tried < MAX_PLAYERS; tried += 1) {
      this.lastPlayer = (this.lastPlayer % MAX_PLAYERS) + 1;
      const id = this.lastPlayer;
      if (!this.seats.has(id) && !world.player(id) && !owners.has(id))
        return id;
    }
    return null;
  }

  get players(): readonly Player[] {
    return [...this.seats.values()].map(({ player }) => player);
  }

  /** Seats a player, or takes them back, on a new connection. Who they are is the room's to say. */
  connect({ id, name }: Pick<Player, "id" | "name">, link: Link): Connection {
    const leads = !this.players.some(({ leader }) => leader);
    const seat =
      this.seats.get(id) ??
      new Seat({
        id,
        name,
        leader: leads,
        connected: true,
        ready: false,
        slow: false,
      });
    this.seats.set(id, seat);
    seat.player = { ...seat.player, name, connected: true };
    seat.link = link;
    seat.heardAt = null;
    seat.told = 0;
    seat.flight = new Flight();
    seat.lateMs = 0;
    this.seatsChanged = true;
    return {
      receive: (message, now) => {
        if (seat.link !== link) return;
        if (this.match.broken) return this.tellBroken(link);
        let read: ClientMessage;
        try {
          read = readClientMessage(message, this.game);
        } catch (error) {
          // A page left open since another version may say what this one does
          // not know. It is answered, which tells it to reload.
          const run = runMeant(message);
          if (!run || run === this.run) throw error;
          seat.heardAt = now;
          seat.follows = false;
          return;
        }
        this.receive(seat, read, now);
      },
      closed: () => {
        if (seat.link !== link) return false;
        seat.link = null;
        seat.player = {
          ...seat.player,
          connected: false,
          ready: false,
          slow: false,
        };
        this.seatsChanged = true;
        return true;
      },
    };
  }

  /** Frees a seat for good. The lead passes on to whoever has been there longest. */
  leave(player: PlayerId): void {
    const seat = this.seats.get(player);
    if (!seat) return;
    this.seats.delete(player);
    this.seatsChanged = true;
    const [next] = this.seats.values();
    if (seat.player.leader && next)
      next.player = { ...next.player, leader: true };
  }

  /** Stands still until the next `advance`; the time between is not game time. */
  rest(): void {
    this.startedAt = null;
  }

  /**
   * Whole milliseconds the host may rest before a step is due, never none: a
   * platform that cuts off the fraction would otherwise wake again and again.
   */
  msToNextStep(now: number): number {
    const steps = this.match.world.tick + 1 - this.exactTick(now);
    return Math.max(1, Math.ceil((steps * 1000) / this.game.stepsPerSecond));
  }

  /** Whether somebody has followed the match from this seat, so it is worth keeping for them. */
  hasPlayed(player: PlayerId): boolean {
    return this.seats.get(player)?.played ?? false;
  }

  controlsReport(player: PlayerId): ControlsReport | undefined {
    return this.seats.get(player)?.report;
  }

  /** How long the way to a player and back takes at best, or null before that is known. */
  tripMs(player: PlayerId): number | null {
    return this.seats.get(player)?.flight.quickestMs ?? null;
  }

  /** Takes every step due by `now`, in milliseconds of the host's clock. */
  advance(now: number): void {
    if (this.startedAt !== null)
      this.longestPauseMs = Math.max(this.longestPauseMs, now - this.now);
    this.now = now;
    const stepMs = 1000 / this.game.stepsPerSecond;
    this.startedAt ??= now - this.match.world.tick * stepMs;
    if (this.match.broken) return;
    const due = this.exactTick(now);
    if (due - this.match.world.tick > MAX_STEPS_AT_ONCE + 1)
      this.startedAt +=
        (due - this.match.world.tick - MAX_STEPS_AT_ONCE) * stepMs;
    while (this.match.world.tick + 1 <= this.exactTick(now)) {
      this.step();
      if (this.match.broken) {
        for (const { link } of this.seats.values())
          if (link) this.tellBroken(link);
        return;
      }
      const { world } = this.match;
      if (world.tick % paceOf(world) === 0) this.sendSnapshots();
    }
  }

  /** The step the clock is at, with its fraction. */
  private exactTick(now: number): number {
    if (this.startedAt === null) return 0;
    // Steps land on whole milliseconds only by luck; a hair must not cost one.
    return ((now - this.startedAt) * this.game.stepsPerSecond) / 1000 + 1e-6;
  }

  private receive(seat: Seat, message: ClientMessage, now: number): void {
    const exact = this.exactTick(now);
    const done = this.match.world.tick;
    if (seat.page !== message.page) {
      // A page that has nothing yet, and counts its commands from the start.
      seat.page = message.page;
      seat.confirmed = 0;
      seat.waiting.clear();
      seat.stepsReceived = 0;
      seat.commandsSeen = seat.commandsDone = 0;
      seat.commands = [];
      seat.answers = [];
    }
    seat.echo = message.sentAt;
    seat.heardAt = now;
    const { ready, slow } = message;
    if (ready !== seat.player.ready || slow !== seat.player.slow) {
      seat.player = { ...seat.player, ready, slow };
      this.seatsChanged = true;
    }
    this.takeCommands(seat, message);
    seat.follows = message.run === this.run;
    seat.played ||= seat.follows;
    // Steps counted in an earlier run would stand in the way of this one's.
    if (!seat.follows) return;
    seat.lateMs = message.lateMs;
    // It could not follow, so it is told everything from the start.
    if (message.confirmed === 0 && seat.confirmed > 0)
      seat.told = seat.confirmed = 0;
    if (message.confirmed <= done) {
      seat.confirmed = Math.max(seat.confirmed, message.confirmed);
      seat.flight.arrived(message.confirmed, now);
    }
    for (const step of message.steps) {
      if (step.tick <= seat.stepsReceived || step.tick > done + MAX_STEPS_AHEAD)
        continue;
      const slack = step.tick - exact;
      if (seat.slack === null || slack < seat.slack) seat.slack = slack;
      if (step.tick > done) seat.waiting.set(step.tick, step);
      else if (
        step.tick > done - MAX_PRESS_LATE_STEPS &&
        pressesAny(this.game.input, step.controls)
      )
        seat.late.push(step);
      // What is held now follows the newest controls, however late they came.
      if (step.tick <= done) seat.last = step;
      seat.stepsReceived = step.tick;
    }
  }

  private takeCommands(
    seat: Seat,
    { commands, answered }: ClientMessage,
  ): void {
    seat.answers = seat.answers.filter(({ number }) => number > answered);
    for (const { number, ...command } of commands) {
      if (number <= seat.commandsSeen) continue;
      if (seat.commands.length + seat.answers.length >= MAX_COMMANDS_OPEN)
        break;
      seat.commandsSeen = number;
      seat.commands.push({
        number,
        sent: { from: seat.player.id, ...command },
      });
    }
  }

  private takeControls(seat: Seat, tick: number): StampedControls {
    const { input } = this.game;
    const arrived = seat.waiting.get(tick);
    seat.waiting.delete(tick);
    if (seat.stepsReceived > 0) {
      seat.report.steps += 1;
      if (!arrived) seat.report.missed += 1;
    }
    // A step or two missing is bridged by what was held. Longer than that it
    // would walk somebody around who may have let go.
    const holds = seat.last !== null && tick - seat.stepsReceived <= HOLD_STEPS;
    const base = arrived ?? {
      tick,
      controls: holds ? heldControls(input, seat.last!.controls) : this.atRest,
      seen: seat.last
        ? laterBy(tick - seat.last.tick, seat.last.seen)
        : { others: tick, things: [] },
    };
    seat.last = base;
    // A late press is played now with all that belonged to it: where it aimed
    // and what its player saw. A press of this step then waits its turn.
    if (seat.late.length > 0 && pressesAny(input, base.controls))
      seat.late.push(base);
    const late = seat.late.shift();
    return late ? { ...late, tick } : base;
  }

  private step(): void {
    const tick = this.match.world.tick + 1;
    const controls = new Map<PlayerId, StepControls>();
    const seen = new Map<PlayerId, Sight>();
    const commands: { seat: Seat; number: number; sent: SentCommand }[] = [];
    for (const [id, seat] of this.seats) {
      if (!seat.player.connected) seat.last = null;
      const taken = this.takeControls(seat, tick);
      controls.set(id, taken.controls);
      seen.set(id, taken.seen);
      for (const command of seat.commands.splice(0))
        commands.push({ seat, ...command });
    }
    const result = this.match.step({
      ...(this.seatsChanged && {
        players: [...this.seats.values()].map(({ player }) => player),
      }),
      controls,
      seen,
      commands: commands.map(({ sent }) => sent),
    });
    this.seatsChanged = false;
    result.faults.forEach(this.onFault);
    commands.forEach(({ seat, number }, index) => {
      const answer = result.answers[index];
      if (!answer) return;
      seat.answers.push({ number, answer });
      seat.commandsDone = number;
    });
    this.happenings.push(...result.happenings);
  }

  private sendSnapshots(): void {
    const { world, past, options } = this.match;
    const oldest = (past.oldest?.tick ?? 0) - 1;
    while (this.happenings.length > 0 && this.happenings[0].tick <= oldest)
      this.happenings.shift();
    for (const [id, seat] of this.seats) {
      if (!seat.link || seat.heardAt === null || seat.link.congested())
        continue;
      if (this.lineIsFull(seat)) continue;
      const waited =
        seat.flight.waitedMs(this.now) - (seat.flight.quickestMs ?? 0);
      const pace = paceOf(world) * easeOff(Math.max(seat.lateMs, waited));
      if (seat.told > 0 && world.tick - seat.told < pace) continue;
      const { ordered } = seat.link;
      // One picture is enough to answer. A page of another version could not
      // read what follows, and a new one misses nothing by it.
      if (ordered && !seat.follows && seat.told > 0) continue;
      // Someone who has confirmed nothing for a while is told less often: each
      // snapshot is then a whole one.
      if (
        !ordered &&
        world.tick - seat.confirmed > UNHEARD_STEPS &&
        world.tick - seat.told < UNHEARD_EVERY_STEPS
      )
        continue;
      const knowledge = knowledgeOf(world, id);
      const basis = ordered ? seat.told : seat.confirmed;
      for (const tick of seat.known.keys())
        if (tick <= oldest || tick < Math.min(basis, seat.confirmed))
          seat.known.delete(tick);
      const beforeWorld = past.at(basis);
      const beforeKnowledge = seat.known.get(basis);
      const before =
        beforeWorld && beforeKnowledge
          ? { world: beforeWorld, knowledge: beforeKnowledge }
          : null;
      const baseline = before ? basis : 0;
      seat.known.set(world.tick, knowledge);
      seat.told = world.tick;
      seat.toldAt = this.now;
      seat.flight.sends(world.tick, this.now);
      const writer = this.writer.start();
      writeSnapshotHeader(writer, this.game, {
        tick: world.tick,
        baseline,
        you: id,
        decidedBy: this.decidedBy,
        run: this.run,
        seed: options.seed,
        fingerprint: this.fingerprint,
        echo: seat.echo,
        heldMs: this.now - seat.heardAt,
        stepsReceived: seat.stepsReceived,
        slack: seat.slack,
        made: world.counterOf(id),
        answers: seat.answers,
        // Nothing of the game's own before the page follows: of another version,
        // it could not read as far as being told so.
        happenings: seat.follows
          ? this.happenings.filter(
              ({ tick, to }) =>
                tick > baseline && (to === null || to.includes(id)),
            )
          : [],
      });
      writeSnapshot(writer, { world, knowledge }, before);
      seat.link.send(writer.finish());
      seat.slack = null;
    }
  }

  /**
   * Whether another snapshot would only join a queue. The player says how late
   * they come: once late, one at a time is under way. A player who says
   * nothing may only have a full line the other way, so that has to go on for
   * longer. A message may always be answered, or both sides could wait for
   * each other for good.
   */
  private lineIsFull({ flight, lateMs, heardAt, toldAt }: Seat): boolean {
    if (flight.empty || heardAt! > toldAt) return false;
    if (this.now - toldAt > LONELY_MS) return false;
    return lateMs > LATE_MS || flight.waitedMs(this.now) > SILENT_MS;
  }

  private tellBroken(link: Link): void {
    const writer = this.writer.start();
    writeBroken(writer, this.match.broken!.message);
    link.send(writer.finish());
  }
}
