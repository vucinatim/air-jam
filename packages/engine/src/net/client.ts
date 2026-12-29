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
import { controlsAtRest, takePayload, type Answer } from "../match";
import type { Session, SessionStatus, Standing } from "../play";
import { runSystems, type Happening } from "../step";
import { paceOf, PastWorlds, type Sight } from "../view";
import { World, type ReadWorld } from "../world";
import { ByteWriter } from "./bytes";
import { easeOff, Flight, GentleClock, RecentSamples } from "./clock";
import { roundControls } from "./controls";
import { FriendTimes } from "./friends";
import { LineWatch } from "./line-watch";
import type { Link } from "./link";
import {
  languageOf,
  MAX_COMMANDS_OPEN,
  MAX_COMMANDS_PER_MESSAGE,
  MAX_PAYLOAD_LENGTH,
  MAX_STEPS_AHEAD,
  MAX_STEPS_PER_MESSAGE,
  readAuthorityMessage,
  roundFriend,
  roundSeen,
  writeClientMessage,
  type NumberedCommand,
  type SnapshotHeader,
  type StampedControls,
} from "./messages";
import { Offsets, type MovingPicture } from "./offsets";
import { Played, stepOf, type Known } from "./played";
import { SharedEntities } from "./shared";
import { readSnapshot } from "./snapshot";
import { distance, Speeds } from "./speeds";

/** Steps the controls should arrive ahead of their time, beyond the worst seen lately. */
const SPARE_STEPS = 1;
/** Furthest the others are shown in the past, and the own controls sent ahead of need. */
const MAX_COVER_MS = 400;
const REMEMBER_MS = 8000;
/** Steps a guessed event is remembered for, to be claimed by the authority's own. */
const REMEMBERED_STEPS = 128;
const REMEMBER_LEAD_MS = 5000;
const REMEMBER_GAPS_MS = 2000;
/** A round trip this much longer than the quickest, and controls come too late to count. */
const OUT_OF_REACH_MS = MAX_COVER_MS;
/** For as long as this, or it is only a stall. */
const POOR_AFTER_MS = 1_000;
/** Below this they count again. */
const IN_REACH_MS = 300;
/** Steps after which nobody needs to hear of a step any more. */
const STALE_STEPS = 30;
/** Where the match awaits them, they are worth saying for as long as it does. */
const AWAITED_STEPS = 60;
/**
 * Once a picture has spent this on working steps out again, it begins no other. A page that fell behind
 * has hundreds of them, and doing them all at once would keep it behind; so it
 * goes on in the next picture, and shows what it had until they are done.
 */
const AGAIN_MS = 8;
/**
 * A page too slow to get there within this leaves out the steps it still
 * lacks: the authority's word is shown late or a little off, but it is shown.
 */
const AGAIN_FOR_MS = 250;
/** Behind this many steps only what was held is kept, and behind so many nothing. */
const WORLDS_KEPT = 240;
const STEPS_KEPT = 1200;
/**
 * More own steps than this due at once, and the page was away: it froze, or its
 * line was cut. Nobody played them, and a match holds controls no longer either.
 */
const MISSED_STEPS = 12;
/** A page that always draws so seldom is not away: only so many times its usual pause is. */
const MISSED_PAUSES = 3;
/** A frame this late means that this page stood still, not the line. */
const STOOD_STILL_MS = 100;
/** Steps after catching up before a report speaks only of steps taken in time. */
const CAUGHT_UP_STEPS = 8;
/** The authority answers with its next snapshot. */
const ANSWER_MS = 50;
/** Behind an answer this late nothing more is sent, but for one message as often. */
const SILENT_MS = 1_000;
const JOIN_AGAIN_MS = 1_000;
/** How often a hidden page answers what it hears: often enough not to be taken for gone. */
const AWAY_ANSWERS_MS = 1_000;
/** How often a page speaks while the match stands. */
const STANDING_ANSWERS_MS = 100;

/** How the connection and the guessing are doing, for tools and tests. */
export interface ClientReport {
  roundTripMs: number;
  /** Steps the player's own entities are ahead of the newest snapshot's step. */
  aheadSteps: number;
  /** Milliseconds the others are shown in the past of the authority. */
  behindMs: number;
  /** Times the authority saw it differently than guessed here. */
  corrections: number;
  /** How far the player's own entities were moved by them, all together, in the game's unit. */
  movedByCorrections: number;
  stepsRunAgain: number;
  /** The line is too full for controls to count; the player should be told. */
  poor: boolean;
  /** The line is too slow to play well, as everybody reads from `Player.slow`. */
  slow: boolean;
  /** Frames that drew the others with nothing new to go by. */
  coastedFrames: number;
}

interface GuessedStep {
  /** Null once it is too long ago to be shown or compared. */
  world: World | null;
  /** What was held and seen; null where the page only stands since it came back, and nothing was done. */
  stamped: StampedControls | null;
}

/** Own steps being worked out again from what the authority said, apart from those shown meanwhile. */
interface Remaking {
  readonly made: Map<number, GuessedStep>;
  /** The step the authority's word stands at. */
  readonly from: number;
  next: number;
  before: World | null;
  /** Whether something came to be worked out here meanwhile, so that it has to be done once more. */
  touched: boolean;
  readonly round: number;
  /** When this page began with it, however many rounds it takes. */
  readonly since: number;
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
  run = 0;
  decidedBy: PlayerId | null = null;
  readonly report: ClientReport = {
    roundTripMs: 0,
    aheadSteps: 0,
    behindMs: 0,
    corrections: 0,
    movedByCorrections: 0,
    stepsRunAgain: 0,
    poor: false,
    slow: false,
    coastedFrames: 0,
  };

  /**
   * The share of recent deliveries that come in time to be shown or used, for
   * the others' picture and the own controls. More makes a slow line smooth by
   * holding the others further back; less keeps them recent, and moves them on
   * by themselves when something comes later than that.
   */
  readonly covers = {
    others: 0.7,
    own: 0.8,
    /** Steps the others go on by themselves when nothing new comes, slowing to a rest. */
    coast: 8,
    /** Milliseconds a small mistake in the picture takes to bend right, four times over. */
    bendMs: 55,
  };

