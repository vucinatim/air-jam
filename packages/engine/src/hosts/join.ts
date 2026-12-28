import type { Game } from "../game";
import { Client, type ClientReport } from "../net/client";
import type { Session } from "../play";
import { closeCodes, type Hello } from "./hello";
import { newKey } from "./key";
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
  /** The secret of the page before this one, whose player may have closed it and come back. */
  readonly before?: string;
  /** Hears that this page has its seat, so that only now its secret counts instead of the one before. */
  readonly seated?: () => void;
}

export interface OnlineSession extends Session {
  readonly report: ClientReport;
  readonly covers: Client["covers"];
  /** Leaves for good and closes the connection. */
  leave(): void;
}

/** To keep for as long as the seat should be found again. */
export const newSeatKey = newKey;

/**
 * Joins the match decided at a place, and joins it again whenever the
 * connection is lost, into the same seat.
 */
export const joinMatch = (
  game: Game,
  { reach, seat, before, seated }: Place,
  { name }: { name: string },
): OnlineSession => {
  const [page] = crypto.getRandomValues(new Uint32Array(1));
  const client = new Client(game, page, () => performance.now());
  let line: Line | null = null;
  let retryMs = FIRST_RETRY_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const givingUp = new AbortController();
  const finish = () => {
    clearTimeout(retry);
    givingUp.abort();
    line?.close();
  };

  const comeAgain = () => {
    if (client.hasEnded) return;
    retry = setTimeout(come, retryMs);
    retryMs = Math.min(LONGEST_RETRY_MS, retryMs * 2);
  };
  const come = () => {
    void reach(
      {
        received: (message) => {
          retryMs = FIRST_RETRY_MS;
          // Nobody is told anything before they sit.
          seated?.();
          client.receive(message, performance.now());
          // A page that can only be reloaded would keep a seat from somebody.
          if (client.hasEnded) finish();
        },
        waiting: () => client.wait(),
        closed: (code, reason) => {
          line = null;
          client.connect(null);
          if (FINAL_CODES.includes(code))
            client.end({ phase: "refused", reason });
          else comeAgain();
        },
      },
      givingUp.signal,
    ).then((opened) => {
      if (client.hasEnded) return opened.close();
      line = opened;
      opened.send(JSON.stringify({ seat, before, name } satisfies Hello));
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
    get ownTime() {
      return client.ownTime;
    },
    get run() {
      return client.run;
    },
    get decidedBy() {
      return client.decidedBy;
    },
    get status() {
      return client.status;
    },
    world: client.world,
    report: client.report,
    covers: client.covers,
    frame: (now) => client.frame(now),
    ready: () => client.ready(),
    pause: (wanted) => client.pause(wanted),
    get standing() {
      return client.standing;
    },
    control: (held) => client.control(held),
    send: (command, payload) => client.send(command, payload),
    on: (event, listener) => client.on(event, listener),
    leave() {
      client.end({ phase: "left" });
      if (inPage) document.removeEventListener("visibilitychange", noticeLooks);
      finish();
    },
  };
};
