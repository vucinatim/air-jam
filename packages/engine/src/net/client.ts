import type { Command, GameEvent, ReadonlyRow } from "../declarations";
import type { EntityId, Fields, PlayerId } from "../fields";
import type { Game } from "../game";
import {
  completeInputState,
  ControlSampler,
  holdControls,
  type AirJamInputState,
  type HeldControls,
  type StepControls,
} from "../input";
import { controlsAtRest, type Answer } from "../match";
import type { Session, SessionStatus } from "../play";
import { fingerprintOf } from "../saved";
import { runSystems, type Happening } from "../step";
import { KEPT_SNAPSHOTS, PastWorlds, SNAPSHOT_STEPS } from "../view";
import { World, type ReadWorld } from "../world";
import { ByteWriter } from "./bytes";
import { GentleClock, RecentSamples } from "./clock";
import { roundControls } from "./controls";
import type { Link } from "./link";
import {
  MAX_COMMANDS_PER_MESSAGE,
  MAX_STEPS_PER_MESSAGE,
  readAuthorityMessage,
  roundSeen,
  writeClientMessage,
  type NumberedCommand,
  type SnapshotHeader,
  type StampedControls,
} from "./messages";
import { Offsets, type MovingPicture } from "./offsets";
import { SharedEntities } from "./shared";
import { readSnapshot } from "./snapshot";

/** Steps the controls should arrive ahead of their time, beyond the worst seen lately. */
const SPARE_STEPS = 1;
/** Furthest the others are shown in the past, and the own controls sent ahead of need. */
const MAX_COVER_MS = 400;
/** Steps the others go on moving by themselves when nothing new arrives. */
const MAX_COAST_STEPS = 8;
const REMEMBER_MS = 8000;
/** A frame this late means that this page stood still, not the line. */
const STOOD_STILL_MS = 100;

/** How the connection and the guessing are doing, for tools and tests. */
export interface ClientReport {
  roundTripMs: number;
  /** Steps the player's own entities are ahead of the newest snapshot's step. */
  aheadSteps: number;
  /** Milliseconds the others are shown in the past of the authority. */
  behindMs: number;
  /** Times the authority saw it differently than guessed here. */
  corrections: number;
  stepsRunAgain: number;
  /** Frames that drew the others with nothing new to go by. */
  coastedFrames: number;
}

interface GuessedStep {
  readonly world: World;
  stamped: StampedControls;
}

export interface NetworkSession extends Session {
  receive(message: Uint8Array, now: number): void;
  readonly report: ClientReport;
}

/**
 * One player's side of a match decided elsewhere. Their own entities, and
 * those they touch, are worked out here at once; everyone else is shown a
 * little in the past, where snapshots from both sides of the moment are known.
 */
export class Client implements NetworkSession {
  me: PlayerId = 0;
  readonly report: ClientReport = {
    roundTripMs: 0,
    aheadSteps: 0,
    behindMs: 0,
    corrections: 0,
    stepsRunAgain: 0,
    coastedFrames: 0,
  };

  /**
   * The share of recent deliveries that come in time to be shown or used, for
   * the others' picture and the own controls. More makes a slow line smooth by
   * holding the others further back; less keeps them recent, and moves them on
   * by themselves when something comes later than that.
   */
  readonly covers = { others: 0.9, own: 1 };

  private readonly shown: World;
  private link: Link | null = null;
  private ended: SessionStatus | null = null;
  private past: PastWorlds;
  private readonly guesses = new Map<number, GuessedStep>();
  private readonly spareWorlds: World[] = [];
  private readonly pictureBefore: MovingPicture;
  private readonly pictureAfter: MovingPicture;
  private offsets: Offsets;
  private readonly atRest: StepControls;
  private readonly sampler: ControlSampler;
  private readonly writer = new ByteWriter();
  private readonly stepMs: number;