  private readonly shown: World;
  private readonly speeds = new Speeds();
  /** Snapshots came since the last frame, and `pictureBefore` is how it stood without them. */
  private hasNews = false;
  private link: Link | null = null;
  private nobodyDecides = false;
  /** Whether the match was heard on this connection; an open line alone proves nothing. */
  private isHeard = false;
  private ended: SessionStatus | null = null;
  private past: PastWorlds;
  private readonly guesses = new Map<number, GuessedStep>();
  private readonly spareWorlds: World[] = [];
  private readonly sight: World;
  private readonly pictureBefore: MovingPicture;
  private readonly pictureAfter: MovingPicture;
  private offsets: Offsets;
  private readonly atRest: StepControls;
  private readonly sampler: ControlSampler;
  private readonly writer = new ByteWriter();
  private readonly stepMs: number;
  /** What an entity has to carry for each of the game's systems, as places among a world's stores. */
  private readonly movers: readonly (readonly number[])[];

  private ownClock: GentleClock;
  private viewClock: GentleClock;
  /** Server steps minus local time in steps, at the quickest delivery seen lately. */
  private quickest = new RecentSamples(REMEMBER_MS);
  private lateness = new RecentSamples(REMEMBER_MS);
  private leadNeeded = new RecentSamples(REMEMBER_LEAD_MS);
  /** Messages under way, by when they were sent. */
  private flight = new Flight();
  private lateMs = 0;
  /** Steps the match has left out; its clock went back by as much. */
  private lost = 0;
  /**
   * Whether it said so just now, and this page waits for it. A page that hardly
   * gets to read its mail looks the same to itself, and must not.
   */
  private waits = false;
  private newsAt = 0;
  /** When controls last came in time, as far as this page can tell. */
  private reachedAt = 0;
  /** The newest step and command said on this connection. */
  private saidStep = 0;
  private saidCommand = 0;
  /** A snapshot came that builds on one this page does not have. */
  private lostTrack = false;
  private lead = 0;
  private readonly language: number;
  private seed = 0;

  private header: SnapshotHeader | null = null;
  private held: AirJamInputState;
  /** The newest step worked out here. */
  private tick = 0;
  /** The newest snapshot the guesses were compared with. */
  private compared = 0;
  private remaking: Remaking | null = null;
  /** The steps done again so far, while one of them looks back at them. */
  private lookup: Remaking["made"] | null = null;
  /** What this picture may still spend on it. */
  private againMs = 0;
  private shared = new SharedEntities();
  private friends: FriendTimes;
  /** Others' entities the player removed as a guess, with the step. */
  private guessedGone = new Map<
    EntityId,
    { readonly tick: number; agreedAt: number | null }
  >();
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
  private upcoming: Known[] = [];
  private happeningsThrough = 0;
  /** Events already played as guesses, to be claimed by the authority's own. */
  private played = new Played();
  private now = 0;
  /** The moments last drawn, of the others and of the own. */
  private view = 0;
  private own = 0;
  private lastFrameAt: number | null = null;
  private readonly lineWatch = new LineWatch();
  private isReady = false;
  private isPaused = false;
  private stands: Standing | null = null;
  /** See `turnAway`. */
  private away = false;
  /** Milliseconds between this page's own frames lately. */
  private readonly gaps = new RecentSamples(REMEMBER_GAPS_MS);
  /** When this page last stood still, and the newest step it had to catch up. */
  private stoodStill = { until: Number.NEGATIVE_INFINITY, step: 0 };

  constructor(
    readonly game: Game,
    /** A random number of this page's. */
    private readonly page: number,
    /** Milliseconds by which the host tells how long working something out takes; without it, no time at all. */
    private readonly clock = () => 0,
  ) {
    this.language = languageOf(game);
    if (game.awaitsPlayers) {
      // Nobody loses by seeing the rest a little later. Steps that come late are taken all
      // the same, and each friend is shown in their own time, so nobody has to act sooner for it.
      this.covers.others = 0.9;
      this.covers.own = 0.8;
    }
    this.stepMs = 1000 / game.stepsPerSecond;
    this.movers = game.systems.flatMap((one) =>
      one.type === "system"
        ? [one.components.map((component) => game.world.indexOf(component))]
        : [],
    );
    this.shown = new World(game);
    this.sight = new World(game);
    this.pictureBefore = { now: new World(game), earlier: new World(game) };
    this.pictureAfter = { now: new World(game), earlier: new World(game) };
    this.atRest = controlsAtRest(game);
    this.sampler = new ControlSampler(game.input);
    this.held = completeInputState(game.input, {});
    this.past = new PastWorlds(game);
    this.friends = new FriendTimes(this.stepMs);
    this.offsets = new Offsets(game);
    this.ownClock = this.newOwnClock();
    this.viewClock = this.newViewClock();
  }

  get status(): SessionStatus {
    if (this.ended) return this.ended;
    if (this.nobodyDecides) return { phase: "waiting" };
    if (!this.header) return { phase: "joining" };
    return { phase: this.isHeard ? "playing" : "reconnecting" };
  }

  /** Talks to the authority over a new connection from now on, or over none. */
  connect(link: Link | null): void {
    this.link = link;
    this.nobodyDecides = false;
    this.isHeard = false;
    // How late things came on the old one says nothing about the new.
    this.judgeAnew();
    this.flight = new Flight();
    this.reachedAt = this.now;
    this.saidStep = this.saidCommand = 0;
    this.lostTrack = false;
    this.lastSentAt = Number.NEGATIVE_INFINITY;
  }

  private newOwnClock(): GentleClock {
    // Nobody's own figure goes back in time, however wrong the line was judged at first.
    return new GentleClock(
      this.stepMs,
      { faster: 0.3, slower: 0.12 },
      { on: 30, back: Number.POSITIVE_INFINITY },
    );
  }

  private newViewClock(): GentleClock {
    return new GentleClock(
      this.stepMs,
      { faster: 0.25, slower: 0.15 },
      { on: 30, back: 30 },
    );
  }

  /** Forgets a run of the match that is over; what comes next is another. */
  private startOver(): void {
    this.past = new PastWorlds(this.game);
    this.offsets = new Offsets(this.game);
    this.ownClock = this.newOwnClock();
    this.viewClock = this.newViewClock();
    this.shared = new SharedEntities();
    this.friends = new FriendTimes(this.stepMs);
    this.guessedGone.clear();
    this.clearGuesses(Number.POSITIVE_INFINITY);
    this.stepsToSend = [];
    this.upcoming = [];
    this.played = new Played();
    this.happeningsThrough = 0;
    this.tick = this.compared = this.lost = 0;
    this.waits = false;
    this.remaking = null;
    this.stands = null;
    this.hasNews = false;
    this.connect(this.link);
  }

