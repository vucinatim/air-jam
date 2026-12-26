import { readCarried, writeCarried } from "./carried";
import { channelEnd } from "./channel";
import { goodbyeSchema, type Line, type Reach } from "./line";
import { readFromRoom, type ToRoom } from "./meeting";
import { introduceTo, type Introduction } from "./signals";
import type { FromOwn, FromWorker, ToOwn, ToWorker } from "./worker-messages";

/** Two pages that can reach each other do so in a second or two. After this the room carries the match. */
const DIRECT_WITHIN_MS = 6_000;
const LOST = 1006;
/**
 * The match speaks at least once a second. A direct line itself takes half a
 * minute to notice that the other page is gone.
 */
const GONE_AFTER_MS = 5_000;

/**
 * Reaches the page that decides the match, which a room introduces: directly
 * where the two networks allow it, and through the room where they do not.
 */
export const throughMeeting =
  (url: string): Reach =>
  (hearer) =>
    new Promise((resolve, reject) => {
      const room = new WebSocket(url);
      room.binaryType = "arraybuffer";
      let introduction: Introduction | null = null;
      let carries = false;
      let settled = false;
      let over = false;
      let patience: ReturnType<typeof setTimeout> | undefined;
      let heardAt = 0;
      let listening: ReturnType<typeof setInterval> | undefined;

      const say = (message: ToRoom) => room.send(JSON.stringify(message));
      const end = (code: number, reason: string) => {
        if (over) return;
        over = true;
        clearTimeout(patience);
        clearInterval(listening);
        introduction?.line.close();
        room.close();
        if (settled) hearer.closed(code, reason);
        else reject(new Error(reason || "Nobody was reached."));
      };
      const settle = (line: Line) => {
        settled = true;
        clearTimeout(patience);
        resolve(line);
      };
      const letRoomCarry = () => {
        if (settled || over) return;
        introduction?.line.close();
        introduction = null;
        carries = true;
        settle({
          ordered: true,
          send: (message) => {
            if (room.readyState === WebSocket.OPEN)
              room.send(writeCarried(message) as Uint8Array<ArrayBuffer>);
          },
          congested: () => room.bufferedAmount > 0,
          close: () => end(LOST, ""),
        });
      };
      const goDirect = (channel: RTCDataChannel) => {
        const { line } = introduction!;
        const { send, congested } = channelEnd(channel);
        channel.onopen = () => {
          if (settled || over) return;
          settle({
            ordered: true,
            send,
            congested,
            close: () => end(LOST, ""),
          });
          heardAt = performance.now();
          listening = setInterval(() => {
            if (performance.now() - heardAt > GONE_AFTER_MS) end(LOST, "");
          }, 1_000);
          // The two need it no more, and a room nobody is in costs nothing.
          room.close();
        };
        channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
          heardAt = performance.now();
          if (typeof data !== "string")
            return hearer.received(new Uint8Array(data));
          const { code, reason } = goodbyeSchema.parse(JSON.parse(data));
          end(code, reason);
        };
        channel.onclose = () => end(LOST, "");
        line.addEventListener("connectionstatechange", () => {
          if (line.connectionState !== "failed") return;
          if (settled) end(LOST, "");
          else letRoomCarry();
        });
      };

      room.onopen = () => say({ type: "seek" });
      room.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (typeof data !== "string") {
          if (!carries) return;
          const carried = readCarried(new Uint8Array(data));
          if (carried instanceof Uint8Array) hearer.received(carried);
          else if (typeof carried !== "string")
            end(carried.code, carried.reason);
          return;
        }
        const message = readFromRoom(data);
        if (message.type === "waiting") {
          // It decided a moment ago; a new line starts with a new greeting.
          if (carries) return end(LOST, "");
          introduction?.line.close();
          introduction = null;
          clearTimeout(patience);
          hearer.waiting();
        } else if (message.type === "met") {
          // Another page took the match over, and has not been greeted.
          if (carries) return end(LOST, "");
          if (typeof RTCPeerConnection === "undefined") return letRoomCarry();
          introduction = introduceTo((words) => {
            if (room.readyState === WebSocket.OPEN)
              say({ type: "tell", words });
          });
          introduction.line.ondatachannel = ({ channel }) => goDirect(channel);
          patience = setTimeout(letRoomCarry, DIRECT_WITHIN_MS);
        } else if (message.type === "told")
          introduction?.hear(message.words).catch(letRoomCarry);
      };
      room.onclose = ({ code, reason }) => {
        if (carries || !settled) end(code, reason);
      };
      room.onerror = () => {
        if (carries || !settled) end(LOST, "");
      };
    });

/**
 * Lets a worker of this page decide the match for everyone a room introduces,
 * and reaches it from here. Direct lines can only be made by a page, so this
 * one makes them and hands each to the worker.
 */
export const decideHere = (
  worker: Worker,
  {
    url,
    key,
    fair,
    kept,
  }: {
    url: string;
    key: string;
    fair: boolean;
    /** The match as it was last saved, for as long as this tab lives. */
    kept: { match: string | null };
  },
): Reach => {
  const say = (message: ToWorker, given: Transferable[] = []) =>
    worker.postMessage(message, given);
  const introductions = new Map<number, Introduction>();
  const lines = new Set<RTCPeerConnection>();
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === "saved") return void (kept.match = data.match);
    const { type, guest } = data;
    if (type === "told") {
      // A guest whose words make no sense stays without a direct line.
      introductions.get(guest)?.hear(data.words).catch(console.warn);
      return;
    }
    // Whoever has found their way leaves the room, and the line stays.
    if (type === "left") return void introductions.delete(guest);
    if (typeof RTCPeerConnection === "undefined") return;
    const introduction = introduceTo((words) =>
      say({ type: "tell", guest, words }),
    );
    introductions.set(guest, introduction);
    const { line } = introduction;
    lines.add(line);
    line.onconnectionstatechange = () => {
      if (line.connectionState !== "failed") return;
      line.close();
      lines.delete(line);
    };
    const channel = line.createDataChannel("match");
    // A channel can only be handed over before it is used.
    say({ type: "channel", guest, channel }, [
      channel as unknown as Transferable,
    ]);
    void introduction.offer();
  };
  say({ type: "decide", url, key, fair, saved: kept.match });
  keepAwake();
  // Otherwise the others would wait to see whether this page comes back.
  addEventListener("pagehide", () => {
    for (const line of lines) line.close();
  });

  return (hearer) => {
    const { port1, port2 } = new MessageChannel();
    const over = (message: FromOwn) => port1.postMessage(message);
    port1.onmessage = ({ data }: MessageEvent<ToOwn>) => {
      if (data instanceof Uint8Array) return hearer.received(data);
      port1.close();
      hearer.closed(data.code, data.reason);
    };
    say({ type: "own", port: port2 }, [port2]);
    return Promise.resolve({
      ordered: true,
      send: over,
      congested: () => false,
      close: () => {
        over(null);
        port1.close();
      },
    });
  };
};

/**
 * Holds a silent sound output open from the first click or key on, which is
 * when a page may. Chrome counts a hidden page without sound as background
 * work, and then even its workers get little attention.
 */
const keepAwake = (): void => {
  const open = () => {
    const output = new AudioContext();
    const silence = new GainNode(output, { gain: 0 });
    const source = new ConstantSourceNode(output);
    source.connect(silence).connect(output.destination);
    source.start();
    for (const type of ["pointerdown", "keydown"])
      window.removeEventListener(type, open);
  };
  for (const type of ["pointerdown", "keydown"])
    window.addEventListener(type, open);
};
