import { sharedChance } from "../chance";
import type { Link } from "./link";

/** A connection as it behaves, one way, before anything is lost. */
export interface NetworkProfile {
  /** Milliseconds a message travels one way at best. */
  readonly delayMs: number;
  /** Milliseconds added at random, up to this much and usually little. */
  readonly jitterMs: number;
  /** The share of packets lost, from 0 to 1. */
  readonly loss: number;
  /**
   * `stream` is a WebSocket: nothing is lost or reordered, but one lost packet
   * holds up everything behind it until it was sent again. `packets` drops
   * what is lost and delivers the rest when it comes.
   */
  readonly carries: "stream" | "packets";
  /**
   * A radio that goes away again and again, as a Mac's does for AirDrop: what
   * is sent meanwhile leaves when it is back.
   */
  readonly pauses?: { readonly everyMs: number; readonly lastMs: number };
  /**
   * A line somebody else is filling, as a video being sent beside the game:
   * every message waits behind theirs and then leaves at what is left over.
   */
  readonly busy?: { readonly waitMs: number; readonly bytesPerSecond: number };
}

/** What every message costs besides itself, in headers. */
const HEADER_BYTES = 60;

/** The networks feel is judged on. Delays are round trips: 150 is 75 each way. */
export const networkProfiles = {
  local: { delayMs: 1, jitterMs: 1, loss: 0, carries: "stream" },
  good: { delayMs: 20, jitterMs: 5, loss: 0.001, carries: "stream" },
  far: { delayMs: 75, jitterMs: 15, loss: 0, carries: "stream" },
  bad: { delayMs: 75, jitterMs: 25, loss: 0.02, carries: "stream" },
  /** A Mac on its own Wi-Fi to a match in the nearest city, measured. */
  macWifi: {
    delayMs: 11,
    jitterMs: 4,
    loss: 0,
    carries: "stream",
    pauses: { everyMs: 512, lastMs: 85 },
  },
  /** What a player first called barely playable: stalls run into one another. */
  awful: { delayMs: 75, jitterMs: 75, loss: 0.075, carries: "stream" },
  /** A good line on which somebody sends a video beside the game. */
  crowded: {
    delayMs: 20,
    jitterMs: 5,
    loss: 0,
    carries: "stream",
    busy: { waitMs: 1500, bytesPerSecond: 3000 },
  },
  badPackets: { delayMs: 75, jitterMs: 25, loss: 0.02, carries: "packets" },
} as const satisfies Record<string, NetworkProfile>;

interface Travelling {
  readonly at: number;
  readonly order: number;
  readonly deliver: () => void;
}

/**
 * A network that exists only in the caller's time: the same seed and the same
 * messages arrive at the same moments every run.
 */
export class PretendNetwork {
  private travelling: Travelling[] = [];
  private readonly random: () => number;
  private sent = 0;
  private now = 0;

  constructor(seed: number) {
    this.random = sharedChance(seed, 1);
  }

  /**
   * One direction of a connection, which may change while it is used.
   * `receive` hears each message as it arrives.
   */
  link(
    profileNow: () => NetworkProfile,
    receive: (message: Uint8Array, now: number) => void,
  ): Link {
    let lastArrival = 0;
    let lastLeft = 0;
    return {
      get ordered() {
        return profileNow().carries === "stream";
      },
      congested: () => false,
      send: (message) => {
        const profile = profileNow();
        // Most messages are near the best delay and a few well past it.
        const travel = () =>
          profile.delayMs + profile.jitterMs * this.random() ** 2;
        if (profile.busy) {
          const { waitMs, bytesPerSecond } = profile.busy;
          lastLeft =
            Math.max(lastLeft, this.now + waitMs) +
            ((message.byteLength + HEADER_BYTES) * 1000) / bytesPerSecond;
        }
        if (profile.pauses) {
          const { everyMs, lastMs } = profile.pauses;
          const into = this.now % everyMs;
          if (into < lastMs)
            lastLeft = Math.max(lastLeft, this.now - into + lastMs);
        }
        let at = Math.max(lastLeft, this.now) + travel();
        const lost = () => this.random() < profile.loss;
        if (profile.carries === "packets") {
          if (lost()) return;
        } else {
          // TCP learns of a loss from what arrives after it, about a round
          // trip and a quarter later, and waits twice as long every time the
          // same packet is lost again.
          let wait = Math.max(profile.delayMs * 2.5, 30);
          while (lost()) {
            at += wait;
            wait *= 2;
          }
          at = lastArrival = Math.max(at, lastArrival);
        }
        this.sent += 1;
        this.travelling.push({
          at,
          order: this.sent,
          deliver: () => receive(message, at),
        });
      },
    };
  }

  /** Moves time on, delivering everything due in the order it arrives. */
  advance(now: number): void {
    const due = this.travelling
      .filter(({ at }) => at <= now)
      .sort((one, other) => one.at - other.at || one.order - other.order);
    this.travelling = this.travelling.filter(({ at }) => at > now);
    this.now = now;
    for (const { deliver } of due) deliver();
  }
}
