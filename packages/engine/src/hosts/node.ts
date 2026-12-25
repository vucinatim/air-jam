import { createHash, randomBytes, randomInt } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { PlayerId } from "../fields";
import type { Game } from "../game";
import { Match } from "../match";
import { Authority, type Connection } from "../net/authority";
import { MAX_CLIENT_MESSAGE_BYTES } from "../net/messages";
import type { GameFault } from "../step";
import { closeCodes, helloSchema } from "./hello";

/** Long enough for a good connection's 30 messages a second and its bursts. */
const MESSAGES_A_SECOND = 90;
const MESSAGES_AT_ONCE = 180;
const HELLO_WITHIN_MS = 5_000;
/** A connection that says nothing for this long is gone, whatever TCP believes. */
const SILENT_FOR_MS = 10_000;
/** The recording reaches back at least this far when the game breaks. */
const RECORD_SECONDS = 60;

export interface MatchServerOptions {
  port?: number;
  host?: string;
  /** What `save` of an earlier server returned, to go on with that match. */
  saved?: string;
  maxPlayers?: number;
  /** How long a lost player's seat waits for them. */
  keepSeatMs?: number;
  /** Hears of every mistake in the game's own code. */
  onFault?: (fault: GameFault) => void;
}

export interface MatchServer {
  readonly port: number;
  readonly authority: Authority;
  /** The match and its seats as text, to start another server with. It holds the match's secret. */
  save(): string;
  close(): Promise<void>;
}

interface SavedServer {
  match: string;
  seats: [key: string, player: PlayerId][];
}

/** Decides one match on this machine for players who connect over WebSocket. */
export const serveMatch = async (
  game: Game,
  {
    port = 0,
    host,
    saved,
    maxPlayers = 30,
    keepSeatMs = 60_000,
    onFault = (fault) => console.error(fault),
  }: MatchServerOptions = {},
): Promise<MatchServer> => {
  const before = saved ? (JSON.parse(saved) as SavedServer) : null;
  const recordSteps = RECORD_SECONDS * game.stepsPerSecond;
  const match = before
    ? Match.resume(game, Buffer.from(before.match, "base64"), { recordSteps })
    : new Match(game, {
        seed: randomInt(2 ** 32),
        secret: randomBytes(32).toString("hex"),
        recordSteps,
      });
  const authority = new Authority(match, randomInt(2 ** 32), onFault);
  // Seats are kept by a hash of the key, so a saved match cannot be used to take one.
  const seats = new Map<string, PlayerId>(before?.seats);
  const leaving = new Map<PlayerId, NodeJS.Timeout>();
  const now = () => performance.now();

  const leaveLater = (key: string, player: PlayerId) => {
    leaving.set(
      player,
      setTimeout(() => {
        leaving.delete(player);
        seats.delete(key);
        authority.leave(player);
      }, keepSeatMs),
    );
  };
  for (const [key, player] of seats) leaveLater(key, player);

  const takeSeat = (key: string): PlayerId | null => {
    const known = seats.get(key);
    if (known) return known;
    const taken = new Set(seats.values());
    for (let player = 1; player <= maxPlayers; player += 1)
      if (!taken.has(player)) {
        seats.set(key, player);
        return player;
      }
    return null;
  };

  const accept = (socket: WebSocket) => {
    let connection: Connection | null = null;
    let allowance = MESSAGES_AT_ONCE;
    let heardAt = now();
    const refuse = (code: number, reason: string) => socket.close(code, reason);
    const silence = setInterval(() => {
      const quiet = now() - heardAt;
      if (quiet > (connection ? SILENT_FOR_MS : HELLO_WITHIN_MS))
        socket.terminate();
    }, 1_000);

    const greet = (text: string) => {
      const hello = helloSchema.parse(JSON.parse(text));
      const key = createHash("sha256").update(hello.seat).digest("base64url");
      const player = takeSeat(key);
      if (player === null)
        return refuse(closeCodes.full, "Every seat is taken.");
      clearTimeout(leaving.get(player));
      leaving.delete(player);
      const joined = authority.connect(
        { id: player, name: hello.name },
        {
          send: (message) => socket.send(message),
          congested: () => socket.bufferedAmount > 0,
        },
      );
      connection = joined;
      socket.on("close", () => {
        if (joined.closed()) leaveLater(key, player);
      });
    };

    socket.on("message", (data: RawData, binary) => {
      const at = now();
      allowance = Math.min(
        MESSAGES_AT_ONCE,
        allowance + ((at - heardAt) * MESSAGES_A_SECOND) / 1000,
      );
      heardAt = at;
      allowance -= 1;
      if (allowance < 0) return refuse(closeCodes.misbehaved, "Too much.");
      try {
        if (connection && binary)
          connection.receive(new Uint8Array(data as Buffer), at);
        else if (!connection && !binary) greet((data as Buffer).toString());
        else throw new Error("A greeting comes first, and only once.");
      } catch {
        refuse(closeCodes.misbehaved, "That was not a message of this game.");
      }
    });
    socket.on("close", () => clearInterval(silence));
    // A broken connection also closes, which is where it is dealt with.
    socket.on("error", () => {});
  };

  const server = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  server.on("connection", accept);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  let timer: NodeJS.Timeout;
  const run = () => {
    authority.advance(now());
    timer = setTimeout(run, authority.msToNextStep(now()));
  };
  run();

  return {
    port: (server.address() as AddressInfo).port,
    authority,
    save: () =>
      JSON.stringify({
        match: Buffer.from(match.save()).toString("base64"),
        seats: [...seats],
      } satisfies SavedServer),
    close: async () => {
      clearTimeout(timer);
      for (const waiting of leaving.values()) clearTimeout(waiting);
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
};