  private ownClock: GentleClock;
  private viewClock: GentleClock;
  /** Server steps minus local time in steps, at the quickest delivery seen lately. */
  private quickest = new RecentSamples(REMEMBER_MS);
  private lateness = new RecentSamples(REMEMBER_MS);
  private leadNeeded = new RecentSamples(REMEMBER_MS);
  private lead = 0;
  private readonly fingerprint: number;
  private seed = 0;

  private header: SnapshotHeader | null = null;
  private held: AirJamInputState;
  /** The newest step worked out here. */
  private tick = 0;
  /** The newest snapshot the guesses were compared with. */
  private compared = 0;
  private shared = new SharedEntities();
  /** Others' entities the player removed as a guess, with the step. */
  private guessedGone = new Map<EntityId, number>();
  private stepsToSend: StampedControls[] = [];
  private stepsSinceSent = 0;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private commandNumber = 0;
  private commands: NumberedCommand[] = [];
  private readonly answers = new Map<number, (answer: Answer) => void>();
  private readonly listeners = new Map<
    string,
    Set<(happening: Happening) => void>
  >();
  private upcoming: Happening[] = [];
  private happeningsThrough = 0;
  /** Events already played as guesses, to be claimed by the authority's own. */
  private played: { happening: Happening; key: string }[] = [];
  private now = 0;
  /** The moments last drawn, of the others and of the own. */
  private view = 0;
  private own = 0;
  private lastFrameAt: number | null = null;
  /** When this page last stood still, and the newest step it had to catch up. */
  private stoodStill = { until: Number.NEGATIVE_INFINITY, step: 0 };

  constructor(
    readonly game: Game,
    /** A random number of this page's. */
    private readonly page: number,
  ) {
    this.fingerprint = fingerprintOf(game);
    this.stepMs = 1000 / game.stepsPerSecond;
    this.shown = new World(game);
    this.pictureBefore = { now: new World(game), earlier: new World(game) };
    this.pictureAfter = { now: new World(game), earlier: new World(game) };
    this.atRest = controlsAtRest(game);
    this.sampler = new ControlSampler(game.input);
    this.held = completeInputState(game.input, {});
    this.past = new PastWorlds(game);
    this.offsets = new Offsets(game);
    this.ownClock = this.newOwnClock();
    this.viewClock = this.newViewClock();
  }

  get status(): SessionStatus {
    if (this.ended) return this.ended;
    if (!this.header) return { phase: "joining" };
    return { phase: this.link ? "playing" : "reconnecting" };
  }

  /** Talks to the authority over a new connection from now on, or over none. */
  connect(link: Link | null): void {
    this.link = link;
    // How late things came on the old one says nothing about the new.
    this.quickest = new RecentSamples(REMEMBER_MS);
    this.lateness = new RecentSamples(REMEMBER_MS);
    this.leadNeeded = new RecentSamples(REMEMBER_MS);
    this.lastSentAt = Number.NEGATIVE_INFINITY;
  }

  private newOwnClock(): GentleClock {
    return new GentleClock(this.stepMs, { faster: 0.08, slower: 0.02 }, 30);
  }

  private newViewClock(): GentleClock {
    return new GentleClock(this.stepMs, { faster: 0.05, slower: 0.05 }, 30);
  }

  /** Forgets a run of the match that is over; what comes next is another. */
  private startOver(): void {
    this.past = new PastWorlds(this.game);
    this.offsets = new Offsets(this.game);
    this.ownClock = this.newOwnClock();
    this.viewClock = this.newViewClock();
    this.shared = new SharedEntities();
    this.guessedGone.clear();
    this.clearGuesses(Number.POSITIVE_INFINITY);
    this.stepsToSend = [];
    this.upcoming = [];
    this.played = [];
    this.happeningsThrough = 0;
    this.tick = this.compared = 0;
    this.connect(this.link);
  }

  /** Nothing more will come, so nobody goes on waiting for an answer. */
  private end(status: SessionStatus): void {
    this.ended = status;
    for (const answer of this.answers.values())
      answer({ accepted: false, reason: "The match has ended." });
    this.answers.clear();
  }

