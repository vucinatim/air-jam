import type { PlayerId } from "../fields";
import type { Game } from "../game";
import type { StepControls } from "../input";
import {
  controlsAtRest,
  Match,
  type Answer,
  type MatchOptions,
  type SentCommand,
} from "../match";
import type { GameFault, Happening } from "../step";
import { KEPT_SNAPSHOTS, SNAPSHOT_STEPS } from "../view";
import type { Player } from "../world";
import { ByteWriter } from "./bytes";
import { heldControls, withLatePresses } from "./controls";
import type { Link } from "./link";
import {
  readClientMessage,
  writeBroken,
  writeSnapshotHeader,
  type ClientMessage,
  type StampedControls,
} from "./messages";
import { knowledgeOf, writeSnapshot, type Knowledge } from "./snapshot";

/** How far ahead of the match a client's controls are kept. */
const MAX_STEPS_AHEAD = 180;
/** How late a press may come and still count, played at the next step. */
const MAX_PRESS_LATE_STEPS = 30;
/** Commands of one player waiting for the next step. */
const MAX_COMMANDS_WAITING = 32;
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
  late: StepControls | null = null;
  stepsReceived = 0;
  slack: number | null = null;
  confirmed = 0;
  echo = 0;
  heardAt: number | null = null;
  commandsSeen = 0;
  commands: { number: number; sent: SentCommand }[] = [];
  answers: { tick: number; number: number; answer: Answer }[] = [];
  readonly known = new Map<number, Knowledge>();

  constructor(public player: Player) {}
}

/** One player's connection as its host drives it. */
export interface Connection {
  /** Hands over a message that arrived now. A malformed one throws, and its sender should be cut off. */
  receive(message: Uint8Array, now: number): void;
  /** The connection ended. The seat stays until `leave`. */
  closed(): void;
}

/**
 * Decides one match for players elsewhere: takes their controls, steps the
 * match on the clock it is given and tells each player what they may know.
 */
export class Authority {
  readonly match: Match;
  private readonly seats = new Map<PlayerId, Seat>();
  private readonly atRest: StepControls;
  private readonly writer = new ByteWriter();
  private readonly happenings: Happening[] = [];
  private seatsChanged = false;
  private startedAt: number | null = null;
  private now = 0;

  constructor(
    readonly game: Game,
    options: MatchOptions,
    /** Hears of every mistake in the game's own code. */
    private readonly onFault: (fault: GameFault) => void = () => {},
  ) {
    this.match = new Match(game, options);
    this.atRest = controlsAtRest(game);
  }

  /** Seats a player, or takes them back, on a new connection. Who they are is the room's to say. */
  connect(player: Omit<Player, "connected">, link: Link): Connection {
    const seat =
      this.seats.get(player.id) ?? new Seat({ ...player, connected: true });
    this.seats.set(player.id, seat);
    seat.player = { ...player, connected: true };
    seat.link = link;
    // A new connection may be a new page that has nothing yet.
    seat.confirmed = 0;
    seat.waiting.clear();
    seat.stepsReceived = 0;
    seat.commandsSeen = 0;
    this.seatsChanged = true;
    return {
      receive: (message, now) => {
        if (seat.link !== link) return;
        this.receive(seat, readClientMessage(message, this.game), now);
      },
      closed: () => {
        if (seat.link !== link) return;
        seat.link = null;
        seat.player = { ...seat.player, connected: false };
        this.seatsChanged = true;
      },
    };
  }

  /** Frees a seat for good. */
  leave(player: PlayerId): void {
    this.seatsChanged = this.seats.delete(player) || this.seatsChanged;
  }

  controlsReport(player: PlayerId): ControlsReport | undefined {
    return this.seats.get(player)?.report;
  }

