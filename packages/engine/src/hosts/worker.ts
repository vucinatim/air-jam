import type { Game } from "../game";
import { HeldLine } from "../net/held";
import { readCarried, writeCarried, type Carried } from "./carried";
import { channelEnd } from "./channel";
import { closeCodes } from "./hello";
import type { Goodbye } from "./line";
import { addressed, readAddressed, readFromRoom, type ToRoom } from "./meeting";
import {
  MatchTable,
  type SeatedSocket,
  type TableOptions,
  type TableSocket,
} from "./table";
import type { FromOwn, FromWorker, ToOwn, ToWorker } from "./worker-messages";

/** How often to see whether someone came, while nobody is there. */
const IDLE_MS = 100;

export interface DecidedMatch {
  /** Seats somebody who reached this page from elsewhere. */
  accept(socket: TableSocket): SeatedSocket;
  /**
   * Seats the player whose page this is. In a fair match their line is held
   * back by as much as the others' lines take, or they would always be first
   * at whatever both see at once.
   */
  acceptOwn(port: MessagePort): void;
  /** The match and its seats as text, to go on with. It holds the match's secret. */
  save(): string;
  /** Decides no more. The page's own player hears why, and the others look for the match again. */
  stop(goodbye: Goodbye): void;
}

/**
 * Decides one match in a worker of one player's page. It has to be a worker:
 * a hidden page's own timers run once a second. And the page has to keep a
 * sound output open, however silent, or Chrome gives the whole process so
 * little attention once it is hidden that a worker stutters as well.
 */
export const decideMatch = (
  game: Game,
  { fair = true, ...options }: TableOptions & { fair?: boolean } = {},
): DecidedMatch => {
  const now = () => performance.now();
  const table = new MatchTable(
    game,
    { onFault: (fault) => console.error(fault), ...options },
    (numbers) => crypto.getRandomValues(numbers),
    now(),
  );
  const own = new HeldLine();
  let ownSeat: SeatedSocket | null = null;
  let sayToOwn: ((message: ToOwn) => void) | null = null;
  let stopped: Goodbye | null = null;
  const others = new Set<TableSocket>();
  let timer: ReturnType<typeof setTimeout>;

  const othersTripMs = () => {
    const { authority } = table;
    return Math.max(
      0,
      ...authority.players
        .filter(({ id, connected }) => connected && id !== ownSeat?.player)
        .map(({ id }) => authority.tripMs(id) ?? 0),
    );
  };
  const run = () => {
    clearTimeout(timer);
    if (stopped) return;
    const at = now();
    table.authority.decidedBy = ownSeat?.player ?? null;
    if (fair) own.follow(othersTripMs(), at);
    own.advance(at);
    table.advance(at);
    timer = setTimeout(
      run,
      Math.min(
        own.msToNext(at),
        table.attended ? table.authority.msToNextStep(at) : IDLE_MS,
      ),
    );
  };
  run();

  return {
    accept(socket) {
      const seat = table.accept(socket, now());
      others.add(socket);
      return {
        get player() {
          return seat.player;
        },
        receive: seat.receive,
        closed(at) {
          others.delete(socket);
          seat.closed(at);
        },
      };
    },
    acceptOwn(port) {
      const say = (message: ToOwn) => port.postMessage(message);
      if (stopped) return say(stopped);
      ownSeat?.closed(now());
      const seat = table.accept(
        {
          send: (message) => own.hold(() => say(message), now()),
          congested: () => false,
          close: (code, reason) => say({ code, reason }),
        },
        now(),
      );
      ownSeat = seat;
      port.onmessage = ({ data }: MessageEvent<FromOwn>) => {
        own.hold(() => seat.receive(data, now()), now());
        run();
      };
      sayToOwn = say;
    },
    save: () => table.save(),
    stop(goodbye) {
      stopped = goodbye;
      clearTimeout(timer);
      sayToOwn?.(goodbye);
      for (const socket of [...others])
        socket.close(LOOK_AGAIN, "The match is decided elsewhere now.");
    },
  };
};

/** A page that is loaded again goes on with its match from at most this long before. */
const SAVE_EVERY_MS = 2_000;
/** Any code that does not turn a page away for good. */
const LOOK_AGAIN = 1001;
const FIRST_RETRY_MS = 250;
const LONGEST_RETRY_MS = 4_000;

/**
 * Makes a module worker decide the match of the page that started it: all a
 * game's worker file has to call. Guests come through a room, which hands
 * each of them a direct line made by the page, or carries the match itself.
 */