  get world(): ReadWorld {
    return this.shown;
  }

  control(held: HeldControls): void {
    this.held = holdControls(this.game.input, this.held, held);
  }

  send<Payload>(command: Command<Payload>, payload: Payload): Promise<Answer> {
    if (this.ended)
      return Promise.resolve({
        accepted: false,
        reason: "The match has ended.",
      });
    this.commandNumber += 1;
    const number = this.commandNumber;
    this.commands.push({ number, name: command.name, payload });
    return new Promise((answer) => this.answers.set(number, answer));
  }

  on<F extends Fields>(
    event: GameEvent<F>,
    listener: (values: ReadonlyRow<F>) => void,
  ): () => void {
    const heard = (happening: Happening) =>
      listener(happening.values as ReadonlyRow<F>);
    const all = this.listeners.get(event.name) ?? new Set();
    this.listeners.set(event.name, all.add(heard));
    return () => all.delete(heard);
  }

  receive(bytes: Uint8Array, now: number): void {
    const message = readAuthorityMessage(bytes, this.game);
    if (message.type === "broken") {
      this.end({ phase: "broken", reason: message.reason });
      return;
    }
    const { header, reader } = message;
    if (header.baseline === 0) {
      if (header.fingerprint !== this.fingerprint) {
        this.end({ phase: "outdated" });
        return;
      }
      this.seed = header.seed;
    }
    if (this.header && header.run !== this.header.run) this.startOver();
    const newest = this.past.newest?.tick ?? 0;
    if (header.tick <= newest) return;
    const baseline = header.baseline ? this.past.at(header.baseline) : null;
    if (header.baseline && !baseline) return;

    const world = this.past.blank();
    world.copy(baseline ?? new World(this.game));
    world.tick = header.tick;
    readSnapshot(reader, world, this.game);
    world.setCounter(header.you, header.made);
    // The others went on by themselves for want of news, and here it is.
    const coasted = this.tick > 0 && this.view > newest;
    if (coasted) this.composeMoving(this.pictureBefore);
    this.past.add(world);
    if (coasted) {
      this.composeMoving(this.pictureAfter);
      this.offsets.add(this.pictureBefore, this.pictureAfter, this.stepMs);
    }
    this.header = header;
    this.me = header.you;

    this.noteTiming(header, now);
    this.stepsToSend = this.stepsToSend.filter(
      ({ tick }) => tick > header.stepsReceived,
    );
    for (const { number, answer } of header.answers) {
      this.answers.get(number)?.(answer);
      this.answers.delete(number);
      this.commands = this.commands.filter((sent) => sent.number !== number);
    }
    for (const happening of header.happenings)
      if (happening.tick > this.happeningsThrough)
        this.upcoming.push(happening);
    this.happeningsThrough = header.tick;
  }

  frame(now: number): void {
    const elapsedMs =
      this.lastFrameAt === null ? 0 : Math.max(0, now - this.lastFrameAt);
    this.lastFrameAt = now;
    this.now = now;
    const stoodStill = elapsedMs > STOOD_STILL_MS;
    const { newest } = this.past;
    const quickest = this.quickest.within(1);
    if (newest && !this.ended && quickest !== null) {
      const serverNow = now / this.stepMs + quickest;
      const behind =
        Math.min(
          this.lateness.within(this.covers.others)!,
          MAX_COVER_MS / this.stepMs,
        ) + SNAPSHOT_STEPS;
      const view = this.viewClock.follow(serverNow - behind, now);
      this.report.behindMs = (serverNow - view) * this.stepMs;
      const own = this.ownClock.follow(serverNow + this.leadTarget(), now);
      this.lead = own - serverNow;

      if (this.tick === 0) {
        this.compared = newest.tick;
        this.tick = Math.max(newest.tick, Math.floor(own));
        this.guessAgain(newest);
      } else {
        const gained = this.shared.look(this.shown, this.me, now, elapsedMs);
        this.takeNews(newest);
        if (gained) this.guessAgain(newest);
      }
      while (this.tick < Math.floor(own)) this.stepOnce(view);
      if (stoodStill)
        // What waited for this page meanwhile is handed over right after.
        this.stoodStill = { until: now + STOOD_STILL_MS, step: this.tick };
      this.view = view;
      this.own = own;
      this.report.aheadSteps = this.tick - newest.tick;
      this.draw(elapsedMs);
      this.playUpcoming(view);
    }
    this.sendDue(now);
  }

