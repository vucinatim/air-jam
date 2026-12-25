import { sharedChance } from "./chance";
import type { PlayerId } from "./fields";
import type { Game } from "./game";
import type { AirJamInputState } from "./input";
import { Authority } from "./net/authority";
import { Client } from "./net/client";
import { PretendNetwork, type NetworkProfile } from "./net/pretend";
import type { Session } from "./play";

export {
  networkProfiles,
  PretendNetwork,
  type NetworkProfile,
} from "./net/pretend";

/** Plays one seat: called before each frame, it says which controls are held. */
export type Bot = (seat: {
  session: Session;
  /** Milliseconds since the match began. */
  now: number;
  random: () => number;
}) => Partial<AirJamInputState>;

export interface PretendMatch {
  readonly authority: Authority;
  readonly clients: ReadonlyMap<PlayerId, Client>;
  readonly now: number;
  /** Bytes each second to and from one player. */
  traffic(player: PlayerId): { down: number; up: number };
  /** Plays on for some seconds; `watch` sees every frame of every screen. */
  play(
    seconds: number,
    watch?: (screen: { player: PlayerId; client: Client; now: number }) => void,
  ): void;
}

/**
 * A whole online match in one process and no real time: an authority, a
 * client for each bot, and a network that treats them all as `profile` says.
 */
export const pretendMatch = (
  game: Game,
  {
    bots,
    network: profile,
    seed,
    framesPerSecond = 60,
  }: {
    bots: readonly Bot[];
    network: NetworkProfile;
    seed: number;
    framesPerSecond?: number;
  },
): PretendMatch => {
  const network = new PretendNetwork(seed);
  const authority = new Authority(
    game,
    { seed, secret: seed.toString(16).padStart(64, "0") },
    (fault) => {
      throw fault;
    },
  );
  let now = 0;
  const seats = bots.map((bot, index) => {
    const id = index + 1;
    const random = sharedChance(seed, 2, id);
    // No two machines agree on the time, nor run at quite the same speed.
    const offset = Math.floor(random() * 1e6);
    const drift = 1 + (random() - 0.5) * 2e-4;
    const clock = (at: number) => offset + at * drift;
    const phase = (index / bots.length) * (1000 / framesPerSecond);
    const down = network.link(profile, (message, at) =>
      client.receive(message, clock(at)),
    );
    const connection = authority.connect(
      { id, name: `Bot ${id}`, leader: index === 0 },
      down,
    );
    const up = network.link(profile, (message, at) =>
      connection.receive(message, at),
    );
    const client = new Client(game, up);
    return { id, bot, random, clock, client, up, down, nextFrame: phase };
  });
  const stepMs = 1000 / game.stepsPerSecond;
  let nextStep = 0;
  return {
    authority,
    clients: new Map(seats.map(({ id, client }) => [id, client])),
    get now() {
      return now;
    },
    traffic(player) {
      const seat = seats.find(({ id }) => id === player)!;
      const seconds = Math.max(now, 1) / 1000;
      return { down: seat.down.bytes / seconds, up: seat.up.bytes / seconds };
    },
    play(seconds, watch) {
      const end = now + seconds * 1000;
      for (;;) {
        const next = Math.min(
          nextStep,
          ...seats.map(({ nextFrame }) => nextFrame),
        );
        if (next > end) break;
        now = next;
        network.advance(now);
        if (nextStep === now) {
          authority.advance(now);
          nextStep += stepMs;
        }
        for (const seat of seats) {
          if (seat.nextFrame !== now) continue;
          const { client, bot, random } = seat;
          client.control(bot({ session: client, now, random }));
          client.frame(seat.clock(now));
          seat.nextFrame += 1000 / framesPerSecond;
          watch?.({ player: seat.id, client, now });
        }
      }
      now = end;
    },
  };
};
