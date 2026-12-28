import { sharedChance } from "./chance";
import type { PlayerId } from "./fields";
import { requireSeats, type Game } from "./game";
import { Match } from "./match";
import { Authority, type Connection } from "./net/authority";
import { Client } from "./net/client";
import { HeldLine } from "./net/held";
import type { Link } from "./net/link";
import { PretendNetwork, type NetworkProfile } from "./net/pretend";
import type { Bot, Session } from "./play";

export type { Bot } from "./play";

export {
  networkProfiles,
  PretendNetwork,
  type NetworkProfile,
} from "./net/pretend";

export interface PretendMatch {
  /** The one deciding now; another after a `restart`. */
  readonly authority: Authority;
  readonly clients: ReadonlyMap<PlayerId, Client>;
  readonly now: number;
  /** The network from now on; may be changed while the match is played. */
  network: NetworkProfile;
  /** The way from the players, when it differs. */
  upload: NetworkProfile | null;
  /** Players whose line is not like the others', both ways. */
  readonly lines: Map<PlayerId, NetworkProfile>;
  /** Bytes each second to and from one player. */
  traffic(player: PlayerId): { down: number; up: number };
  /** A player's page stands still, as while it loads, and its messages wait for it. */
  freeze(player: PlayerId, seconds: number): void;
  /** A player looks at another tab: their page hears everything and draws nothing. */
  hide(player: PlayerId, seconds: number): void;
  /** The machine that decides stands still, and nobody else does. */
  stall(seconds: number): void;
  /** Loses a player's connection, until `reconnect`. */
  disconnect(player: PlayerId): void;
  reconnect(player: PlayerId): void;
  /**
   * Ends the authority and goes on with another, started from a save: of
   * this moment, or an earlier one as after a crash.
   */
  restart(saved?: Uint8Array): void;
  /** Plays on for some seconds; `watch` sees every frame of every screen. */
  play(
    seconds: number,
    watch?: (screen: { player: PlayerId; client: Client; now: number }) => void,
  ): void;
}

/**
 * A whole online match in one process and no real time: an authority, a
 * client for each bot, and a network that treats them all as `network` says.
 * A seat of `null` is left to the caller, who frames its client.
 */
