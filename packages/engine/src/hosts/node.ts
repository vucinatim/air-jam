import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { Game } from "../game";
import type { Authority } from "../net/authority";
import { MAX_CLIENT_MESSAGE_BYTES } from "../net/messages";
import { MatchTable, type TableOptions } from "./table";

/** How often to see whether someone came, while nobody is there. */
const IDLE_MS = 100;

export interface MatchServer {
  readonly port: number;
  readonly authority: Authority;
  /** The match and its seats as text, to start another server with. It holds the match's secret. */
  save(): string;
  close(): Promise<void>;
}

/** Decides one match on this machine for players who connect over WebSocket. */
export const serveMatch = async (
  game: Game,
  {
    port = 0,
    host,
    ...options
  }: TableOptions & { port?: number; host?: string } = {},
): Promise<MatchServer> => {
  const now = () => performance.now();
  const table = new MatchTable(
    game,
    { onFault: (fault) => console.error(fault), ...options },
    (numbers) => crypto.getRandomValues(numbers),
    now(),
  );
  const server = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  server.on("connection", (socket) => {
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
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  let timer: NodeJS.Timeout;
  const run = () => {
    table.advance(now());
    timer = setTimeout(
      run,
      table.attended ? table.authority.msToNextStep(now()) : IDLE_MS,
    );
  };
  run();

  return {
    port: (server.address() as AddressInfo).port,
    authority: table.authority,
    save: () => table.save(),
    close: async () => {
      clearTimeout(timer);
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
};
