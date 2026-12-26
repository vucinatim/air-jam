import type { Game } from "../game";
import { Client, type ClientReport } from "../net/client";
import type { Session } from "../play";
import { closeCodes, type Hello } from "./hello";
import type { Line, Reach } from "./line";

const FIRST_RETRY_MS = 250;
const LONGEST_RETRY_MS = 4_000;
/** Coming again would only be turned away again. */
const FINAL_CODES: readonly number[] = [
  closeCodes.full,
  closeCodes.misbehaved,
  closeCodes.moved,
  closeCodes.taken,
];

/** Where a page plays: whom it reaches, and as whom. */
export interface Place {
  readonly reach: Reach;
  /**
   * A secret of this page's own. Whoever has it has the seat, so it belongs to
   * this one place: another player's computer may be what reads it.
   */
  readonly seat: string;
}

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
 * Joins the match decided at a place, and joins it again whenever the
 * connection is lost, into the same seat.
 */
export const joinMatch = (
  game: Game,
  { reach, seat }: Place,
  { name }: { name: string },
): OnlineSession => {
  const [page] = crypto.getRandomValues(new Uint32Array(1));
  const client = new Client(game, page);
  let line: Line | null = null;
  let retryMs = FIRST_RETRY_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const comeAgain = () => {
    if (client.hasEnded) return;
    retry = setTimeout(come, retryMs);
    retryMs = Math.min(LONGEST_RETRY_MS, retryMs * 2);
  };
  const come = () => {
    void reach({
      received: (message) => {
        retryMs = FIRST_RETRY_MS;
        client.receive(message, performance.now());
        // A page that can only be reloaded would keep a seat from somebody.
        if (client.hasEnded) line?.close();
      },
      waiting: () => client.wait(),
      closed: (code, reason) => {
        line = null;
        client.connect(null);
        if (FINAL_CODES.includes(code))
          client.end({ phase: "refused", reason });
        else comeAgain();
      },
    }).then((opened) => {
      if (client.hasEnded) return opened.close();
      line = opened;
      opened.send(JSON.stringify({ seat, name } satisfies Hello));
      client.connect(opened);
      noticeLooks();
    }, comeAgain);
  };
  const inPage = typeof document !== "undefined";
  const noticeLooks = () =>
    client.turnAway(inPage && document.hidden, performance.now());
  come();
  if (inPage) document.addEventListener("visibilitychange", noticeLooks);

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
    ready: () => client.ready(),
    control: (held) => client.control(held),
    send: (command, payload) => client.send(command, payload),
    on: (event, listener) => client.on(event, listener),
    leave() {
      client.end({ phase: "left" });
      clearTimeout(retry);
      if (inPage) document.removeEventListener("visibilitychange", noticeLooks);
      line?.close();
    },
  };
};