export const pretendMatch = (
  game: Game,
  {
    bots,
    network: profile,
    seed,
    framesPerSecond = 60,
    decides = null,
    clock: worked = () => 0,
  }: {
    bots: readonly (Bot | null)[];
    network: NetworkProfile;
    seed: number;
    framesPerSecond?: number;
    /** Whose own machine decides the match, and whether their line is held back as the others' are. */
    decides?: { player: PlayerId; fair: boolean } | null;
    /** How long the pages take to work things out; no time at all unless told, so that every run is alike. */
    clock?: () => number;
  },
): PretendMatch => {
  requireSeats(game, bots.length);
  const network = new PretendNetwork(seed);
  const secret = seed.toString(16).padStart(64, "0");
  const onFault = (fault: Error) => {
    throw fault;
  };
  const decide = (deciding: Authority) => {
    deciding.decidedBy = decides?.player ?? null;
    return deciding;
  };
  let authority = decide(
    new Authority(new Match(game, { seed, secret }), 1, { onFault }),
  );
  let now = 0;
  const seats = bots.map((bot, index) => {
    const id = index + 1;
    const random = sharedChance(seed, 2, id);
    // No two machines agree on the time, nor run at quite the same speed.
    const offset = bot ? Math.floor(random() * 1e6) : 0;
    const drift = bot ? 1 + (random() - 0.5) * 2e-4 : 1;
    const clock = (at: number) => offset + at * drift;
    const client = new Client(game, id, worked);
    if (bot) client.ready();
    const seat = { id, bot, random, clock, client, down: 0, up: 0 };
    return Object.assign(seat, {
      nextFrame: bot
        ? (index / bots.length) * (1000 / framesPerSecond)
        : Number.POSITIVE_INFINITY,
      connection: null as Connection | null,
      frozenUntil: 0,
      hidden: false,
      waiting: [] as Uint8Array[],
    });
  });
  const held = new HeldLine();
  const lineOf = (
    { id }: (typeof seats)[number],
    profile: () => NetworkProfile,
    receive: (message: Uint8Array, at: number) => void,
  ): Link =>
    id === decides?.player
      ? {
          ordered: true,
          congested: () => false,
          send: (message) => held.hold(() => receive(message, now), now),
        }
      : network.link(profile, receive);
  const othersTripMs = () =>
    Math.max(
      0,
      ...seats
        .filter(({ id }) => id !== decides?.player)
        .map(({ id }) => authority.tripMs(id) ?? 0),
    );
  const deliver = () => {
    network.advance(now);
    if (decides?.fair) held.follow(othersTripMs(), now);
    held.advance(now);
  };
  const connect = (seat: (typeof seats)[number]) => {
    const { id, bot, client, clock } = seat;
    const own = () => match.lines.get(id);
    const downNow = () => own() ?? match.network;
    const down = lineOf(seat, downNow, (message, at) => {
      if (seat.connection !== connection) return;
      seat.down += message.byteLength;
      if (at < seat.frozenUntil) seat.waiting.push(message);
      else client.receive(message, clock(at));
    });
    const connection = authority.connect(
      { id, name: bot ? `Bot ${id}` : "You" },
      down,
    );
    const up = lineOf(
      seat,
      () => own() ?? match.upload ?? match.network,
      (message, at) => {
        seat.up += message.byteLength;
        connection.receive(message, at);
      },
    );
    seat.connection = connection;
    client.connect(up);
  };
  const disconnect = (seat: (typeof seats)[number]) => {
    seat.connection?.closed();
    seat.connection = null;
    seat.client.connect(null);
  };
  seats.forEach(connect);
  const stepMs = 1000 / game.stepsPerSecond;
  const seatOf = (player: PlayerId) => seats.find(({ id }) => id === player)!;
  let nextStep = 0;
  let runs = 1;
  const match: PretendMatch = {
    get authority() {
      return authority;
    },
    clients: new Map(seats.map(({ id, client }) => [id, client])),
    network: profile,
    upload: null,
    lines: new Map(),
    get now() {
      return now;
    },
    traffic(player) {
      const seat = seatOf(player);
      const seconds = Math.max(now, 1) / 1000;
      return { down: seat.down / seconds, up: seat.up / seconds };
    },
    freeze(player, seconds) {
      const seat = seatOf(player);
      seat.frozenUntil = now + seconds * 1000;
      seat.nextFrame = seat.frozenUntil;
    },
    hide(player, seconds) {
      const seat = seatOf(player);
      seat.hidden = true;
      seat.nextFrame = now + seconds * 1000;
      seat.client.turnAway(true, seat.clock(now));
    },
    stall(seconds) {
      nextStep = now + seconds * 1000;
    },
    disconnect: (player) => disconnect(seatOf(player)),
    reconnect: (player) => connect(seatOf(player)),
    restart(saved = authority.save()) {
      seats.forEach(disconnect);
      runs += 1;
      authority = decide(Authority.resume(game, saved, runs, { onFault }));
      seats.forEach(connect);
    },
    play(seconds, watch) {
      const end = now + seconds * 1000;
      for (;;) {
        const next = Math.min(
          nextStep,
          now + held.msToNext(now),
          ...seats.map(({ nextFrame }) => nextFrame),
        );
        if (next > end) break;
        now = next;
        deliver();
        if (nextStep === now) {
          authority.advance(now);
          nextStep += stepMs;
        }
        for (const seat of seats) {
          if (seat.nextFrame !== now) continue;
          const { client, bot, random } = seat;
          if (seat.hidden) client.turnAway(false, seat.clock(now));
          seat.hidden = false;
          client.control(bot!({ session: client, now, random }));
          client.frame(seat.clock(now));
          for (const message of seat.waiting.splice(0))
            client.receive(message, seat.clock(now));
          seat.nextFrame += 1000 / framesPerSecond;
          watch?.({ player: seat.id, client, now });
        }
      }
      now = end;
      deliver();
    },
  };
  return match;
};

export interface Practice {
  /** The person's side: draw it and control it like any other session. */
  readonly session: Session;
  /** The whole match behind it. Set its `network` to change the line at once. */
  readonly match: PretendMatch;
  /** See `Client`: how much of the line's lateness is waited for. */
  readonly covers: Client["covers"];
  readonly report: Client["report"];
}

const LONGEST_FRAME_MS = 250;

/**
 * An online match with a person in one seat and bots in the others, on this
 * machine alone: what a slow line feels like, without a server.
 */
export const practiceOnline = (
  game: Game,
  {
    bots,
    network,
    seed,
  }: { bots: readonly Bot[]; network: NetworkProfile; seed: number },
): Practice => {
  const match = pretendMatch(game, { bots: [null, ...bots], network, seed });
  const client = match.clients.get(1)!;
  let lastFrameAt: number | null = null;
  return {
    match,
    covers: client.covers,
    report: client.report,
    session: {
      get me() {
        return client.me;
      },
      get ownTime() {
        return client.ownTime;
      },
      get run() {
        return client.run;
      },
      get decidedBy() {
        return client.decidedBy;
      },
      get status() {
        return client.status;
      },
      world: client.world,
      frame(now) {
        // A hidden page asks for no frames; the match waits for it here.
        const passed = Math.min(
          LONGEST_FRAME_MS,
          Math.max(0, now - (lastFrameAt ?? now)),
        );
        lastFrameAt = now;
        match.play(passed / 1000);
        client.frame(match.now);
      },
      ready: () => client.ready(),
      pause: (wanted) => client.pause(wanted),
      get standing() {
        return client.standing;
      },
      control: (state) => client.control(state),
      send: (command, payload) => client.send(command, payload),
      on: (event, listener) => client.on(event, listener),
    },
  };
};