  /** Whether this page's part in the match is over for good. */
  get hasEnded(): boolean {
    return this.ended !== null;
  }

  /** Whoever decides the match is not there; the next connection ends this. */
  wait(): void {
    this.nobodyDecides = true;
  }

  /** Nothing more will come, so nobody goes on waiting for an answer. */
  end(status: SessionStatus): void {
    this.ended = status;
    for (const answer of this.answers.values())
      answer({ accepted: false, reason: "The match has ended." });
    this.answers.clear();
  }

  get world(): ReadWorld {
    return this.shown;
  }

  get ownTime(): number {
    // Steps are drawn from one behind the newest.
    return this.tick === 0
      ? this.shown.time
      : (this.own - 1) / this.game.stepsPerSecond;
  }

  ready(): void {
    if (this.isReady) return;
    this.isReady = true;
    // A page that loads stands still again and again, and a match that only
    // just began does too. Neither says how the line will be to play on.
    this.judgeAnew();
  }

  pause(wanted: boolean): void {
    this.isPaused = wanted;
  }

  get standing(): Standing | null {
    return this.stands;
  }

  /** Forgets how late things came. */
  private judgeAnew(): void {
    this.quickest = new RecentSamples(REMEMBER_MS);
    this.lateness = new RecentSamples(REMEMBER_MS);
    this.leadNeeded = new RecentSamples(REMEMBER_LEAD_MS);
    this.lateMs = 0;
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
    const taken = takePayload(command.name, payload);
    if (
      taken.unfit ||
      (JSON.stringify(taken.payload) ?? "").length > MAX_PAYLOAD_LENGTH
    )
      return Promise.resolve({
        accepted: false,
        reason: `${command.name} cannot carry that.`,
      });
    this.commandNumber += 1;
    const number = this.commandNumber;
    this.commands.push({ number, name: command.name, ...taken });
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
    if (this.ended) return;
    const message = readAuthorityMessage(bytes, this.game, this.language);
    if (message.type === "outdated") {
      this.end({ phase: "outdated" });
      return;
    }
    if (message.type === "broken") {
      this.end({ phase: "broken", reason: message.reason });
      return;
    }
    const { header, reader } = message;
    if (header.baseline === 0) this.seed = header.seed;
    if (this.header && header.run !== this.header.run) this.startOver();
    const newest = this.past.newest?.revision ?? 0;
    if (header.revision === newest && header.standing && this.header) {
      this.hearStanding(header, now);
      return;
    }
    if (header.revision <= newest) return;
    const baseline = header.baseline
      ? this.past.atRevision(header.baseline)
      : null;
    this.lostTrack = header.baseline !== 0 && !baseline;
    if (this.lostTrack) return;

    const world = this.past.blank();
    world.copy(baseline ?? new World(this.game));
    world.tick = header.tick;
    world.revision = header.revision;
    readSnapshot(reader, world, this.game);
    world.setCounter(header.you, header.made);
    if (this.tick > 0 && !this.hasNews) {
      // How the picture stood before anything new was known.
      this.composeMoving(this.pictureBefore);
      this.hasNews = true;
    }
    const { newest: last } = this.past;
    this.past.add(world);
    if (this.game.awaitsPlayers)
      this.friends.heard(world, new Map(header.lateSteps), now);
    if (last) this.speeds.watch(last, world, this.past.same(last, world));
    this.header = header;
    this.isHeard = true;
    this.me = header.you;
    this.decidedBy = header.decidedBy;

    if (header.standing) this.hearStanding(header, now);
    else {
      // How late things came is counted from when it goes on.
      if (this.stands || header.lost !== this.lost) this.judgeAnew();
      this.waits ||= header.lost > this.lost;
      this.lost = header.lost;
      this.stands = null;
      this.noteTiming(header, now);
    }
    this.stepsToSend = this.stepsToSend.filter(
      ({ tick }) => tick > header.stepsReceived,
    );
    for (const { number, answer } of header.answers) {
      this.answers.get(number)?.(answer);
      this.answers.delete(number);
      this.commands = this.commands.filter((sent) => sent.number !== number);
    }
    // What happens unseen is over; told on return, it would all come at once.
    if (this.away) this.upcoming = [];
    else
      this.upcoming.push(
        ...recognize(
          header.happenings.filter(
            ({ revision }) => revision > this.happeningsThrough,
          ),
        ),
      );
    this.happeningsThrough = header.revision;
    if (this.away && this.link && now - this.lastSentAt >= AWAY_ANSWERS_MS)
      this.say(this.link, now);
  }

  /** The match stands: its word says that the line lives, and nothing about how late steps come. */
  private hearStanding(header: SnapshotHeader, now: number): void {
    this.stands = header.standing;
    this.isHeard = true;
    this.newsAt = this.reachedAt = now;
    this.flight.arrived(header.echo, now);
  }

  /** One picture while the match stands: no time passes, but what commands changed is shown. */
  private frameStanding(newest: World, now: number, elapsedMs: number): void {
    this.ownClock.rest(now);
    // Everything else comes to where it really stands, and both see alike.
    this.view = Math.max(
      this.view,
      Math.min(newest.tick, this.view + elapsedMs / this.stepMs),
    );
    this.viewClock.rest(now, this.view);
    this.friends.follow(this.othersAt(this.view), now);
    this.reachedAt = now;
    this.sampler.forget(this.held);
    if (this.isBehind(newest)) {
      if (!this.hasNews) this.composeMoving(this.pictureBefore);
      this.takeIn(newest);
      this.bend();
    }
    this.hasNews = false;
    this.draw(elapsedMs);
    this.playUpcoming(this.view);
    const { link } = this;
    if (link && now - this.lastSentAt >= STANDING_ANSWERS_MS)
      this.say(link, now);
  }

