import type { PlayerId } from "../fields";
import type { Game } from "../game";
import { Match } from "../match";
import { Authority, type Connection, type Watcher } from "../net/authority";
import { fromBase64, OtherVersion, toBase64 } from "../saved";
import { Allowance } from "./allowance";
import { closeCodes, helloSchema } from "./hello";

/** Long enough for a good connection's 30 messages a second and its bursts. */
const MESSAGES_A_SECOND = 90;
const MESSAGES_AT_ONCE = 180;
const HELLO_WITHIN_MS = 5_000;
/** So many may stand at the door and not say who they are; then the first of them has to go. */
const MOST_AT_THE_DOOR = 64;
/** A connection that says nothing for this long is gone, whatever TCP believes. */
const SILENT_FOR_MS = 10_000;
const LOOK_ROUND_EVERY_MS = 1_000;
const NOT_OURS = "That was not a message of this game.";
/** The recording reaches back at least this far when the game breaks. */
const RECORD_SECONDS = 60;

export interface TableOptions extends Watcher {
  /**
   * What `save` returned earlier, to go on with that match. When the game has
   * changed since, it cannot go on, and another begins in its place.
   */
  saved?: string;
  /** How long a lost player's seat waits for them. */
  keepSeatMs?: number;
}

/** One player's socket, whatever platform it belongs to. */
export interface TableSocket {
  send(message: Uint8Array): void;
  close(code: number, reason: string): void;
  congested(): boolean;
}

export interface SeatedSocket {
  /** Whose seat it is, once they have said who they are. */
  readonly player: PlayerId | null;
  receive(message: string | Uint8Array, now: number): void;
  closed(now: number): void;
}

interface Guest {
  readonly socket: TableSocket;
  connection: Connection | null;
  player: PlayerId | null;
  heardAt: number;
  readonly allowance: Allowance;
  readonly gone: (now: number) => void;
}

interface SavedTable {
  authority: string;
  seats: [key: string, player: PlayerId][];
}

/**
 * One match and the people around it: greets them, finds them their seats
 * again and steps the match while anyone is there. A platform gives it the
 * time, its sockets and random numbers, and nothing else happens in a host.
 */
export class MatchTable {
  readonly authority: Authority;
  readonly keepSeatMs: number;
  private readonly seats = new Map<string, PlayerId>();
  /** When each player without a connection was lost. */
  private readonly lostAt = new Map<PlayerId, number>();
  private readonly guests = new Set<Guest>();
  /** Whether someone took or lost a seat since the last `save`. */
  seatsChanged = false;
  private lookedRoundAt = 0;

  constructor(
    private readonly game: Game,
    { saved, keepSeatMs = 60_000, ...watcher }: TableOptions,
    /** Fills an array with random numbers nobody can foresee. */
    random: (numbers: Uint32Array) => Uint32Array,
    now: number,
  ) {
    const [run, seed, ...secret] = random(new Uint32Array(10));
    const options = { recordSteps: RECORD_SECONDS * game.stepsPerSecond };
    const goOn = ({ authority }: SavedTable) => {
      const bytes = fromBase64(authority);
      return Authority.resume(game, bytes, run, watcher, options);
    };
    const begin = () => {
      const match = new Match(game, {
        ...options,
        seed,
        secret: secret
          .map((part) => part.toString(16).padStart(8, "0"))
          .join(""),
      });
      return new Authority(match, run, watcher);
    };
    let before = saved ? (JSON.parse(saved) as SavedTable) : null;
    let authority: Authority | null = null;
    try {
      authority = before && goOn(before);
    } catch (error) {
      if (!(error instanceof OtherVersion)) throw error;
      before = null;
    }
    this.authority = authority ?? begin();
    this.keepSeatMs = keepSeatMs;
    for (const [key, player] of before?.seats ?? []) {
      this.seats.set(key, player);
      this.wait(player, now);
    }
  }

  /** Whether nobody is there, not even someone still at the door. */
  get empty(): boolean {
    return this.guests.size === 0;
  }

  /** Whether nobody is there and no seat waits for anyone, so the match is over. */
  get deserted(): boolean {
    return this.empty && this.seats.size === 0;
  }

  /** Whether anyone is seated and connected. The match waits while nobody is. */
  get attended(): boolean {
    return this.lostAt.size < this.seats.size;
  }