export const decideInWorker = (game: Game): void => {
  const page = self as unknown as {
    onmessage: (event: MessageEvent<ToWorker>) => void;
    postMessage(message: FromWorker): void;
    close(): void;
  };
  let match: DecidedMatch;
  let room: WebSocket | null = null;
  let retryMs = FIRST_RETRY_MS;
  let saving: ReturnType<typeof setInterval>;
  let retry: ReturnType<typeof setTimeout>;
  let over = false;
  const carried = new Map<number, SeatedSocket>();

  const toRoom = (message: ToRoom) => {
    if (room?.readyState === WebSocket.OPEN) room.send(JSON.stringify(message));
  };
  const carryFor = (guest: number): SeatedSocket => {
    const send = (message: Carried) => {
      if (room?.readyState === WebSocket.OPEN)
        room.send(
          addressed(guest, writeCarried(message)) as Uint8Array<ArrayBuffer>,
        );
    };
    const seat = match.accept({
      send,
      congested: () => room !== null && room.bufferedAmount > 0,
      close: (code, reason) => {
        send({ code, reason });
        letGo(guest);
      },
    });
    carried.set(guest, seat);
    page.postMessage({ type: "done", guest });
    return seat;
  };
  const letGo = (guest: number) => {
    carried.get(guest)?.closed(performance.now());
    carried.delete(guest);
  };

  const stop = (goodbye: Goodbye) => {
    if (over) return;
    over = true;
    clearInterval(saving);
    clearTimeout(retry);
    match.stop(goodbye);
    room?.close();
    page.postMessage({ type: "stopped" });
  };
  const meet = (url: string, turn: string, follows: readonly string[]) => {
    const opening = new WebSocket(url);
    room = opening;
    opening.binaryType = "arraybuffer";
    opening.onopen = () => {
      retryMs = FIRST_RETRY_MS;
      toRoom({ type: "decide", turn, follows: [...follows] });
    };
    opening.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== "string") {
        const { guest, message } = readAddressed(new Uint8Array(data));
        const said = readCarried(message);
        if (typeof said === "string" || said instanceof Uint8Array)
          (carried.get(guest) ?? carryFor(guest)).receive(
            said,
            performance.now(),
          );
        return;
      }
      const message = readFromRoom(data);
      if (message.type === "came" || message.type === "left") {
        if (message.type === "left") letGo(message.guest);
        page.postMessage(message);
      } else if (message.type === "decides") page.postMessage(message);
      else if (message.type === "told" && message.guest !== undefined)
        page.postMessage({
          type: "told",
          guest: message.guest,
          words: message.words,
        });
    };
    opening.onclose = ({ code, reason }) => {
      for (const guest of [...carried.keys()]) letGo(guest);
      if (over) return;
      if (code === closeCodes.taken || code === closeCodes.moved)
        return stop({ code, reason });
      // Those on a direct line play on meanwhile.
      retry = setTimeout(() => meet(url, turn, follows), retryMs);
      retryMs = Math.min(LONGEST_RETRY_MS, retryMs * 2);
    };
  };

  page.onmessage = ({ data }) => {
    if (data.type === "decide") {
      match = decideMatch(game, {
        fair: data.fair,
        saved: data.saved ?? undefined,
      });
      saving = setInterval(
        () => page.postMessage({ type: "saved", match: match.save() }),
        SAVE_EVERY_MS,
      );
      meet(data.url, data.turn, data.follows);
    } else if (data.type === "own") match.acceptOwn(data.port);
    else if (data.type === "tell")
      toRoom({ type: "tell", guest: data.guest, words: data.words });
    else if (data.type === "leave") {
      stop({ code: LOOK_AGAIN, reason: "They left." });
      page.close();
    } else
      seatDirect(match, data.channel, () =>
        page.postMessage({ type: "done", guest: data.guest }),
      );
  };
};

const seatDirect = (
  match: DecidedMatch,
  channel: RTCDataChannel,
  done: () => void,
): void => {
  channel.onclose = done;
  const { send, congested, close } = channelEnd(channel);
  // Finding a line can take longer than the match waits for a greeting.
  const welcome = () => {
    const seat = match.accept({
      send,
      congested,
      close: (code, reason) => close({ code, reason }),
    });
    channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) =>
      seat.receive(
        typeof data === "string" ? data : new Uint8Array(data),
        performance.now(),
      );
    channel.onclose = () => {
      seat.closed(performance.now());
      done();
    };
  };
  if (channel.readyState === "open") welcome();
  else channel.onopen = welcome;
};