  frame(now: number): void {
    const elapsedMs =
      this.lastFrameAt === null ? 0 : Math.max(0, now - this.lastFrameAt);
    this.lastFrameAt = now;
    this.now = now;
    const stoodStill = elapsedMs > STOOD_STILL_MS;
    const usualMs = this.gaps.within(0.5) ?? 0;
    this.againMs = AGAIN_MS;
    this.gaps.add(elapsedMs, now);
    const { newest } = this.past;
    if (newest && !this.ended && this.stands && this.tick > 0)
      return this.frameStanding(newest, now, elapsedMs);
    const quickest = this.quickest.within(1);
    if (newest && !this.ended && quickest !== null) {
      const serverNow = now / this.stepMs + quickest;
      const behind =
        Math.min(
          this.lateness.within(this.covers.others)!,
          MAX_COVER_MS / this.stepMs,
        ) + this.pace;
      const view = this.viewClock.follow(serverNow - behind, now);
      this.report.behindMs = (serverNow - view) * this.stepMs;
      this.watchLine(now);
      const target = serverNow + this.leadTarget();
      let own = this.ownClock.follow(target, now, this.waits);
      // Steps the match has, or still gets, stay; the figure only stood after them.
      const played = Math.max(
        this.header!.stepsReceived,
        this.saidStep,
        this.stepsToSend.at(-1)?.tick ?? 0,
      );
      const latest = Math.min(
        Math.floor(serverNow) + MAX_STEPS_AHEAD,
        Math.max(Math.ceil(target), played),
      );
      if (this.waits && this.tick > latest) {
        this.setBack(latest);
        this.ownClock.rest(now, (own = latest));
      }
      this.waits &&= own - target > SPARE_STEPS;
      this.lead = own - serverNow;

      // What was bending when the page froze goes on bending, not all at once.
      let drawnMs = elapsedMs;
      if (this.tick === 0) {
        this.compared = newest.revision;
        this.tick = Math.max(newest.tick, Math.floor(own));
        this.putRight(newest);
      } else {
        const missed = Math.max(
          MISSED_STEPS,
          (MISSED_PAUSES * usualMs) / this.stepMs,
        );
        const wasAway =
          Math.floor(own) - this.tick > missed ||
          (this.hasNews && this.isLeftBehind(newest));
        let isMoving = this.hasNews;
        const shownBefore = () => {
          if (!isMoving) this.composeMoving(this.pictureBefore);
          isMoving = true;
        };
        if (wasAway) {
          shownBefore();
          this.comeBack(newest, own);
          drawnMs = Math.min(elapsedMs, usualMs);
        }
        if (this.isBehind(newest)) {
          shownBefore();
          this.takeIn(newest);
        }
        if (isMoving) this.bend();
        this.hasNews = false;
        const gained = this.shared.look({
          drawn: this.shown,
          me: this.me,
          speeds: this.speeds,
          view: this.othersAt(view),
          own: own - 1,
          now,
          passed: elapsedMs / this.stepMs,
          isMoved: (slot) => this.isMoved(this.shown, slot),
        });
        if (gained) this.correct(() => this.putRight(newest));
      }
      // Before the steps, which say how the friends were shown.
      this.friends.follow(this.othersAt(view), now);
      while (this.tick < Math.floor(own)) this.stepOnce(view);
      if (stoodStill)
        // What waited for this page meanwhile is handed over right after.
        this.stoodStill = { until: now + STOOD_STILL_MS, step: this.tick };
      this.view = view;
      this.own = own;
      this.report.aheadSteps = this.tick - newest.tick;
      if (this.link) {
        this.lineWatch.look(now, {
          unansweredMs: this.unansweredMs,
          isFull: this.report.poor,
          struggles: this.struggles,
        });
        // Whoever decides the match has no line to it that could be slow.
        this.report.slow = this.lineWatch.slow && this.me !== this.decidedBy;
      }
      this.draw(drawnMs);
      this.playUpcoming(view);
    } else this.sampler.forget(this.held);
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
    this.lateMs =
      (this.quickest.within(1)! - (header.tick - arrived)) * this.stepMs;
    this.newsAt = now;
    this.flight.arrived(header.echo, now);
    const roundTripMs = Math.max(
      0,
      ((Math.floor(now) - header.echo) >>> 0) - header.heldMs,
    );
    if (roundTripMs < 60_000) this.report.roundTripMs = roundTripMs;
    if (
      header.slack !== null &&
      header.stepsReceived > this.stoodStill.step + CAUGHT_UP_STEPS
    )
      this.leadNeeded.add(this.lead - header.slack + SPARE_STEPS, now);
  }

  private leadTarget(): number {
    const quickest =
      (this.flight.quickestMs ?? this.report.roundTripMs) / this.stepMs;
    const needed = this.leadNeeded.within(this.covers.own);
    if (needed === null) return quickest + SPARE_STEPS + 2;
    return Math.max(0, Math.min(needed, quickest + MAX_COVER_MS / this.stepMs));
  }

  /** How much longer than the quickest a message now takes there and back. */
  private delayedMs(now: number): number {
    const { quickestMs } = this.flight;
    if (quickestMs === null) return 0;
    // What has no answer yet has taken at least this long.
    const waited = this.flight.waitedMs(now) - ANSWER_MS;
    return Math.max(this.report.roundTripMs, waited) - quickestMs;
  }

  /**
   * How long moves go unanswered because of the line: how much earlier than
   * the news of a step its controls have to leave, and how late that news comes.
   * Counted in parts of steps, so it is the same however seldom a game steps.
   */
  private get unansweredMs(): number {
    const needed = this.leadNeeded.within(this.covers.own);
    if (needed === null) return this.report.roundTripMs;
    const late = this.lateness.within(this.covers.others) ?? 0;
    return (needed - SPARE_STEPS + late) * this.stepMs;
  }

  /**
   * Notices a line too full for controls to arrive in time. They would be
   * lived through seconds late, so none are taken, and the player is told.
   */
  private watchLine(now: number): void {
    const { poor } = this.report;
    // A message waits for a slow page twice, to leave and to be read. One
    // hitch may excuse a line, but never clears one that was found full.
    const gap = this.gaps.within(poor ? 0.5 : 1) ?? 0;
    const delayed = this.delayedMs(now) - (gap > STOOD_STILL_MS ? gap * 2 : 0);
    if (delayed <= (poor ? IN_REACH_MS : OUT_OF_REACH_MS)) this.reachedAt = now;
    // A stall after a lost packet passes by itself; a full line stays.
    this.report.poor = now - this.reachedAt > POOR_AFTER_MS;
    if (!poor || this.report.poor) return;
    // It is well again: what the full line taught no longer holds.
    this.leadNeeded = new RecentSamples(REMEMBER_LEAD_MS);
    this.lateness = new RecentSamples(REMEMBER_MS);
    this.lateness.add(this.lateMs / this.stepMs, now);
  }

