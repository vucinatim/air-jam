import type { Command, GameEvent, ReadonlyRow } from "./declarations";
import type { Fields, PlayerId } from "./fields";
import type { Game } from "./game";
import {
  completeInputState,
  ControlSampler,
  type AirJamInputState,
} from "./input";
import { Match, type Answer, type SentCommand } from "./match";
import type { Recording } from "./recording";
import type { Happening } from "./step";
import { World, type Player, type ReadWorld } from "./world";

export type SessionStatus =
  /** Waiting to hear from the match for the first time. */
  | { readonly phase: "joining" }
  | { readonly phase: "playing" }
  /** The game's own code broke; the last good world stays readable. */
  | { readonly phase: "broken"; readonly reason: string };

/**
 * One screen's side of a match, the same wherever the match is decided. Call
 * `frame` once per drawn frame, then draw `world`.
 */
export interface Session {
  readonly me: PlayerId;
  readonly status: SessionStatus;
  /** The world as it looks at the last frame: smooth between steps, and only to read. */
  readonly world: ReadWorld;
  frame(now: number): void;
  /** The controls held from now on; those left out are released or centred. */
  control(state: Partial<AirJamInputState>): void;
  send<Payload>(command: Command<Payload>, payload: Payload): Promise<Answer>;
  on<F extends Fields>(
    event: GameEvent<F>,
    listener: (values: ReadonlyRow<F>) => void,
  ): () => void;
}

export interface LocalSession extends Session {
  /** Controls for a player other than this screen's, such as a bot. */
  controlFor(player: PlayerId, state: Partial<AirJamInputState>): void;
  recording(): Recording;
}

const MAX_STEPS_PER_FRAME = 5;
/** Everything runs on the one machine that plays, so nothing can be kept from it. */
const NOBODY_TO_HIDE_FROM = "0".repeat(64);

/** Plays a match on this machine alone, deciding everything here. */
export const playLocally = (
  game: Game,
  {
    players = ["Player"],
    seed,
  }: {
    /** Names of the seated players; the first is this screen's. */
    players?: readonly string[];
    seed: number;
  },
): LocalSession => {
  const me = 1;
  const match = new Match(game, { seed, secret: NOBODY_TO_HIDE_FROM });
  const before = new World(game);
  const shown = new World(game);
  const seats = players.map(
    (name, index): Player => ({
      id: index + 1,
      name,
      connected: true,
      leader: index === 0,
    }),
  );
  const sources = new Map(
    seats.map(({ id }) => [
      id,
      {
        state: completeInputState(game.input, {}),
        sampler: new ControlSampler(game.input),
      },
    ]),
  );
  const listeners = new Map<string, Set<(happening: Happening) => void>>();
  const waiting: { sent: SentCommand; answer: (answer: Answer) => void }[] = [];
  const stepMs = 1000 / game.stepsPerSecond;
  let lastFrameAt: number | null = null;
  let owed = 0;

  const step = () => {
    before.copy(match.world);
    const commands = waiting.splice(0);
    const { answers, happenings } = match.step({
      ...(match.world.tick === 0 && { players: seats }),
      controls: new Map(
        [...sources].map(([id, { sampler, state }]) => [
          id,
          sampler.sample(state),
        ]),
      ),
      commands: commands.map(({ sent }) => sent),
    });
    commands.forEach(({ answer }, index) =>
      answer(
        answers[index] ?? { accepted: false, reason: "The match has ended." },
      ),
    );
    for (const happening of happenings)
      if (!happening.to || happening.to.includes(me))
        for (const listener of listeners.get(happening.event.name) ?? [])
          listener(happening);
  };
  const controlFor: LocalSession["controlFor"] = (player, state) => {
    const source = sources.get(player);
    if (!source) throw new Error(`Nobody is seated as player ${player}.`);
    source.state = completeInputState(game.input, state);
  };

  return {
    me,
    world: shown,
    get status(): SessionStatus {
      return match.broken
        ? { phase: "broken", reason: match.broken.message }
        : { phase: "playing" };
    },
    frame(now) {
      if (!match.broken) {
        owed += lastFrameAt === null ? stepMs : Math.max(0, now - lastFrameAt);
        lastFrameAt = now;
        for (let steps = 0; owed >= stepMs && !match.broken; steps += 1) {
          if (steps === MAX_STEPS_PER_FRAME) {
            owed = 0;
            break;
          }
          owed -= stepMs;
          step();
        }
      }
      shown.blend(
        before,
        match.world,
        match.broken ? 1 : Math.min(1, owed / stepMs),
      );
    },
    control: (state) => controlFor(me, state),
    controlFor,
    send: (command, payload) =>
      match.broken
        ? Promise.resolve({ accepted: false, reason: "The match has ended." })
        : new Promise((answer) => {
            waiting.push({
              sent: { from: me, name: command.name, payload },
              answer,
            });
          }),
    on(event, listener) {
      const heard = (happening: Happening) =>
        listener(happening.values as ReadonlyRow<typeof event.fields>);
      const all = listeners.get(event.name) ?? new Set();
      listeners.set(event.name, all.add(heard));
      return () => all.delete(heard);
    },
    recording: () => match.recording(),
  };
};