  private noteTiming(header: SnapshotHeader, now: number): void {
    const arrived = now / this.stepMs;
    this.quickest.add(header.tick - arrived, now);
    const here =
      now < this.stoodStill.until ||
      now - (this.lastFrameAt ?? now) > STOOD_STILL_MS;
    if (!here)
      this.lateness.add(
        this.quickest.within(1)! - (header.tick - arrived),
        now,
      );
    const roundTripMs = Math.max(
      0,
      ((Math.floor(now) - header.echo) >>> 0) - header.heldMs,
    );
    if (roundTripMs < 60_000) this.report.roundTripMs = roundTripMs;
    if (header.slack !== null && header.stepsReceived > this.stoodStill.step)
      this.leadNeeded.add(this.lead - header.slack + SPARE_STEPS, now);
  }

  private leadTarget(): number {
    const roundTrip = this.report.roundTripMs / this.stepMs;
    const needed = this.leadNeeded.within(this.covers.own);
    if (needed === null) return roundTrip + SPARE_STEPS + 2;
    return Math.max(
      0,
      Math.min(needed, roundTrip + MAX_COVER_MS / this.stepMs),
    );
  }

  /** Whether an entity is worked out here rather than shown as it was. */
  private isHere(world: World, slot: number): boolean {
    return (
      world.owners.array[slot] === this.me ||
      this.shared.has(world.ids.array[slot])
    );
  }

  /** Takes one new step with the controls held now. */
  private stepOnce(view: number): void {
    const tick = this.tick + 1;
    const stamped: StampedControls = {
      tick,
      controls: roundControls(this.game.input, this.sampler.sample(this.held)),
      seen: roundSeen(tick, Math.min(view, tick)),
    };
    this.stepsToSend.push(stamped);
    this.stepsSinceSent += 1;
    const touched = this.guess(stamped, true);
    this.tick = tick;
    if (touched) this.guessAgain(this.past.newest!);
  }

  /**
   * Works out one step: everyone else as the player saw them then, their own
   * as the step before left them. Returns whether the player changed
   * something nobody owns that was not worked out here before.
   */
  private guess(stamped: StampedControls, first: boolean): boolean {
    const { tick, controls, seen } = stamped;
    const world = this.guesses.get(tick)?.world ?? this.blankWorld();
    this.guesses.set(tick, { world, stamped });
    this.compose(world, seen, this.guesses.get(tick - 1)?.world ?? null);
    world.tick = tick;
    world.guessed = true;
    world.touches.slots.clear();
    const others = new Set<EntityId>();
    for (const slot of world.living())
      if (!this.isHere(world, slot)) others.add(world.ids.array[slot]);

    const happenings: Happening[] = [];
    runSystems(this.game, {
      world,
      seed: this.seed,
      secret: null,
      controls: (player) => (player === this.me ? controls : this.atRest),
      seen: () => world,
      moves: ({ id, owner }) => owner === this.me || this.shared.has(id),
      watch: this.me,
      happenings,
    });
    this.playGuessed(happenings, first);
    for (const id of others)
      if (world.slotOf(id) === undefined) this.guessedGone.set(id, tick);

    let touched = false;
    for (const slot of world.touches.slots) {
      const id = world.ids.array[slot];
      if (id === 0 || world.owners.array[slot] !== 0) continue;
      if (!this.shared.has(id)) touched = true;
      this.shared.touch(id, this.now);
    }
    return touched;
  }

