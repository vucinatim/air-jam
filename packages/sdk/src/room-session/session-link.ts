import {
  ABNORMAL_CLOSE_CODE,
  PING_FRAME,
  PONG_FRAME,
  roomCloseCodes,
  roomCloseReasonForCode,
  type RoomAddress,
  type RoomCloseReason,
  type RoomConnector,
  type RoomLink,
  type RoomWireData,
} from "../room-protocol";
import { AIR_JAM_SDK_VERSION } from "../runtime/sdk-version";
import { systemRoomClock, type RoomClock } from "./clock";

export type RoomSessionStatus =
  | { readonly phase: "connecting" }
  /** The room server queued this host's room; `position` is its place. */
  | { readonly phase: "waiting"; readonly position: number }
  | { readonly phase: "open" }
  /** `reason` is what the room said as it closed the last link; null when the link just died. */
  | {
      readonly phase: "reconnecting";
      readonly attempt: number;
      readonly reason: RoomCloseReason | null;
    }
  /** For good: the room said not to come back, or the session's owner closed it. */
  | {
      readonly phase: "closed";
      readonly reason: RoomCloseReason | "owner";
    };

/**
 * Thrown by a host's credential source that could not be asked: the network
 * dropped or its server had a bad moment. The link tries again, as after any
 * lost connection; every other failure is a refusal and ends the session.
 */
export class RoomCredentialUnavailableError extends Error {
  override readonly name = "RoomCredentialUnavailableError";
}

/**
 * Calls `wake` whenever the device may have its network back: it came back
 * online or the page became visible. Returns the call that stops listening.
 */
export type DeviceWakeEvents = (wake: () => void) => () => void;

export interface RoomSessionOptions {
  readonly connector: RoomConnector;
  /** This device's key; see `createRoomKey`. The same key always gets the same place back. */
  readonly key: string;
  /** The room instance the key belongs to, when a page resumes a place it held before. */
  readonly instance?: string;
  readonly clock?: RoomClock;
  /** Jitter for reconnect delays, from 0 inclusive to 1 exclusive. */
  readonly random?: () => number;
  /** In a browser, `browserDeviceWakeEvents`; none by default. */
  readonly deviceWakeEvents?: DeviceWakeEvents | null;
  /**
   * The client's own `ping`, which keeps carrier NAT mappings open and finds
   * a silently dead link. Null sends none, as a hidden tab's throttled timers
   * effectively do; the server's protocol-level pings still keep it.
   */
  readonly heartbeat?: {
    readonly intervalMs: number;
    readonly answerWithinMs: number;
  } | null;
  readonly retry?: {
    readonly firstDelayMs: number;
    readonly maximumDelayMs: number;
  };
  /**
   * How long a link waits for the room to welcome or queue it after its
   * hello; a hello lost on a half-open network otherwise waits for the
   * room's own timeout before the device tries again.
   */
  readonly helloAnswerWithinMs?: number;
}

export const DEFAULT_HEARTBEAT = {
  intervalMs: 20_000,
  answerWithinMs: 10_000,
} as const;
export const DEFAULT_HELLO_ANSWER_WITHIN_MS = 5_000;
/**
 * A person who presses while the room has said nothing for `quietMs` makes the
 * link ask; past `answerWithinMs` without a word it counts as unanswered. That
 * only informs the person: the heartbeat alone gives a link up.
 */
const ASK = { quietMs: 1_000, answerWithinMs: 500 } as const;
/** How long a link may take to open; a browser alone may wait minutes. */
const DIAL_WITHIN_MS = 10_000;
export const DEFAULT_RETRY = {
  firstDelayMs: 250,
  maximumDelayMs: 5_000,
} as const;
export const SESSION_SDK = `air-jam-sdk/${AIR_JAM_SDK_VERSION}`;

/** What a session tells the loop about its role. */
export interface SessionRole {
  /** Where the next link goes; a host that was given a code goes back to it. */
  address(): RoomAddress;
  /** The link's first frame; a promise when it waits on something, such as a credential. */
  hello(): string | Promise<string>;
  receive(data: RoomWireData): void;
  /** The link ended; whatever waited on it is now unconfirmed. */
  lost(): void;
  status(status: RoomSessionStatus): void;
  /** Whether the room still answers on an open link; see `SessionLink.ask`. */
  answering?(answering: boolean): void;
}

