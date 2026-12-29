import type { PlayerId } from "../fields";
import { MAX_PLAYERS, type Game } from "../game";
import type { StepControls } from "../input";
import {
  controlsAtRest,
  Match,
  type Answer,
  type MatchOptions,
  type OwnStep,
  type SentCommand,
} from "../match";
import { GOES_ON_AFTER_MS, type Standing } from "../play";
import type { GameFault } from "../step";
import { KEPT_SNAPSHOTS, paceOf, type Sight } from "../view";
import type { Knowledge, Player } from "../world";
import { ByteReader, ByteWriter } from "./bytes";
import { easeOff, Flight } from "./clock";
import { heldControls, pressesAny } from "./controls";
import type { Link } from "./link";
import {
  languageOf,
  MAX_COMMANDS_OPEN,
  MAX_STEPS_AHEAD,
  readClientMessage,
  runMeant,
  writeBroken,
  writeSnapshotHeader,
  type ClientMessage,
  type RevisedHappening,
  type SnapshotHeader,
  type StampedControls,
} from "./messages";
import { Punctuality, type Late } from "./punctuality";
import {
  knowledgeOf,
  sameKnowledge,
  writeSnapshot,
  type Seen,
} from "./snapshot";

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
/** How often everybody hears that the match still stands. */
const STANDING_EVERY_MS = 100;
/** Steps a player's controls are held on when none arrive. */
const HOLD_STEPS = 12;
/** How late a step is still taken where the game awaits its players. */
const MAX_AWAITED_STEPS = 60;
/** Steps taken at once after a pause of the machine. */
const MAX_STEPS_AT_ONCE = 15;
/**
 * Steps a match makes up for after a pause, and within which time. Every page
 * goes on counting by the clock, so time that is dropped costs them seconds to
 * find their way again. A machine that is too slow never catches up, though,
 * and would only stay behind.
 */
const MAX_STEPS_BEHIND = 90;
const CATCH_UP_MS = 1_000;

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
  /** The newest of their own steps that was taken, where the game awaits them. */
  stepsTaken = 0;
  slack: number | null = null;
  confirmed = 0;
  /** The page has all events up to this revision, on whichever connection they came. */
  heard = 0;
  /** Those sent on this connection, which are as good as heard where nothing is lost. */
  toldEvents = 0;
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

/** The world's changes as they were written for one player, for whoever may know the same. */
interface Told {
  readonly knowledge: Knowledge;
  readonly before: Seen | null;
  readonly bytes: Uint8Array;
}

/** What a screen shows some steps on, as far as anyone knows. */
const laterBy = (steps: number, { others, things }: Sight): Sight => ({
  others: others + steps,
  things: things.map(([id, step]) => [id, step + steps]),
});

/** One player's connection as its host drives it. */
export interface Connection {
  /**
   * Hands over a message that arrived now, and says whether its page follows
   * this match, so it has heard from it. A malformed one throws, and its
   * sender should be cut off.
   */
  receive(message: Uint8Array, now: number): boolean;
  /**
   * The connection ended. The seat stays until `leave`. Returns whether the
   * player is gone, which they are not when they came back on a newer one.
   */
  closed(): boolean;
}

/** Whoever looks after a match hears what goes wrong with it. */
export interface Watcher {
  /** Hears of every mistake in the game's own code. */
  readonly onFault?: (fault: GameFault) => void;
  /** Hears, at most every ten seconds, that the match did not keep up. */
  readonly onLate?: (late: Late) => void;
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
  private readonly language: number;
  private readonly seats = new Map<PlayerId, Seat>();
  private readonly atRest: StepControls;
  private readonly writer = new ByteWriter();
  private readonly changesWriter = new ByteWriter();
  private readonly happenings: RevisedHappening[] = [];
  /** The player whose own machine this runs on, when it is one's. */
  decidedBy: PlayerId | null = null;
  private seatsChanged = false;
  private lastPlayer = 0;
  private startedAt: number | null = null;
  /** The start it counted from before it rested because nobody was there. */
  private restedFrom: number | null = null;
  /** Steps left out so far; every page set its clock by them. */
  private lostSteps = 0;
  /** Since when more steps are due than are taken at once. */
  private behindSince: number | null = null;
  private readonly punctuality = new Punctuality();
  private now = 0;
  /** Set while everybody pauses, and until when once somebody no longer does. */
  private stands: { until: number | null; toldAt: number } | null = null;