  accept(socket: TableSocket, now: number): SeatedSocket {
    const guest: Guest = {
      gone: (at) => {
        this.guests.delete(guest);
        if (!guest.connection?.closed()) return;
        this.wait(guest.player!, at);
      },
      socket,
      connection: null,
      player: null,
      heardAt: now,
      allowance: new Allowance(MESSAGES_A_SECOND, MESSAGES_AT_ONCE, now),
    };
    this.clearTheDoor();
    this.guests.add(guest);
    return {
      get player() {
        return guest.player;
      },
      receive: (message, at) => {
        // Whoever was shown the door may go on talking for a while.
        if (!this.guests.has(guest)) return;
        guest.heardAt = at;
        try {
          if (!guest.allowance.take(at)) throw new Error("Too many messages.");
          if (typeof message === "string") this.greet(guest, message);
          else if (guest.connection) guest.connection.receive(message, at);
          else throw new Error("A greeting comes first.");
        } catch {
          this.showOut(guest, at, closeCodes.misbehaved, NOT_OURS);
        }
      },
      closed: guest.gone,
    };
  }

  /** Takes the steps due and lets go of those who are gone. */
  advance(now: number): void {
    if (now - this.lookedRoundAt >= LOOK_ROUND_EVERY_MS) this.lookRound(now);
    if (this.attended) this.authority.advance(now);
    else this.authority.rest();
  }

  /** The match and its seats as text, to go on with later. It holds the match's secret. */
  save(): string {
    this.seatsChanged = false;
    return JSON.stringify({
      authority: toBase64(this.authority.save()),
      seats: [...this.seats],
    } satisfies SavedTable);
  }

  private greet(guest: Guest, text: string): void {
    if (guest.connection) throw new Error("One greeting is enough.");
    const { seat, before, name } = helloSchema.parse(JSON.parse(text));
    const player =
      this.seats.get(seat) ?? this.leftSeat(before) ?? this.newSeat();
    if (player === null) {
      const why = "Every seat is taken.";
      this.showOut(guest, guest.heardAt, closeCodes.full, why);
      return;
    }
    this.seatsChanged ||= !this.seats.has(seat);
    this.seats.set(seat, player);
    this.lostAt.delete(player);
    guest.player = player;
    guest.connection = this.authority.connect(
      { id: player, name },
      {
        ordered: true,
        send: (message) => {
          // A socket that breaks is one player's trouble, never the match's.
          try {
            guest.socket.send(message);
          } catch {
            guest.gone(guest.heardAt);
          }
        },
        congested: () => guest.socket.congested(),
      },
    );
    for (const other of this.guests) {
      if (other === guest || other.player !== player) continue;
      const why = "Another page plays from this seat.";
      this.showOut(other, guest.heardAt, closeCodes.moved, why);
    }
  }

  /** Closes a guest's socket and lets go of them. The other end may never answer the close, so nobody waits for it. */
  private showOut(guest: Guest, now: number, code: number, why: string): void {
    guest.gone(now);
    guest.socket.close(code, why);
  }

  private clearTheDoor(): void {
    const waiting = [...this.guests].filter(({ connection }) => !connection);
    const [first] = waiting;
    if (waiting.length >= MOST_AT_THE_DOOR)
      this.showOut(first, first.heardAt, closeCodes.silent, "Too many wait.");
  }

  /** The seat somebody left by closing their page, for when they come back with another. */
  private leftSeat(before: string | undefined): PlayerId | undefined {
    const player = before === undefined ? undefined : this.seats.get(before);
    if (player === undefined || !this.lostAt.has(player)) return undefined;
    this.seats.delete(before!);
    return player;
  }

  private newSeat(): PlayerId | null {
    return this.seats.size < this.game.players
      ? this.authority.newPlayer()
      : null;
  }

  /** Keeps a lost player's seat for them, if they ever played: a page of another version comes back as somebody new. */
  private wait(player: PlayerId, now: number): void {
    if (this.authority.hasPlayed(player)) this.lostAt.set(player, now);
    else this.free(player);
  }

  private free(player: PlayerId): void {
    for (const [key, seated] of this.seats)
      if (seated === player) this.seats.delete(key);
    this.seatsChanged = true;
    this.lostAt.delete(player);
    this.authority.leave(player);
  }

  private lookRound(now: number): void {
    this.lookedRoundAt = now;
    for (const guest of this.guests) {
      const { connection, heardAt } = guest;
      if (now - heardAt > (connection ? SILENT_FOR_MS : HELLO_WITHIN_MS))
        this.showOut(guest, now, closeCodes.silent, "Nothing was heard.");
    }
    for (const [player, lostAt] of this.lostAt)
      if (now - lostAt >= this.keepSeatMs) this.free(player);
  }
}