/**
 * Keeps one link to the room: says hello on every new link, sends the
 * heartbeat, and after a close either reconnects, with backoff and jitter
 * and at once when the device wakes, or stops for good when the close code
 * is terminal.
 */
export class SessionLink {
  private link: RoomLink | null = null;
  private dialling = false;
  private welcomed = false;
  private attempt = 0;
  private cancelRetry: (() => void) | null = null;
  private cancelPing: (() => void) | null = null;
  private cancelAnswer: (() => void) | null = null;
  private cancelHello: (() => void) | null = null;
  private cancelAsk: (() => void) | null = null;
  private heardAt = Number.NEGATIVE_INFINITY;
  private unanswered = false;
  private stopWakeEvents: (() => void) | null = null;
  private current: RoomSessionStatus = { phase: "connecting" };
  readonly clock: RoomClock;
  private readonly random: () => number;
  private readonly heartbeat: RoomSessionOptions["heartbeat"];
  private readonly retry: NonNullable<RoomSessionOptions["retry"]>;

  constructor(
    private readonly options: RoomSessionOptions,
    private readonly role: SessionRole,
  ) {
    this.clock = options.clock ?? systemRoomClock;
    this.random = options.random ?? Math.random;
    this.heartbeat =
      options.heartbeat === undefined ? DEFAULT_HEARTBEAT : options.heartbeat;
    this.retry = options.retry ?? DEFAULT_RETRY;
  }

  get status(): RoomSessionStatus {
    return this.current;
  }

  get open(): boolean {
    return this.welcomed;
  }

  /** False while the link is open but the room left the last `ask` unanswered. */
  get answering(): boolean {
    return !this.unanswered;
  }

  /** True while the link still holds data sent earlier, so fresher data should wait instead of queueing behind it. */
  get buffered(): boolean {
    return this.link?.buffered() ?? false;
  }

  start(): void {
    this.stopWakeEvents =
      this.options.deviceWakeEvents?.(() => this.deviceWoke()) ?? null;
    this.connect();
  }

  /** Sends on a welcomed link; false when there is none. */
  send(data: RoomWireData): boolean {
    if (!this.welcomed || !this.link) return false;
    this.link.send(data);
    return true;
  }

  /**
   * The person just did something: finds out within moments whether the room
   * still hears this link, which a silently dead network never says by itself.
   */
  ask(): void {
    const link = this.link;
    const now = this.clock.now();
    if (!this.heartbeat || !this.welcomed || !link) return;
    if (this.cancelAsk || now - this.heardAt < ASK.quietMs) return;
    link.send(PING_FRAME);
    this.cancelAsk = this.clock.at(now + ASK.answerWithinMs, () => {
      if (this.link === link) this.setAnswering(false);
    });
  }

  /** The room welcomed this link. */
  markOpen(): void {
    this.answered();
    this.welcomed = true;
    this.attempt = 0;
    this.setStatus({ phase: "open" });
  }

  waiting(position: number): void {
    this.answered();
    this.setStatus({ phase: "waiting", position });
  }

  /** Ends the session from this side, for good. */
  close(): void {
    this.end("owner");
  }

  /** The room sent a frame this client cannot read: they do not speak the same protocol. */
  fail(): void {
    this.end("unsupported-version");
  }

  private end(reason: RoomCloseReason | "owner"): void {
    if (this.current.phase === "closed") return;
    this.link?.close();
    this.drop();
    this.finish(reason);
  }

  private connect(): void {
    if (this.attempt === 0) this.setStatus({ phase: "connecting" });
    const link: RoomLink = this.options.connector(this.role.address(), {
      open: () => {
        if (this.link !== link) return;
        this.dialling = false;
        this.answered();
        const hello = this.role.hello();
        if (typeof hello === "string") return this.greet(link, hello);
        hello.then(
          (frame) => {
            if (this.link === link) this.greet(link, frame);
          },
          (error: unknown) => {
            if (this.link !== link) return;
            if (!(error instanceof RoomCredentialUnavailableError))
              return this.end("unauthorised");
            link.close();
            this.lost(ABNORMAL_CLOSE_CODE);
          },
        );
      },
      message: (data) => {
        if (this.link !== link) return;
        this.heard();
        if (data !== PONG_FRAME) this.role.receive(data);
      },
      close: (code) => {
        if (this.link !== link) return;
        this.lost(code);
      },
    });
    this.link = link;
    this.dialling = true;
    this.expect(link, DIAL_WITHIN_MS);
  }

