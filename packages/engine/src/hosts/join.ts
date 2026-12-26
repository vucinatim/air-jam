import type { Game } from "../game";
import { Client, type ClientReport } from "../net/client";
import type { Session } from "../play";
import { closeCodes, type Hello } from "./hello";

const FIRST_RETRY_MS = 250;
const LONGEST_RETRY_MS = 4_000;

export interface OnlineSession extends Session {
  readonly report: ClientReport;
  readonly covers: Client["covers"];
  /** Leaves for good and closes the connection. */
  leave(): void;
}

/** A key nobody else can guess, to keep for as long as the seat should be found again. */
export const newSeatKey = (): string =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * Joins the match a server decides at a WebSocket address, and joins it again
 * whenever the connection is lost, into the same seat for the same key.
 */
export const joinMatch = (
  game: Game,
  url: string,
  { name, seat = newSeatKey() }: { name: string; seat?: string },
): OnlineSession => {
  const [page] = crypto.getRandomValues(new Uint32Array(1));
  const client = new Client(game, page);
  let socket: WebSocket | null = null;
  let retryMs = FIRST_RETRY_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let left = false;

  const open = () => {
    const opening = new WebSocket(url);
    socket = opening;
    opening.binaryType = "arraybuffer";
    opening.onopen = () => {
      opening.send(JSON.stringify({ seat, name } satisfies Hello));
      client.connect({
        ordered: true,
        send: (message) => {
          if (opening.readyState === WebSocket.OPEN)
            opening.send(message as Uint8Array<ArrayBuffer>);
        },
        congested: () => opening.bufferedAmount > 0,
      });
    };
    opening.onmessage = ({ data }) => {
      retryMs = FIRST_RETRY_MS;
      client.receive(new Uint8Array(data as ArrayBuffer), performance.now());
    };
    let over = false;
    const lost = (code: number, reason: string) => {
      if (over) return;
      over = true;
      client.connect(null);
      if (left) return;
      if (code === closeCodes.full || code === closeCodes.misbehaved) {
        client.end({ phase: "refused", reason });
        return;
      }
      retry = setTimeout(open, retryMs);
      retryMs = Math.min(LONGEST_RETRY_MS, retryMs * 2);
    };
    opening.onclose = ({ code, reason }) => lost(code, reason);
    // Node reports a connection that never opened only as an error.
    opening.onerror = () => lost(1006, "");
  };
  open();

  return {
    get me() {
      return client.me;
    },
    get run() {
      return client.run;
    },
    get status() {
      return client.status;
    },
    world: client.world,
    report: client.report,
    covers: client.covers,
    frame: (now) => client.frame(now),
    control: (held) => client.control(held),
    send: (command, payload) => client.send(command, payload),
    on: (event, listener) => client.on(event, listener),
    leave() {
      left = true;
      client.end({ phase: "left" });
      clearTimeout(retry);
      socket?.close();
    },
  };
};
