import { readCarried, writeCarried } from "./carried";
import { channelEnd } from "./channel";
import { newKey } from "./key";
import { goodbyeSchema, type Line, type Reach } from "./line";
import { MAX_TURNS, readFromRoom, type ToRoom } from "./meeting";
import { introduceTo, type Introduction } from "./signals";
import type { FromOwn, FromWorker, ToOwn, ToWorker } from "./worker-messages";

/** Two pages that can reach each other do so in a second or two. After this the room carries the match. */
const DIRECT_WITHIN_MS = 6_000;
const LOST = 1006;
/**
 * The match speaks at least once a second, whichever way it comes. A direct
 * line itself takes half a minute to notice that the other page is gone, and
 * a room does not say that a page in it stopped.
 */
const GONE_AFTER_MS = 5_000;

/**
 * Reaches the page that decides the match, which a room introduces: directly
 * where the two networks allow it, and through the room where they do not.
 */
export const throughMeeting =
  (url: string): Reach =>
  (hearer, givenUp) =>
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
        givenUp.removeEventListener("abort", giveUp);
        introduction?.line.close();
        room.close();
        if (settled) hearer.closed(code, reason);
        else reject(new Error(reason || "Nobody was reached."));
      };
      const giveUp = () => end(LOST, "");
      givenUp.addEventListener("abort", giveUp);
      const settle = (way: Pick<Line, "send" | "congested">) => {
        settled = true;
        clearTimeout(patience);
        heardAt = performance.now();
        listening = setInterval(() => {
          if (performance.now() - heardAt > GONE_AFTER_MS) end(LOST, "");
        }, 1_000);
        resolve({ ordered: true, ...way, close: () => end(LOST, "") });
      };
      const letRoomCarry = () => {
        if (settled || over) return;
        introduction?.line.close();
        introduction = null;
        carries = true;
        settle({
          send: (message) => {
            if (room.readyState === WebSocket.OPEN)
              room.send(writeCarried(message) as Uint8Array<ArrayBuffer>);
          },
          congested: () => room.bufferedAmount > 0,
        });
      };
      const goDirect = (channel: RTCDataChannel) => {
        const { line } = introduction!;
        const { send, congested } = channelEnd(channel);
        channel.onopen = () => {
          if (settled || over) return;
          settle({ send, congested });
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
          heardAt = performance.now();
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

/** What a tab keeps of the match it decides, to go on after it is loaded again. */
export interface DecidedHere {
  /** The match as it was last saved. */
  match: string | null;
  /** The last turn the room is known to know, and any taken since. */
  turns: readonly string[];
}

/** An offer still without a line this long after its guest left the room was given up. */
const ABANDONED_AFTER_MS = 10_000;

/**
 * Lets a worker of this page decide the match for everyone a room introduces,
 * and reaches it from here. Direct lines can only be made by a page, so this
 * one makes them and hands each to the worker.
 */
export const decideHere = (
  worker: Worker,
  { url, fair, kept }: { url: string; fair: boolean; kept: DecidedHere },
): Reach => {
  const say = (message: ToWorker, given: Transferable[] = []) =>
    worker.postMessage(message, given);
  const introductions = new Map<number, Introduction>();
  const forget = (guest: number) => {
    introductions.get(guest)?.line.close();
    introductions.delete(guest);
  };
  const forgetAll = () => [...introductions.keys()].forEach(forget);
  const introduce = (guest: number) => {
    forget(guest);
    if (typeof RTCPeerConnection === "undefined") return;
    const introduction = introduceTo((words) =>
      say({ type: "tell", guest, words }),
    );
    introductions.set(guest, introduction);
    const { line } = introduction;
    line.onconnectionstatechange = () => {
      if (line.connectionState === "failed") forget(guest);
    };
    const channel = line.createDataChannel("match");
    // A channel can only be handed over before it is used.
    say({ type: "channel", guest, channel }, [
      channel as unknown as Transferable,
    ]);
    // Without an offer they find no direct line, and the room carries the match.
    introduction.offer().catch(console.warn);
  };

  const follows = kept.turns;
  const turn = newKey();
  // Kept before it is said, as the room may hear it and this page not live to know.
  kept.turns = [...follows, turn].slice(-MAX_TURNS);
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === "saved") kept.match = data.match;
    else if (data.type === "decides") kept.turns = [turn];
    else if (data.type === "stopped") letGo();
    else if (data.type === "came") introduce(data.guest);
    else if (data.type === "done") forget(data.guest);
    else if (data.type === "told")
      introductions.get(data.guest)?.hear(data.words).catch(console.warn);
    else
      // Whoever has found their way leaves the room too, and may be told of first.
      setTimeout(() => {
        const line = introductions.get(data.guest)?.line;
        if (line?.connectionState !== "connected") forget(data.guest);
      }, ABANDONED_AFTER_MS);
  };
  say({ type: "decide", url, turn, follows, fair, saved: kept.match });
  const letSleep = keepAwake();
  const letGo = () => {
    forgetAll();
    letSleep();
    removeEventListener("pagehide", forgetAll);
  };
  // Otherwise the others would wait to see whether this page comes back.
  addEventListener("pagehide", forgetAll);

  return (hearer) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }: MessageEvent<ToOwn>) => {
      if (data instanceof Uint8Array) return hearer.received(data);
      port1.close();
      hearer.closed(data.code, data.reason);
    };
    say({ type: "own", port: port2 }, [port2]);
    return Promise.resolve({
      ordered: true,
      send: (message: FromOwn) => port1.postMessage(message),
      congested: () => false,
      close: () => {
        port1.close();
        // It says when it has stopped, and all of this page's part ends then.
        say({ type: "leave" });
      },
    });
  };
};

const FIRST_TOUCHES = ["pointerdown", "keydown"];

/**
 * Holds a silent sound output open from the first click or key on, which is
 * when a page may, until the returned function is called. Chrome counts a
 * hidden page without sound as background work, and then even its workers get
 * little attention.
 */
const keepAwake = (): (() => void) => {
  let output: AudioContext | null = null;
  const stopListening = () => {
    for (const type of FIRST_TOUCHES) removeEventListener(type, open);
  };
  const open = () => {
    stopListening();
    output = new AudioContext();
    const silence = new GainNode(output, { gain: 0 });
    const source = new ConstantSourceNode(output);
    source.connect(silence).connect(output.destination);
    source.start();
  };
  for (const type of FIRST_TOUCHES) addEventListener(type, open);
  return () => {
    stopListening();
    void output?.close();
    output = null;
  };
};
