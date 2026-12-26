import type { Goodbye } from "./line";

/**
 * Bytes that may be waiting to leave before a line counts as full. A browser
 * notices late that a message has left, often not before the next, so a few
 * always seem to wait.
 */
const USUALLY_WAITING = 1_000;

/** One side of a direct line: bytes are the match's, and text is why it was let go. */
export const channelEnd = (channel: RTCDataChannel) => {
  channel.binaryType = "arraybuffer";
  const say = (message: string | Uint8Array) => {
    if (channel.readyState === "open")
      channel.send(message as Uint8Array<ArrayBuffer>);
  };
  return {
    send: say,
    congested: () => channel.bufferedAmount > USUALLY_WAITING,
    close: (goodbye?: Goodbye) => {
      if (goodbye) say(JSON.stringify(goodbye));
      channel.close();
    },
  };
};
