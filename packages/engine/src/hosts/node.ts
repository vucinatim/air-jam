import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { Game } from "../game";
import type { Authority } from "../net/authority";
import { MAX_CLIENT_MESSAGE_BYTES } from "../net/messages";
import { MatchTable, type TableOptions } from "./table";

/** How often to see whether someone came, while nobody is there. */
const IDLE_MS = 100;

export type ServerOptions = Omit<TableOptions, "saved"> & {
  port?: number;
  host?: string;
};

export interface MatchesServer {
  readonly port: number;
  close(): Promise<void>;
}

export interface MatchServer extends MatchesServer {
  readonly authority: Authority;
  /** The match and its seats as text, to start another server with. It holds the match's secret. */
  save(): string;
}

const now = () => performance.now();

const layTable = (game: Game, options: TableOptions) =>
  new MatchTable(
    game,
    { onFault: (fault) => console.error(fault), ...options },
    (numbers) => crypto.getRandomValues(numbers),
    now(),
  );

const seat = (table: MatchTable, socket: WebSocket) => {
  const guest = table.accept(
    {
      send: (message) => socket.send(message),
      congested: () => socket.bufferedAmount > 0,
      close: (code, reason) => socket.close(code, reason),
    },
    now(),
  );
  socket.on("message", (data: Buffer, binary) =>
    guest.receive(binary ? new Uint8Array(data) : data.toString(), now()),
  );
  socket.on("close", () => guest.closed(now()));
  // A broken connection also closes, which is where it is dealt with.
  socket.on("error", () => {});
};

/** Steps a match until the returned function is called, or until it is deserted if someone wants to know. */
const run = (table: MatchTable, deserted?: () => void) => {
  const go = () => {
    table.advance(now());
    if (deserted && table.deserted) return deserted();
    timer = setTimeout(
      go,
      table.attended ? table.authority.msToNextStep(now()) : IDLE_MS,
    );
  };
  let timer = setTimeout(go);
  return () => clearTimeout(timer);
};

const listen = async (
  { port = 0, host }: ServerOptions,
  tableAt: (address: string) => MatchTable,
) => {
  const server = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  server.on("connection", (socket, { url }) => seat(tableAt(url!), socket));
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
};

/** Decides one match on this machine for players who connect over WebSocket. */
export const serveMatch = async (
  game: Game,
  { port, host, ...options }: ServerOptions & { saved?: string } = {},
): Promise<MatchServer> => {
  const table = layTable(game, options);
  const server = await listen({ port, host }, () => table);
  const stop = run(table);
  return {
    port: server.port,
    authority: table.authority,
    save: () => table.save(),
    close: () => {
      stop();
      return server.close();
    },
  };
};

/**
 * Decides a match for each address players connect to, from the first one
 * there until nobody's seat waits for them any more.
 */
export const serveMatches = async (
  game: Game,
  { port, host, ...options }: ServerOptions = {},
): Promise<MatchesServer> => {
  const matches = new Map<string, { table: MatchTable; stop: () => void }>();
  const tableAt = (address: string) => {
    const there = matches.get(address);
    if (there) return there.table;
    const table = layTable(game, options);
    const stop = run(table, () => matches.delete(address));
    matches.set(address, { table, stop });
    return table;
  };
  const server = await listen({ port, host }, tableAt);
  return {
    port: server.port,
    close: () => {
      for (const { stop } of matches.values()) stop();
      return server.close();
    },
  };
};
