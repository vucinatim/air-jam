import { z } from "zod";
import type { Link } from "../net/link";

/** An open connection to whoever decides the match. */
export interface Line extends Link {
  /** The first message is the greeting, as text; everything after it is bytes. */
  send(message: string | Uint8Array): void;
  close(): void;
}

/** Why a match let go of a line, told in words where the line itself carries no reason. */
export const goodbyeSchema = z.object({
  code: z.number().int(),
  reason: z.string(),
});
export type Goodbye = z.infer<typeof goodbyeSchema>;

/** What a page hears over its line, from the moment it is open. */
export interface LineHearer {
  received(message: Uint8Array): void;
  /** While still trying: the room is there, and nobody in it decides a match. */
  waiting(): void;
  /** Told once, and nothing after it. The code is one of `closeCodes` when the match closed it. */
  closed(code: number, reason: string): void;
}

/**
 * One attempt to reach whoever decides the match, whatever the way. Rejects
 * when nobody was reached, or when it is given up before.
 */
export type Reach = (hearer: LineHearer, givenUp: AbortSignal) => Promise<Line>;

/** Reaches a server that decides the match at a WebSocket address. */
export const overWebSocket =
  (url: string): Reach =>
  (hearer, givenUp) =>
    new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const giveUp = () => socket.close();
      givenUp.addEventListener("abort", giveUp);
      socket.binaryType = "arraybuffer";
      let open = false;
      let over = false;
      const lost = (code: number, reason: string) => {
        if (over) return;
        over = true;
        givenUp.removeEventListener("abort", giveUp);
        if (open) hearer.closed(code, reason);
        else reject(new Error(reason || "Nobody answered."));
      };
      socket.onopen = () => {
        open = true;
        resolve({
          ordered: true,
          send: (message) => {
            if (socket.readyState === WebSocket.OPEN)
              socket.send(message as string | Uint8Array<ArrayBuffer>);
          },
          congested: () => socket.bufferedAmount > 0,
          close: () => socket.close(),
        });
      };
      socket.onmessage = ({ data }) =>
        hearer.received(new Uint8Array(data as ArrayBuffer));
      socket.onclose = ({ code, reason }) => lost(code, reason);
      // Node reports a connection that never opened only as an error.
      socket.onerror = () => lost(1006, "");
    });