  /** Whether this page draws fewer than ten pictures a second lately, however they are spread. */
  private get struggles(): boolean {
    return this.gaps.mean > STOOD_STILL_MS;
  }

  /** The newest of the player's own steps that is in the newest snapshot. */
  private get taken(): number {
    return Math.min(this.header!.stepsTaken, this.past.newest!.tick);
  }

  private get pace(): number {
    return this.past.newest ? paceOf(this.past.newest) : 2;
  }

  /**
   * Whether any system would move an entity. What only rules move cannot be
   * worked out here, so it is shown with the others, however near it is.
   */
  private isMoved(world: World, slot: number): boolean {
    return this.movers.some((stores) =>
      stores.every((index) => world.stores[index].has?.array[slot] === 1),
    );
  }

  /** Whether an entity is worked out here rather than shown as it was. */
  private isHere(world: World, slot: number): boolean {
    return (
      world.owners.array[slot] === this.me ||
      this.shared.has(world.ids.array[slot])
    );
  }

  /**
   * The page was away and is here again. The own figure goes on from where the
   * screen last showed it, in the present: what was missed is not played, and
   * what is held now begins now.
   */
  private comeBack(newest: World, own: number): void {
    const last = this.guesses.get(this.tick)?.world;
    this.tick = Math.max(newest.tick, Math.floor(own) - 1);
    if (last)
      this.guesses.set(this.tick, {
        world: this.carried(last, this.tick),
        stamped: null,
      });
    this.own = own;
  }

  /**
   * The match has lost time, and nothing done here so far ahead of it is taken
   * any more. The own figure goes on from where it is shown, at a step that counts.
   */
  private setBack(tick: number): void {
    const last = this.guesses.get(this.tick)?.world;
    const world = last ? this.carried(last, tick) : null;
    if (this.remaking) this.drop(this.remaking);
    this.remaking = null;
    for (const later of [...this.guesses.keys()])
      if (later >= tick) this.releaseGuess(later);
    this.guesses.set(tick, { world, stamped: null });
    this.stepsToSend = this.stepsToSend.filter((step) => step.tick <= tick);
    this.saidStep = Math.min(this.saidStep, tick);
    this.tick = tick;
  }

  /** Takes one new step with the controls held now. */
  private stepOnce(view: number): void {
    const tick = this.tick + 1;
    // What is pressed while nothing gets through is not saved up for later.
    if (this.report.poor) this.sampler.forget(this.held);
    const stamped: StampedControls = {
      tick,
      controls: this.report.poor
        ? this.atRest
        : roundControls(this.game.input, this.sampler.sample(this.held)),
      seen: {
        ...this.othersSeen(tick, view),
        things: this.shared.apart().map(({ id, at, isNow }) => [
          id,
          // The step before is the last there is to look up.
          isNow ? tick : roundSeen(tick, Math.min(tick - 1, at)),
        ]),
      },
    };
    if (!this.report.poor) this.stepsToSend.push(stamped);
    this.stepsSinceSent += 1;
    const touched = this.guess(stamped, true);
    this.tick = tick;
    this.forgetWorld(this.guesses, tick - WORLDS_KEPT);
    this.releaseGuess(tick - STEPS_KEPT);
    if (touched) this.correct(() => this.putRight(this.past.newest!));
  }

  /** The moment the others are shown at, for the match to put together the same picture. */
  private othersSeen(tick: number, view: number): Omit<Sight, "things"> {
    const others = roundSeen(tick, Math.min(tick, this.othersAt(view)));
    if (!this.game.awaitsPlayers) return { others };
    const known = Math.min(tick, this.past.newest!.tick);
    const { earlier, later } = this.past.around(others);
    const isPlain =
      later.tick - earlier.tick === 1 &&
      others >= earlier.tick &&
      others <= later.tick;
    const friends = this.friends
      .shown(this.past, this.me)
      .filter(([, , to]) => to <= tick)
      .map(roundFriend);
    return {
      others,
      known,
      ...(!isPlain &&
        later.tick < tick && { between: [earlier.tick, later.tick] as const }),
      ...(friends.length > 0 && { friends }),
    };
  }

  /** Changes what is known, and bends the picture from what it showed to what is right. */
  private correct(change: () => void): void {
    this.composeMoving(this.pictureBefore);
    change();
    this.bend();
  }

  private bend(): void {
    this.friends.settle(this.othersAt(this.view), this.now);
    this.composeMoving(this.pictureAfter);
    this.report.movedByCorrections += this.movedOwn();
    this.offsets.add(this.pictureBefore, this.pictureAfter, {
      apartMs: this.stepMs,
      settleMs: this.covers.bendMs,
      speedOf: (id) => this.speeds.of(id) / this.stepMs,
    });
  }

  private movedOwn(): number {
    const [before, after] = [this.pictureBefore.now, this.pictureAfter.now];
    let moved = 0;
    for (const slot of after.living()) {
      if (after.owners.array[slot] !== this.me) continue;
      const old = before.slotOf(after.ids.array[slot]);
      const from = old === undefined ? null : before.placeOf(old);
      const to = after.placeOf(slot);
      if (from && to && before.jumps.array[old!] === after.jumps.array[slot])
        moved += distance(from, to);
    }
    return moved;
  }

  /** The step the others are drawn at: slowing to a rest when nothing newer is known. */
  private othersAt(view: number): number {
    const { tick } = this.past.newest!;
    const { coast } = this.covers;
    if (view <= tick) return view;
    return coast > 0
      ? tick + coast * (1 - Math.exp((tick - view) / coast))
      : tick;
  }