  /** Takes every step due by `now`, in milliseconds of the host's clock. */
  advance(now: number): void {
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
      if (this.match.broken) return this.tellBroken();
      if (this.match.world.tick % SNAPSHOT_STEPS === 0) this.sendSnapshots();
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
    seat.echo = message.sentAt;
    seat.heardAt = now;
    if (message.confirmed <= done)
      seat.confirmed = Math.max(seat.confirmed, message.confirmed);
    for (const step of message.steps) {
      if (step.tick <= seat.stepsReceived || step.tick > done + MAX_STEPS_AHEAD)
        continue;
      const slack = step.tick - exact;
      if (seat.slack === null || slack < seat.slack) seat.slack = slack;
      if (step.tick > done) seat.waiting.set(step.tick, step);
      else if (step.tick > done - MAX_PRESS_LATE_STEPS)
        seat.late = withLatePresses(
          this.game.input,
          step.controls,
          seat.late ?? step.controls,
        );
      // What is held now follows the newest controls, however late they came.
      if (step.tick <= done) seat.last = step;
      seat.stepsReceived = step.tick;
    }
    for (const { number, name, payload } of message.commands) {
      if (number <= seat.commandsSeen) continue;
      if (seat.commands.length >= MAX_COMMANDS_WAITING) break;
      seat.commandsSeen = number;
      seat.commands.push({
        number,
        sent: { from: seat.player.id, name, payload },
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
    const base = arrived ?? {
      tick,
      controls: seat.last
        ? heldControls(input, seat.last.controls)
        : this.atRest,
      seen: seat.last ? seat.last.seen + (tick - seat.last.tick) : tick,
    };
    seat.last = base;
    if (!seat.late) return base;
    const controls = withLatePresses(input, base.controls, seat.late);
    seat.late = null;
    return { ...base, controls };
  }

  private step(): void {
    const tick = this.match.world.tick + 1;
    const controls = new Map<PlayerId, StepControls>();
    const seen = new Map<PlayerId, number>();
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
      if (answer) seat.answers.push({ tick, number, answer });
    });
    this.happenings.push(...result.happenings);
  }

  private sendSnapshots(): void {
    const { world, past, options } = this.match;
    const oldest = world.tick - KEPT_SNAPSHOTS * SNAPSHOT_STEPS;
    while (this.happenings.length > 0 && this.happenings[0].tick <= oldest)
      this.happenings.shift();
    for (const [id, seat] of this.seats) {
      if (!seat.link || seat.heardAt === null || seat.link.congested())
        continue;
      const knowledge = knowledgeOf(world, id);
      seat.known.set(world.tick, knowledge);
      for (const tick of seat.known.keys())
        if (tick <= oldest || tick < seat.confirmed) seat.known.delete(tick);
      const beforeWorld = past.at(seat.confirmed);
      const beforeKnowledge = seat.known.get(seat.confirmed);
      const before =
        beforeWorld && beforeKnowledge
          ? { world: beforeWorld, knowledge: beforeKnowledge }
          : null;
      const baseline = before ? seat.confirmed : 0;
      seat.answers = seat.answers.filter(
        ({ tick }) => tick > Math.max(baseline, oldest),
      );
      const writer = this.writer.start();
      writeSnapshotHeader(writer, this.game, {
        tick: world.tick,
        baseline,
        you: id,
        seed: options.seed,
        echo: seat.echo,
        heldMs: this.now - seat.heardAt,
        stepsReceived: seat.stepsReceived,
        slack: seat.slack,
        made: world.counterOf(id),
        answers: seat.answers,
        happenings: this.happenings.filter(
          ({ tick, to }) => tick > baseline && (to === null || to.includes(id)),
        ),
      });
      writeSnapshot(writer, { world, knowledge }, before);
      seat.link.send(writer.finish());
      seat.slack = null;
    }
  }

  private tellBroken(): void {
    const writer = this.writer.start();
    writeBroken(writer, this.match.broken!.message);
    const message = writer.finish();
    for (const { link } of this.seats.values()) link?.send(message);
  }
}