  constructor(
    readonly match: Match,
    /** A random number of the host's, new for every run even of the same match. */
    private readonly run: number,
    private readonly watcher: Watcher = {},
  ) {
    this.game = match.game;
    this.atRest = controlsAtRest(match.game);
    this.language = languageOf(match.game);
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
    watcher?: Watcher,
    options?: Pick<MatchOptions, "recordSteps">,
  ): Authority {
    const reader = new ByteReader(saved);
    const { seats, lastPlayer } = reader.json() as {
      seats: SavedSeat[];
      lastPlayer: number;
    };
    const match = Match.resume(game, reader.rest(), options);
    const authority = new Authority(match, run, watcher);
    authority.lastPlayer = lastPlayer;
    for (const { player, played, page, commandsDone, answers } of seats) {
      const away = {
        connected: false,
        ready: false,
        slow: false,
        paused: false,
      };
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
    seat.told = seat.toldEvents = 0;
    seat.flight = new Flight();
    seat.lateMs = 0;
    this.seatsChanged = true;
    return {
      receive: (message, now) => {
        if (seat.link !== link) return false;
        if (this.match.broken) {
          this.tellBroken(link);
          return false;
        }
        let read: ClientMessage;
        try {
          read = readClientMessage(message, this.game);
        } catch (error) {
          // A page left open since another version may say what this one does
          // not know. It is answered, which tells it to reload.
          const run = runMeant(message);
          if (!run || run === this.run) throw error;
          seat.heardAt = now;
          return (seat.follows = false);
        }
        this.receive(seat, read, now);
        return seat.follows;
      },
      closed: () => {
        if (seat.link !== link) return false;
        seat.link = null;
        seat.player = {
          ...seat.player,
          connected: false,
          ready: false,
          slow: false,
          paused: false,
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
    this.restedFrom ??= this.startedAt;
    this.startedAt = null;
  }

  /**
   * Whole milliseconds the host may rest before a step is due, never none: a
   * platform that cuts off the fraction would otherwise wake again and again.
   */
  msToNextStep(now: number): number {
    if (this.stands)
      return Math.max(
        1,
        Math.min(STANDING_EVERY_MS, (this.stands.until ?? Infinity) - now),
      );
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
    this.now = now;
    if (this.standsStill(now)) return;
    const stepMs = 1000 / this.game.stepsPerSecond;
    const begins = now - this.match.world.tick * stepMs;
    // The clocks of those who come back ran on meanwhile.
    if (this.restedFrom !== null)
      this.lostSteps += Math.max(0, begins - this.restedFrom) / stepMs;
    this.restedFrom = null;
    this.startedAt ??= begins;
    if (this.match.broken) return;
    const due = this.exactTick(now);
    const waiting = due - this.match.world.tick;
    if (waiting <= MAX_STEPS_AT_ONCE + 1) this.behindSince = null;
    else this.behindSince ??= now;
    const isTooSlow = now - (this.behindSince ?? now) > CATCH_UP_MS;
    const most = isTooSlow ? MAX_STEPS_AT_ONCE : MAX_STEPS_BEHIND;
    const lost = waiting > most + 1 ? waiting - most : 0;
    this.startedAt += lost * stepMs;
    this.lostSteps += lost;
    this.notePunctuality(Math.max(0, waiting - 1) * stepMs, lost * stepMs);
    const last = this.match.world.tick + MAX_STEPS_AT_ONCE;
    while (
      this.match.world.tick < last &&
      this.match.world.tick + 1 <= this.exactTick(now)
    ) {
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

  private notePunctuality(lateMs: number, lostMs: number): void {
    const late = this.punctuality.look(this.now, lateMs, lostMs);
    if (!late) return;
    const { world } = this.match;
    const entities: Record<string, number> = {};
    for (const { prefab } of world.each())
      entities[prefab] = (entities[prefab] ?? 0) + 1;
    this.watcher.onLate?.({ tick: world.tick, ...late, entities });
  }

  /**
   * Whether the match stands because everybody who plays pauses. Its
   * clock stands with it. A step is taken only to carry out commands and to
   * note who is there, and everybody keeps hearing that it stands.
   */
  private standsStill(now: number): boolean {
    if (!this.game.pauses || this.match.broken) return false;
    const here = this.players.filter(({ connected }) => connected);
    // Whoever still loads cannot ask for a pause, and does not stand in the way
    // of one. In a game that never says who is ready, all of them play.
    const ready = here.filter((player) => player.ready);
    const playing = ready.length > 0 ? ready : here;
    const isPaused =
      playing.length > 0 && playing.every(({ paused }) => paused);
    if (isPaused)
      this.stands = { toldAt: -Infinity, ...this.stands, until: null };
    if (!this.stands) return false;
    if (!isPaused) this.stands.until ??= now + GOES_ON_AFTER_MS;
    if (this.stands.until !== null && now >= this.stands.until) {
      this.stands = null;
      return false;
    }
    this.startedAt = null;
    const isAsked = [...this.seats.values()].some(
      ({ commands }) => commands.length > 0,
    );
    if (isAsked || this.seatsChanged) this.step(true);
    else if (now - this.stands.toldAt < STANDING_EVERY_MS) return true;
    this.stands.toldAt = now;
    this.sendSnapshots();
    return true;
  }

  private get standing(): Standing | null {
    if (!this.stands) return null;
    const { until } = this.stands;
    return { goesOnInMs: until === null ? null : until - this.now };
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
      seat.confirmed = seat.heard = 0;
      seat.waiting.clear();
      seat.stepsReceived = seat.stepsTaken = 0;
      seat.commandsSeen = seat.commandsDone = 0;
      seat.commands = [];
      seat.answers = [];
    }
    seat.echo = message.sentAt;
    seat.heardAt = now;
    const { ready, slow, paused } = message;
    if (
      ready !== seat.player.ready ||
      slow !== seat.player.slow ||
      paused !== (seat.player.paused ?? false)
    ) {
      seat.player = { ...seat.player, ready, slow, paused };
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
      seat.told = seat.toldEvents = seat.confirmed = 0;
    if (message.confirmed <= this.match.world.revision) {
      seat.confirmed = Math.max(seat.confirmed, message.confirmed);
      seat.heard = Math.max(seat.heard, message.confirmed);
      seat.flight.arrived(message.confirmed, now);
    }
    for (const step of message.steps) {
      if (step.tick <= seat.stepsReceived || step.tick > done + MAX_STEPS_AHEAD)
        continue;
      const slack = step.tick - exact;
      if (seat.slack === null || slack < seat.slack) seat.slack = slack;
      if (this.game.awaitsPlayers) {
        seat.waiting.set(step.tick, step);
        seat.stepsReceived = step.tick;
        continue;
      }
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

  /** The steps of a player's own that are due, in their order; each is taken once or never. */
  private takeOwnSteps(seat: Seat, now: number): readonly OwnStep[] {
    const due = [...seat.waiting.keys()]
      .filter((tick) => tick <= now)
      .sort((one, other) => one - other);
    const steps: OwnStep[] = [];
    for (const tick of due) {
      const isTooLate = tick <= now - MAX_AWAITED_STEPS;
      // What a line lost is said again; on one that loses nothing it never was.
      const isMissing =
        !seat.link?.ordered &&
        seat.stepsTaken > 0 &&
        tick > seat.stepsTaken + 1 &&
        tick > now - MAX_AWAITED_STEPS / 2;
      if (isMissing) break;
      if (!isTooLate) steps.push(seat.waiting.get(tick)!);
      seat.waiting.delete(tick);
      seat.stepsTaken = tick;
    }
    if (seat.stepsReceived > 0) {
      seat.report.steps += 1;
      if (steps.length === 0) seat.report.missed += 1;
    }
    return steps;
  }

  private step(still = false): void {
    const tick = this.match.world.tick + 1;
    const { awaitsPlayers } = this.game;
    const controls = new Map<PlayerId, StepControls>();
    const seen = new Map<PlayerId, Sight>();
    const own = new Map<PlayerId, readonly OwnStep[]>();
    const commands: { seat: Seat; number: number; sent: SentCommand }[] = [];
    for (const [id, seat] of this.seats) {
      if (!seat.player.connected) seat.last = null;
      if (still) {
        // What they did before it stood waits for when it goes on.
      } else if (awaitsPlayers) own.set(id, this.takeOwnSteps(seat, tick));
      else {
        const taken = this.takeControls(seat, tick);
        controls.set(id, taken.controls);
        seen.set(id, taken.seen);
      }
      for (const command of seat.commands.splice(0))
        commands.push({ seat, ...command });
    }
    const result = this.match.step({
      ...(this.seatsChanged && {
        players: [...this.seats.values()].map(({ player }) => player),
      }),
      ...(still
        ? { still: true as const }
        : awaitsPlayers
          ? { own }
          : { controls, seen }),
      commands: commands.map(({ sent }) => sent),
    });
    this.seatsChanged = false;
    result.faults.forEach((fault) => this.watcher.onFault?.(fault));
    commands.forEach(({ seat, number }, index) => {
      const answer = result.answers[index];
      if (!answer) return;
      seat.answers.push({ number, answer });
      seat.commandsDone = number;
    });
    const { revision } = this.match.world;
    this.happenings.push(
      ...result.happenings.map((happening) => ({ ...happening, revision })),
    );
  }

  private sendSnapshots(): void {
    const { world, past, options } = this.match;
    const oldest = (past.moments[0]?.revision ?? 0) - 1;
    // While the match stands no snapshot gets old, but what happened does.
    const forgets = world.revision - KEPT_SNAPSHOTS * paceOf(world);
    while (this.happenings.length > 0 && this.happenings[0].revision <= forgets)
      this.happenings.shift();
    const told: Told[] = [];
    const lateSteps = this.lateSteps();
    for (const [id, seat] of this.seats) {
      if (!seat.link || seat.heardAt === null || seat.link.congested())
        continue;
      if (this.lineIsFull(seat)) continue;
      const waited =
        seat.flight.waitedMs(this.now) - (seat.flight.quickestMs ?? 0);
      const pace = paceOf(world) * easeOff(Math.max(seat.lateMs, waited));
      if (!this.stands && seat.told > 0 && world.revision - seat.told < pace)
        continue;
      const { ordered } = seat.link;
      // One picture is enough to answer. A page of another version could not
      // read what follows, and a new one misses nothing by it.
      if (ordered && !seat.follows && seat.told > 0) continue;
      // Someone who has confirmed nothing for a while is told less often: each
      // snapshot is then a whole one.
      if (
        !ordered &&
        world.revision - seat.confirmed > UNHEARD_STEPS &&
        world.revision - seat.told < UNHEARD_EVERY_STEPS
      )
        continue;
      const own = knowledgeOf(world, id);
      // Where two may know the same it is one and the same object from here on.
      const knowledge =
        told.find((one) => sameKnowledge(one.knowledge, own))?.knowledge ?? own;
      const basis = ordered ? seat.told : seat.confirmed;
      for (const revision of seat.known.keys())
        if (revision <= oldest || revision < Math.min(basis, seat.confirmed))
          seat.known.delete(revision);
      const beforeWorld = past.atRevision(basis);
      const beforeKnowledge = seat.known.get(basis);
      const before =
        beforeWorld && beforeKnowledge
          ? { world: beforeWorld, knowledge: beforeKnowledge }
          : null;
      const baseline = before ? basis : 0;
      const heard = Math.max(seat.heard, ordered ? seat.toldEvents : 0);
      seat.known.set(world.revision, knowledge);
      seat.told = seat.toldEvents = world.revision;
      seat.toldAt = this.now;
      seat.flight.sends(world.revision, this.now);
      const writer = this.writer.start();
      writeSnapshotHeader(writer, this.game, {
        tick: world.tick,
        revision: world.revision,
        baseline,
        you: id,
        decidedBy: this.decidedBy,
        lost: Math.round(this.lostSteps),
        standing: this.standing,
        run: this.run,
        seed: options.seed,
        language: this.language,
        echo: seat.echo,
        heldMs: this.now - seat.heardAt,
        stepsReceived: seat.stepsReceived,
        // Before their first there is nothing of their own to be behind.
        stepsTaken:
          this.game.awaitsPlayers && seat.stepsTaken > 0
            ? seat.stepsTaken
            : world.tick,
        lateSteps,
        slack: seat.slack,
        made: world.counterOf(id),
        answers: seat.answers,
        // Nothing of the game's own before the page follows: of another version,
        // it could not read as far as being told so.
        happenings: seat.follows
          ? this.happenings.filter(
              ({ revision, to }) =>
                revision > heard && (to === null || to.includes(id)),
            )
          : [],
      });
      writer.all(this.changesFor(told, knowledge, before));
      seat.link.send(writer.finish());
      seat.slack = null;
    }
  }

  private lateSteps(): SnapshotHeader["lateSteps"] {
    if (!this.game.awaitsPlayers) return [];
    const { tick } = this.match.world;
    return [...this.seats].flatMap(([id, { player, stepsTaken }]) =>
      player.connected && stepsTaken > 0 && stepsTaken < tick
        ? [[id, stepsTaken] as const]
        : [],
    );
  }

  /** What changed for somebody who may know so much, written once for all whom it is the same for. */
  private changesFor(
    told: Told[],
    knowledge: Knowledge,
    before: Seen | null,
  ): Uint8Array {
    const already = told.find(
      (one) =>
        one.knowledge === knowledge &&
        one.before?.world === before?.world &&
        (!before || sameKnowledge(one.before!.knowledge, before.knowledge)),
    );
    if (already) return already.bytes;
    const { world, past } = this.match;
    const { newest } = past;
    const isKept = before !== null && newest?.revision === world.revision;
    const writer = this.changesWriter.start();
    writeSnapshot(
      writer,
      { world, knowledge },
      before,
      isKept ? past.same(before.world, newest) : undefined,
    );
    const bytes = writer.finish();
    told.push({ knowledge, before, bytes });
    return bytes;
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