  private greet(link: RoomLink, hello: string): void {
    link.send(hello);
    this.schedulePing();
    this.expect(
      link,
      this.options.helloAnswerWithinMs ?? DEFAULT_HELLO_ANSWER_WITHIN_MS,
    );
  }

  /** Gives a link up that has not opened, or not been answered, in time. */
  private expect(link: RoomLink, within: number): void {
    this.cancelHello = this.clock.at(this.clock.now() + within, () => {
      this.cancelHello = null;
      if (this.link !== link) return;
      link.close();
      this.lost(ABNORMAL_CLOSE_CODE);
    });
  }

  /** What the link was given time for has happened. */
  private answered(): void {
    this.cancelHello?.();
    this.cancelHello = null;
  }

  private lost(code: number): void {
    this.drop();
    const reason = roomCloseReasonForCode(code);
    if (reason !== null && roomCloseCodes[reason].terminal)
      return this.finish(reason);
    this.attempt += 1;
    this.setStatus({ phase: "reconnecting", attempt: this.attempt, reason });
    const ceiling = Math.min(
      this.retry.maximumDelayMs,
      this.retry.firstDelayMs * 2 ** (this.attempt - 1),
    );
    const delay = ceiling / 2 + (this.random() * ceiling) / 2;
    this.cancelRetry = this.clock.at(this.clock.now() + delay, () => {
      this.cancelRetry = null;
      this.connect();
    });
  }

  /** Forgets the link and everything that ran on it. */
  private drop(): void {
    const hadLink = this.link !== null;
    this.link = null;
    this.dialling = false;
    this.welcomed = false;
    this.cancelPing?.();
    this.cancelPing = null;
    this.heard();
    this.answered();
    if (hadLink) this.role.lost();
  }

  private finish(reason: RoomCloseReason | "owner"): void {
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.stopWakeEvents?.();
    this.stopWakeEvents = null;
    this.setStatus({ phase: "closed", reason });
  }

  private deviceWoke(): void {
    if (this.current.phase === "reconnecting" && this.cancelRetry) {
      this.cancelRetry();
      this.cancelRetry = null;
      this.connect();
    } else if (this.dialling) {
      // It was dialled on the network the device had before.
      this.link?.close();
      this.drop();
      this.connect();
    } else if (this.welcomed) this.ping();
  }

  private schedulePing(): void {
    if (!this.heartbeat) return;
    const { intervalMs } = this.heartbeat;
    this.cancelPing = this.clock.at(this.clock.now() + intervalMs, () => {
      this.cancelPing = null;
      this.ping();
      this.schedulePing();
    });
  }

  /** Asks the room to answer; a link that stays silent is dead. */
  private ping(): void {
    const link = this.link;
    if (!link || this.cancelAnswer) return;
    link.send(PING_FRAME);
    const answerWithinMs =
      this.heartbeat?.answerWithinMs ?? DEFAULT_HEARTBEAT.answerWithinMs;
    this.cancelAnswer = this.clock.at(this.clock.now() + answerWithinMs, () => {
      this.cancelAnswer = null;
      if (this.link !== link) return;
      link.close();
      this.lost(ABNORMAL_CLOSE_CODE);
    });
  }

  private heard(): void {
    this.heardAt = this.clock.now();
    this.cancelAnswer?.();
    this.cancelAnswer = null;
    this.cancelAsk?.();
    this.cancelAsk = null;
    this.setAnswering(true);
  }

  private setAnswering(answering: boolean): void {
    if (this.unanswered === !answering) return;
    this.unanswered = !answering;
    this.role.answering?.(answering);
  }

  private setStatus(status: RoomSessionStatus): void {
    this.current = status;
    this.role.status(status);
  }
}