  /** Puts together the world a step starts from. */
  private compose(target: World, seen: number, before: World | null): void {
    const newest = this.past.newest!;
    this.past.show(target, Math.min(seen, newest.tick + MAX_COAST_STEPS));
    target.takeFacts(newest);
    const own = before ?? newest;
    for (const slot of target.living())
      if (
        this.isHere(target, slot) ||
        this.guessedGone.has(target.ids.array[slot])
      )
        target.removeAt(slot);
    target.sweep();
    for (const slot of own.living())
      if (this.isHere(own, slot)) target.take(own, slot);
    target.takeCounter(own, this.me);
  }

  /** Holds the guesses against a new snapshot, and guesses again where they differ. */
  private takeNews(newest: World): void {
    if (newest.tick === this.compared) return;
    this.compared = newest.tick;
    for (const [id, tick] of this.guessedGone)
      if (tick <= newest.tick) this.guessedGone.delete(id);
    if (this.tick <= newest.tick) {
      // The match went on without us, as after a pause of this page.
      this.tick = newest.tick;
      this.clearGuesses(Number.POSITIVE_INFINITY);
      return;
    }
    const guess = this.guesses.get(newest.tick)?.world;
    if (!guess || !this.sameHere(guess, newest)) {
      this.report.corrections += 1;
      this.composeMoving(this.pictureBefore);
      this.guessAgain(newest);
      this.composeMoving(this.pictureAfter);
      this.offsets.add(this.pictureBefore, this.pictureAfter, this.stepMs);
    }
    this.clearGuesses(newest.tick);
  }

  private sameHere(guess: World, truth: World): boolean {
    if (guess.counterOf(this.me) !== truth.counterOf(this.me)) return false;
    for (const slot of truth.living())
      if (
        this.isHere(truth, slot) &&
        !guess.sameEntity(truth, truth.ids.array[slot])
      )
        return false;
    for (const slot of guess.living())
      if (
        this.isHere(guess, slot) &&
        truth.slotOf(guess.ids.array[slot]) === undefined
      )
        return false;
    return true;
  }

  /** Starts over from what the authority confirmed and takes every step since again. */
  private guessAgain(newest: World): void {
    for (let round = 0; round < 3; round += 1) {
      let touched = false;
      // The first step stands on the confirmed world, not on an older guess.
      this.releaseGuess(newest.tick);
      for (let tick = newest.tick + 1; tick <= this.tick; tick += 1) {
        const stamped = this.guesses.get(tick)?.stamped ?? {
          tick,
          controls: this.atRest,
          seen: newest.tick,
        };
        touched = this.guess(stamped, false) || touched;
        this.report.stepsRunAgain += 1;
      }
      if (!touched) return;
    }
  }

  /**
   * Puts together the picture of the moments last drawn: everyone else a
   * little in the past, the player's own now, and what nobody owns somewhere
   * between the two.
   */
  private composePicture(target: World, view: number, own: number): void {
    const { past } = this;
    past.show(target, Math.min(view, past.newest!.tick + MAX_COAST_STEPS));
    const latest = this.guesses.get(this.tick)?.world;
    if (!latest) return;
    for (const slot of target.living())
      if (this.isHere(target, slot)) target.removeAt(slot);
    target.sweep();
    // Steps are drawn from one behind the newest, so there is always a next.
    const now = own - 1;
    for (const slot of latest.living()) {
      if (!this.isHere(latest, slot)) continue;
      const id = latest.ids.array[slot];
      const mine = latest.owners.array[slot] === this.me;
      const moment = mine ? 1 : this.shared.momentOf(id);
      this.takeAt(
        target,
        id,
        Math.min(this.tick, view + (now - view) * moment),
      );
    }
  }

