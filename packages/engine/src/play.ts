import { sharedChance } from "./chance";
import type { Command, GameEvent, ReadonlyRow } from "./declarations";
import type { Fields, PlayerId } from "./fields";
import { requireSeats, type Game } from "./game";
import {
  completeInputState,
  ControlSampler,
  holdControls,
  type HeldControls,
} from "./input";
import { Match, takePayload, type Answer, type SentCommand } from "./match";
import { knowledgeOf } from "./net/snapshot";
import type { Recording } from "./recording";
import type { Happening } from "./step";
import { World, type Player, type ReadWorld } from "./world";

export type SessionStatus =
  /** Waiting to hear from the match for the first time. */
  | { readonly phase: "joining" }
  /** The player whose own page decides the match is not there, or not there yet. */
  | { readonly phase: "waiting" }
  | { readonly phase: "playing" }
  /** The connection is lost and being made again; the last picture stays. */
  | { readonly phase: "reconnecting" }
  /** This page left for good. */
  | { readonly phase: "left" }
  /** The server let nobody more in, or not this page. */
  | { readonly phase: "refused"; readonly reason: string }
  /** This page has another version of the game than the match; loading it again helps. */
  | { readonly phase: "outdated" }
  /** The game's own code broke; the last good world stays readable. */
  | { readonly phase: "broken"; readonly reason: string };

/**
 * One screen's side of a match, the same wherever the match is decided. Call
 * `frame` once per drawn frame, then draw `world`.
 */
export interface Session {
  readonly me: PlayerId;
  /** Which run of the match `world` shows. After another one, the same id is another entity. */
  readonly run: number;
  /**
   * The player on whose own machine the match is decided, or null for a
   * server. Every line then leads to them, so a slow one is between the two.
   */
  readonly decidedBy: PlayerId | null;
  readonly status: SessionStatus;
  /** The world as it looks at the last frame: smooth between steps, and only to read. */
  readonly world: ReadWorld;
  frame(now: number): void;
  /**
   * Says that the player can see the game and play, for rules to read from
   * `Player.ready`. Once is enough: it holds through lost connections and in
   * whatever match this page finds itself.
   */
  ready(): void;
  /** The controls held from now on; those left out are released or centred. */
  control(held: HeldControls): void;
  send<Payload>(command: Command<Payload>, payload: Payload): Promise<Answer>;
  on<F extends Fields>(
    event: GameEvent<F>,
    listener: (values: ReadonlyRow<F>) => void,
  ): () => void;
}

/** Plays one seat: asked before each frame, it says which controls are held. */
export type Bot = (seat: {
  session: Session;
  /** Milliseconds since the match began. */
  now: number;
  random: () => number;
}) => HeldControls;

export interface LocalSession extends Session {
  recording(): Recording;
}

const MAX_STEPS_PER_FRAME = 5;
/** Everything runs on the one machine that plays, so nothing can be kept from it. */
const NOBODY_TO_HIDE_FROM = "0".repeat(64);

/** Plays a match on this machine alone, deciding everything here. */
export const playLocally = (
  game: Game,
  {
    name = "Player",
    bots = [],
    seed,
  }: {
    /** What the player at this screen is called. */
    name?: string;
    /** Who plays the other seats. */
    bots?: readonly Bot[];
    seed: number;
  },
): LocalSession => {
  requireSeats(game, 1 + bots.length);
  const match = new Match(game, { seed, secret: NOBODY_TO_HIDE_FROM });
  const before = new World(game);
  const stepMs = 1000 / game.stepsPerSecond;
  const seats = [null, ...bots].map((bot, index) => ({
    id: index + 1,
    bot,
    random: sharedChance(seed, index),
    /** What this seat may know, as it looks now. */
    shown: new World(game),
    held: completeInputState(game.input, {}),
    sampler: new ControlSampler(game.input),
    listeners: new Map<string, Set<(happening: Happening) => void>>(),
  }));
  const waiting: { sent: SentCommand; answer: (answer: Answer) => void }[] = [];
  // Bots see the game from the start.
  const ready = new Set(seats.filter(({ bot }) => bot).map(({ id }) => id));
  let seatsChanged = true;
  let playedMs = 0;
  let lastFrameAt: number | null = null;
  let owed = 0;

  const step = () => {
    before.copy(match.world);
    const commands = waiting.splice(0);
    const { answers, happenings } = match.step({
      ...(seatsChanged && {
        players: seats.map(
          ({ id, bot }): Player => ({
            id,
            name: bot ? `Bot ${id - 1}` : name,
            connected: true,
            ready: ready.has(id),
            slow: false,
            leader: !bot,
          }),
        ),
      }),
      controls: new Map(
        seats.map(({ id, sampler, held }) => [id, sampler.sample(held)]),
      ),
      commands: commands.map(({ sent }) => sent),
    });
    seatsChanged = false;
    commands.forEach(({ answer }, index) =>
      answer(
        answers[index] ?? { accepted: false, reason: "The match has ended." },
      ),
    );
    for (const happening of happenings)
      for (const { id, listeners } of seats)
        if (!happening.to || happening.to.includes(id))
          for (const listener of listeners.get(happening.event.name) ?? [])
            listener(happening);
  };

  const sessionOf = (seat: (typeof seats)[number]): Session => ({
    me: seat.id,
    run: 0,
    decidedBy: seats[0].id,
    world: seat.shown,
    // Only the screen in front of the match moves it on.
    frame: () => {},
    get status(): SessionStatus {
      return match.broken
        ? { phase: "broken", reason: match.broken.message }
        : { phase: "playing" };
    },
    ready() {
      seatsChanged ||= !ready.has(seat.id);
      ready.add(seat.id);
    },
    control(held) {
      seat.held = holdControls(game.input, seat.held, held);
    },
    send: (command, payload) =>
      match.broken
        ? Promise.resolve({ accepted: false, reason: "The match has ended." })
        : new Promise((answer) => {
            waiting.push({
              sent: {
                from: seat.id,
                name: command.name,
                ...takePayload(command.name, payload),
              },
              answer,
            });
          }),
    on(event, listener) {
      const heard = (happening: Happening) =>
        listener(happening.values as ReadonlyRow<typeof event.fields>);
      const all = seat.listeners.get(event.name) ?? new Set();
      seat.listeners.set(event.name, all.add(heard));
      return () => all.delete(heard);
    },
  });

  const [mine, ...others] = seats.map((seat) => ({
    seat,
    session: sessionOf(seat),
  }));
  mine.session.frame = (now) => {
    if (!match.broken) {
      const passed =
        lastFrameAt === null ? stepMs : Math.max(0, now - lastFrameAt);
      playedMs += passed;
      owed += passed;
      lastFrameAt = now;
      for (const { seat, session } of others)
        session.control(
          seat.bot!({ session, now: playedMs, random: seat.random }),
        );
      for (let steps = 0; owed >= stepMs && !match.broken; steps += 1) {
        if (steps === MAX_STEPS_PER_FRAME) {
          owed = 0;
          break;
        }
        owed -= stepMs;
        step();
      }
    }
    const amount = match.broken ? 1 : Math.min(1, owed / stepMs);
    for (const { id, shown } of seats) {
      shown.blend(before, match.world, amount);
      shown.keepKnown(knowledgeOf(match.world, id));
    }
  };
  return Object.assign(mine.session, { recording: () => match.recording() });
};