  /**
   * Works out one step: everyone else as the player saw them then, their own
   * as the step before left them. Returns whether the player changed
   * something nobody owns that was not worked out here before.
   */
  private guess(
    stamped: StampedControls,
    first: boolean,
    before = this.guesses.get(stamped.tick - 1)?.world ?? null,
    into = this.guesses,
  ): boolean {
    const { tick, controls, seen } = stamped;
    const world = into.get(tick)?.world ?? this.blankWorld();
    into.set(tick, { world, stamped });
    this.compose(world, tick, seen, before);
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
      seen: () => this.sightOf(world, seen),
      moves: ({ id, owner }) => owner === this.me || this.shared.has(id),
      watch: this.me,
      happenings,
    });
    this.playGuessed(happenings, first);
    for (const id of others)
      if (world.slotOf(id) === undefined)
        this.guessedGone.set(id, { tick, agreedAt: null });

    let touched = false;
    for (const slot of world.touches.slots) {
      const id = world.ids.array[slot];
      if (id === 0 || world.owners.array[slot] !== 0) continue;
      if (!this.shared.has(id)) touched = true;
      this.shared.touch(id, this.now, this.othersAt(this.view));
    }
    return touched;
  }

  /** The world a step sees, as the authority will put it together: see `Match`. */
  private sightOf(world: World, { others, things }: Sight): World {
    const { sight } = this;
    const steps = new Map(things);
    sight.copy(world);
    sight.showsAt(world.tick, others);
    for (const slot of world.living()) {
      const id = world.ids.array[slot];
      if (world.owners.array[slot] !== 0 || !this.shared.has(id)) {
        if (this.isHere(world, slot)) sight.showEntityAt(slot, world.tick);
        continue;
      }
      const step = steps.get(id) ?? others;
      if (step < world.tick) this.takeAt(sight, id, step);
      else sight.showEntityAt(slot, world.tick);
    }
    return sight;
  }

  /** Puts together the world a step starts from. */
  private compose(
    target: World,
    tick: number,
    seen: Sight,
    before: World | null,
  ): void {
    const newest = this.past.newest!;
    this.past.show(target, seen.others, seen.between);
    if (seen.known !== undefined) this.past.dropGone(target, seen.known);
    for (const friend of seen.friends ?? [])
      this.past.showFriend(target, friend);
    target.takeFacts(newest);
    const own = before ?? newest;
    // Nobody's things are known from the snapshots up to the newest one, and
    // only after that from what was worked out here.
    const known =
      tick - 1 <= newest.tick ? (this.past.at(tick - 1) ?? newest) : own;
    for (const slot of target.living())
      if (
        this.isHere(target, slot) ||
        this.guessedGone.has(target.ids.array[slot])
      )
        target.removeAt(slot);
    target.sweep();
    for (const from of own === known ? [own] : [own, known])
      for (const slot of from.living()) {
        if (!this.isHere(from, slot)) continue;
        const isMine = from.owners.array[slot] === this.me;
        if (isMine ? from === own : from === known) target.take(from, slot);
      }
    target.takeCounter(own, this.me);
  }

  /** Whether the match is past every step taken here. Awaited steps that are only late are still taken, here as there. */
  private isLeftBehind(newest: World): boolean {
    const mayLag = this.game.awaitsPlayers ? AWAITED_STEPS : 0;
    return this.tick <= newest.tick - mayLag;
  }

  /** Whether the authority's word is not all taken in yet, also when nothing new comes any more. */
  private isBehind(newest: World): boolean {
    return this.remaking !== null || newest.revision !== this.compared;
  }

  /** Goes on with what older news left to do, or else takes the newest. */
  private takeIn(newest: World): void {
    if (this.remaking) this.workOn(newest);
    else this.takeNews(newest);
  }

  /** Holds the guesses against a new snapshot, and guesses again where they differ. */
  private takeNews(newest: World): void {
    this.compared = newest.revision;
    for (const [id, gone] of this.guessedGone) {
      if (gone.tick > newest.tick) continue;
      if (newest.slotOf(id) !== undefined) this.guessedGone.delete(id);
      // The past still shown has it, until that comes to the moment it went.
      else if (this.view >= (gone.agreedAt ??= newest.tick))
        this.guessedGone.delete(id);
    }
    if (this.isLeftBehind(newest)) {
      // The match went on without us, as after a pause of this page.
      this.tick = newest.tick;
      this.remaking = null;
      this.clearGuesses(Number.POSITIVE_INFINITY);
      return;
    }
    const guess = this.guesses.get(newest.tick)?.world;
    const ownGuess = this.guesses.get(this.taken)?.world;
    if (
      (!guess && this.tick >= newest.tick) ||
      !ownGuess ||
      ownGuess.counterOf(this.me) !== newest.counterOf(this.me) ||
      !this.sameHere(ownGuess, newest, true) ||
      (guess && !this.sameHere(guess, newest, false))
    ) {
      this.report.corrections += 1;
      this.putRight(newest);
    }
    // The step before is kept too: the picture may still stand between the two.
    this.clearGuesses(this.taken - 1);
  }

  /** Whether what is worked out here stands the same: the player's own, or nobody's. */
  private sameHere(guess: World, truth: World, own: boolean): boolean {
    const isAsked = (world: World, slot: number) =>
      (world.owners.array[slot] === this.me) === own &&
      this.isHere(world, slot);
    for (const slot of truth.living())
      if (
        isAsked(truth, slot) &&
        !guess.sameEntity(truth, truth.ids.array[slot])
      )
        return false;
    for (const slot of guess.living())
      if (
        isAsked(guess, slot) &&
        truth.slotOf(guess.ids.array[slot]) === undefined
      )
        return false;
    return true;
  }

  /**
   * Starts over from what the authority confirmed and takes every step since
   * again. Whatever has to be put right goes this way, so what it costs a
   * picture has one limit, and no word of the authority is passed over.
   */
  private putRight(newest: World): void {
    if (this.remaking) this.remaking.touched = true;
    else this.remaking = this.startAgain(newest, { round: 0, since: this.now });
    this.workOn(newest);
  }

  /** The first step to be taken again after the authority's word. Awaited steps that were not taken by now never will be. */
  private firstAgain(newest: World): number {
    const mayBeTaken = this.game.awaitsPlayers
      ? newest.tick - AWAITED_STEPS
      : Number.NEGATIVE_INFINITY;
    return Math.max(this.taken, mayBeTaken) + 1;
  }

  private startAgain(
    newest: World,
    { round, since }: Pick<Remaking, "round" | "since">,
  ): Remaking {
    const { taken } = this;
    const { awaitsPlayers } = this.game;
    const made = new Map<number, GuessedStep>();
    if (awaitsPlayers) made.set(taken, this.agreed(newest, taken));
    return {
      made,
      from: taken,
      next: this.firstAgain(newest),
      // The first step stands on the confirmed world, not on an older guess.
      before: null,
      touched: false,
      round,
      since,
    };
  }

  /** Goes on with the steps to be taken again, and shows them once they are all done. */
  private workOn(newest: World): void {
    const begun = this.remaking!;
    // Newer news may leave less to do than what was begun with older.
    if (this.firstAgain(newest) > begun.next) {
      this.drop(begun);
      this.remaking = this.startAgain(newest, begun);
    }
    for (;;) {
      const job = this.remaking!;
      if (!this.remake(job, newest)) return;
      if (!job.touched || job.round === 2 || job.next <= this.tick)
        return this.finish(job);
      this.drop(job);
      this.remaking = this.startAgain(newest, {
        round: job.round + 1,
        since: job.since,
      });
    }
  }

  /** Returns whether it came to the newest step within what a picture may cost. */
  private remake(job: Remaking, newest: World): boolean {
    const { made } = job;
    let from = this.clock();
    while (job.next <= this.tick) {
      const tick = job.next;
      const step = this.guesses.get(tick);
      if (!step?.stamped && this.game.awaitsPlayers) {
        // One that was never taken here is none there, and changes nothing.
        if (step)
          made.set(tick, {
            world: this.carried(job.before ?? newest, tick),
            stamped: null,
          });
        job.next = step ? tick + 1 : this.nextAfter(tick);
        continue;
      }
      if (this.againMs <= 0) {
        if (this.now - job.since < AGAIN_FOR_MS) return false;
        this.leaveOut(job, newest);
        return true;
      }
      const stamped = step?.stamped ?? {
        tick,
        controls: this.atRest,
        seen: { others: newest.tick, things: [] },
      };
      this.lookup = made;
      job.touched = this.guess(stamped, false, job.before, made) || job.touched;
      this.lookup = null;
      job.before = made.get(tick)!.world;
      job.next = tick + 1;
      this.forgetWorld(made, Math.min(tick - 1, this.tick - WORLDS_KEPT));
      const to = this.clock();
      this.againMs -= to - from;
      from = to;
      this.report.stepsRunAgain += 1;
    }
    return true;
  }

  /** Stands at the newest step as far as it came. The steps between are taken again once news says how they went. */
  private leaveOut({ made, before, next }: Remaking, newest: World): void {
    for (const [tick, { stamped }] of this.guesses)
      if (tick >= next) made.set(tick, { world: null, stamped });
    made.set(this.tick, {
      world: this.carried(before ?? newest, this.tick),
      stamped: made.get(this.tick)?.stamped ?? null,
    });
  }

  /** A world as it was, at another step. */
  private carried(from: World, tick: number): World {
    const world = this.blankWorld();
    world.copy(from);
    world.tick = tick;
    return world;
  }

  private finish({ made, from }: Remaking): void {
    this.remaking = null;
    if (!this.game.awaitsPlayers) this.releaseGuess(from);
    for (const [tick, step] of made) {
      this.releaseGuess(tick);
      this.guesses.set(tick, step);
    }
  }

  private drop({ made }: Remaking): void {
    for (const { world } of made.values())
      if (world) this.spareWorlds.push(world);
  }

  /** The first own step after one at which nothing was done. */
  private nextAfter(tick: number): number {
    let next = this.tick + 1;
    for (const other of this.guesses.keys())
      if (other > tick && other < next) next = other;
    return next;
  }

  /** The step the authority's word stands at, with the player's own as it says. */
  private agreed(newest: World, tick: number): GuessedStep {
    const step = this.guesses.get(tick);
    const world = this.blankWorld();
    world.copy(step?.world ?? newest);
    world.tick = tick;
    if (step?.world) {
      for (const slot of world.living())
        if (world.owners.array[slot] === this.me) world.removeAt(slot);
      world.sweep();
      for (const slot of newest.living())
        if (newest.owners.array[slot] === this.me) world.take(newest, slot);
    }
    return {
      world,
      stamped: step?.stamped ?? {
        tick,
        controls: this.atRest,
        seen: { others: tick, things: [] },
      },
    };
  }

  /** One step as it was worked out last, also while the steps after it are still being done again. */
  private worldAt(tick: number): World | null {
    return (
      this.lookup?.get(tick)?.world ?? this.guesses.get(tick)?.world ?? null
    );
  }

  /**
   * Puts together the picture of the moments last drawn, or of some steps
   * before: everyone else a little in the past, the player's own now, and
   * what nobody owns at a moment of its own between the two.
   */
  private composePicture(target: World, back: number): void {
    const { past, shared } = this;
    const newest = past.newest!;
    const others = this.othersAt(this.view - back);
    past.show(target, others);
    for (const seen of this.friends.shown(past, this.me, back))
      past.showFriend(target, seen);
    if (this.game.awaitsPlayers) past.dropGone(target, newest.tick);
    for (const slot of target.living())
      if (
        this.isHere(target, slot) ||
        // A rival's end waits for the authority; nobody's thing goes at once.
        (target.owners.array[slot] === 0 &&
          this.guessedGone.has(target.ids.array[slot]))
      )
        target.removeAt(slot);
    target.sweep();
    const latest = this.guesses.get(this.tick)?.world ?? newest;
    // Steps are drawn from one behind the newest, so there is always a next.
    const now = this.own - 1 - back;
    for (const slot of latest.living()) {
      if (!this.isHere(latest, slot)) continue;
      const id = latest.ids.array[slot];
      let at = now;
      if (latest.owners.array[slot] !== this.me) {
        const apart = shared.apartAt(id);
        at = apart === null ? others : Math.max(others, apart - back);
      }
      this.takeAt(target, id, Math.min(this.tick, at));
    }
  }

  /** Takes over one entity as it was at a step, from snapshots or from guesses. */
  private takeAt(target: World, id: EntityId, tick: number): void {
    const newest = this.past.newest!;
    const after = Math.ceil(tick);
    const later = this.worldAt(after);
    const guessed = this.worldAt(after - 1);
    // Where the player is awaited, no snapshot says when their own was where.
    const isMine =
      this.taken < newest.tick && later?.get(id)?.owner === this.me;
    if (tick <= newest.tick && !(isMine && guessed)) {
      const { earlier, later, amount } = this.past.around(tick);
      target.takeBlend(earlier, later, id, amount);
      return;
    }
    const earlier = after - 1 <= newest.tick && !isMine ? newest : guessed;
    if (later && earlier)
      target.takeBlend(earlier, later, id, tick - (after - 1));
    else if (newest.get(id)?.owner === this.me) {
      // Between two stretches of steps, as after a pause, it stands where it is known to be.
      const stands = later ?? this.worldAt(this.tick) ?? newest;
      target.takeBlend(stands, stands, id, 1);
    }
  }

  private draw(elapsedMs: number): void {
    const coasting = this.view > this.past.newest!.tick;
    if (coasting) this.report.coastedFrames += 1;
    this.composePicture(this.shown, 0);
    this.run = this.header!.run;
    // Their own page knows first, and on a slow line long before the match does.
    const { slow } = this.report;
    if (
      this.shown.players.some(
        ({ id, slow: was }) => id === this.me && was !== slow,
      )
    )
      this.shown.players = this.shown.players.map((player) =>
        player.id === this.me ? { ...player, slow } : player,
      );
    this.offsets.draw(this.shown, elapsedMs);
  }

  private composeMoving({ now, earlier }: MovingPicture): void {
    this.composePicture(now, 0);
    this.composePicture(earlier, 1);
  }

  private playGuessed(happenings: readonly Happening[], first: boolean): void {
    const mine = happenings.filter(({ to }) => !to || to.includes(this.me));
    for (const known of recognize(mine))
      if (this.played.add(known, first)) this.tell(known.happening);
  }

  private playUpcoming(view: number): void {
    this.upcoming = this.upcoming.filter((known) => {
      const { happening } = known;
      if (this.played.claim(known)) return false;
      if (happening.tick > view && !happening.event.atOnce) return true;
      this.tell(happening);
      return false;
    });
    // Kept until news has gone past them, or after a silence the match's own word would come as a second one.
    this.played.forget(
      Math.min(view, this.past.newest!.tick) - REMEMBERED_STEPS,
    );
  }

  private tell(happening: Happening): void {
    for (const listener of this.listeners.get(happening.event.name) ?? [])
      listener(happening);
  }

  /**
   * Whether the player looks elsewhere. A hidden page draws nothing and its
   * timers sleep, but it still hears: so it says at once that it is hidden, and
   * from then on answers what it hears, which keeps its seat.
   */
  turnAway(away: boolean, now: number): void {
    this.away = away;
    if (away && this.link && !this.ended) this.say(this.link, now);
  }

  private sendDue(now: number): void {
    const { link } = this;
    if (!link || this.ended) return;
    const sinceSent = now - this.lastSentAt;
    const everySteps = this.pace * easeOff(this.delayedMs(now));
    const everyMs = everySteps * this.stepMs;
    // Before the first word on a connection there are no steps to go by.
    if (this.quickest.within(1) === null) {
      if (sinceSent < (link.ordered ? JOIN_AGAIN_MS : everyMs)) return;
    } else if (this.report.poor) {
      if (sinceSent < everyMs) return;
    } else if (this.stepsSinceSent < everySteps) return;
    if (link.congested() || this.lineIsFull(now)) return;
    this.say(link, now);
  }

  private say(link: Link, now: number): void {
    this.stepsSinceSent = 0;
    this.lastSentAt = now;
    const { ordered } = link;
    this.stepsToSend = this.stepsToSend
      .filter(
        ({ tick }) =>
          tick >
          this.tick -
            this.lead -
            (this.game.awaitsPlayers ? AWAITED_STEPS : STALE_STEPS),
      )
      .slice(-MAX_STEPS_PER_MESSAGE);
    const steps = ordered
      ? this.stepsToSend.filter(({ tick }) => tick > this.saidStep)
      : this.stepsToSend;
    // They are answered in their order.
    const answered = (this.commands[0]?.number ?? this.commandNumber + 1) - 1;
    const commands = fitting(
      this.commands.filter(
        ({ number }) =>
          number <= answered + MAX_COMMANDS_OPEN &&
          (!ordered || number > this.saidCommand),
      ),
    );
    this.saidStep = steps.at(-1)?.tick ?? this.saidStep;
    this.saidCommand = commands.at(-1)?.number ?? this.saidCommand;
    const writer = this.writer.start();
    writeClientMessage(writer, this.game, {
      page: this.page,
      run: this.header?.run ?? 0,
      sentAt: Math.floor(now),
      lateMs: Math.max(0, this.lateMs),
      slow: this.report.slow && !this.away,
      ready: this.isReady,
      paused: this.isPaused,
      confirmed: this.lostTrack ? 0 : (this.past.newest?.revision ?? 0),
      steps,
      commands,
      answered,
    });
    this.flight.sends(Math.floor(now), now);
    link.send(writer.finish());
  }

  /**
   * Whether another message would only join a queue on its way. News may
   * always be answered, or both sides could wait for each other for good.
   */
  private lineIsFull(now: number): boolean {
    if (this.flight.empty || this.newsAt > this.lastSentAt) return false;
    if (now - this.lastSentAt > SILENT_MS) return false;
    return this.report.poor || this.delayedMs(now) > SILENT_MS;
  }

  private blankWorld(): World {
    return this.spareWorlds.pop() ?? new World(this.game);
  }

  private releaseGuess(tick: number): void {
    const guess = this.guesses.get(tick);
    if (!guess) return;
    if (guess.world) this.spareWorlds.push(guess.world);
    this.guesses.delete(tick);
  }

  /** What was held at a step is kept for longer than how the world was, unless that was agreed on. */
  private forgetWorld(steps: Remaking["made"], tick: number): void {
    const step = steps.get(tick);
    if (!step?.world || tick === this.taken) return;
    this.spareWorlds.push(step.world);
    step.world = null;
  }

  /** Forgets the guesses before a step the authority has confirmed. */
  private clearGuesses(before: number): void {
    for (const tick of this.guesses.keys())
      if (tick < before) this.releaseGuess(tick);
  }
}

/** As many commands as one message carries, oldest first. */
const fitting = (
  commands: readonly NumberedCommand[],
): readonly NumberedCommand[] => {
  let length = 0;
  return commands.slice(0, MAX_COMMANDS_PER_MESSAGE).filter(({ payload }) => {
    length += (JSON.stringify(payload) ?? "").length;
    return length <= MAX_PAYLOAD_LENGTH * 2;
  });
};

/** Counts equal ones of a step, as when one shot meets three. */
const recognize = (happenings: readonly Happening[]): Known[] => {
  const counts = new Map<string, number>();
  return happenings.map((happening) => {
    const { event, source } = happening;
    const tick = stepOf(happening);
    const name = `${event.name}/${source.system}/${source.entity}`;
    const nth = (counts.get(`${tick}/${name}`) ?? 0) + 1;
    counts.set(`${tick}/${name}`, nth);
    return { happening, key: `${name}/${nth}` };
  });
};