  /** Takes over one entity as it was at a step, from snapshots or from guesses. */
  private takeAt(target: World, id: EntityId, tick: number): void {
    const newest = this.past.newest!;
    if (tick <= newest.tick) {
      const { earlier, later, amount } = this.past.around(tick);
      target.takeBlend(earlier, later, id, amount);
      return;
    }
    const after = Math.ceil(tick);
    const later = this.guesses.get(after)?.world;
    const earlier =
      after - 1 <= newest.tick ? newest : this.guesses.get(after - 1)?.world;
    if (later && earlier)
      target.takeBlend(earlier, later, id, tick - (after - 1));
  }

  private draw(elapsedMs: number): void {
    const coasting = this.view > this.past.newest!.tick;
    if (coasting) this.report.coastedFrames += 1;
    this.composePicture(this.shown, this.view, this.own);
    this.offsets.draw(this.shown, elapsedMs);
  }

  private composeMoving({ now, earlier }: MovingPicture): void {
    this.composePicture(now, this.view, this.own);
    this.composePicture(earlier, this.view - 1, this.own - 1);
  }

  private playGuessed(happenings: readonly Happening[], first: boolean): void {
    for (const happening of happenings) {
      if (happening.to && !happening.to.includes(this.me)) continue;
      const key = keyOf(happening);
      const known = this.played.some(
        (one) =>
          one.key === key &&
          Math.abs(one.happening.tick - happening.tick) <= (first ? 0 : 30),
      );
      if (known) continue;
      this.played.push({ happening, key });
      this.tell(happening);
    }
    while (
      this.played.length > 0 &&
      this.played[0].happening.tick < this.tick - KEPT_SNAPSHOTS * 2
    )
      this.played.shift();
  }

  private playUpcoming(view: number): void {
    this.upcoming = this.upcoming.filter((happening) => {
      const key = keyOf(happening);
      const guessed = this.played.findIndex(
        (one) =>
          one.key === key &&
          Math.abs(one.happening.tick - happening.tick) <= 30,
      );
      if (guessed >= 0) {
        this.played.splice(guessed, 1);
        return false;
      }
      if (happening.tick > view) return true;
      this.tell(happening);
      return false;
    });
  }

  private tell(happening: Happening): void {
    for (const listener of this.listeners.get(happening.event.name) ?? [])
      listener(happening);
  }

  private sendDue(now: number): void {
    if (!this.link || this.ended) return;
    // Before the first word on a connection there are no steps to go by.
    if (
      this.quickest.within(1) === null
        ? now - this.lastSentAt < SNAPSHOT_STEPS * this.stepMs
        : this.stepsSinceSent < SNAPSHOT_STEPS
    )
      return;
    if (this.link.congested()) return;
    this.stepsSinceSent = 0;
    this.lastSentAt = now;
    if (this.stepsToSend.length > MAX_STEPS_PER_MESSAGE)
      this.stepsToSend = this.stepsToSend.slice(-MAX_STEPS_PER_MESSAGE);
    const writer = this.writer.start();
    writeClientMessage(writer, this.game, {
      page: this.page,
      run: this.header?.run ?? 0,
      sentAt: Math.floor(now),
      confirmed: this.past.newest?.tick ?? 0,
      steps: this.stepsToSend,
      commands: this.commands.slice(0, MAX_COMMANDS_PER_MESSAGE),
    });
    this.link.send(writer.finish());
  }

  private blankWorld(): World {
    return this.spareWorlds.pop() ?? new World(this.game);
  }

  private releaseGuess(tick: number): void {
    const guess = this.guesses.get(tick);
    if (!guess) return;
    this.spareWorlds.push(guess.world);
    this.guesses.delete(tick);
  }

  /** Forgets the guesses before a step the authority has confirmed. */
  private clearGuesses(before: number): void {
    for (const tick of this.guesses.keys())
      if (tick < before) this.releaseGuess(tick);
  }
}

const keyOf = ({ event, source }: Happening): string =>
  `${event.name}/${source.system}/${source.entity}`;
