import {
  completeInputState,
  type AirJamButtonState,
  type AirJamInput,
  type AirJamInputState,
} from "@air-jam/engine/input";
import {
  decodeHostInputFrame,
  decodeInputPayload,
  encodeInputPayload,
  encodePhoneInputFrame,
  pressesBetween,
  type SeatId,
} from "../room-protocol";

/** A stick or axis must move this many hundredths to count, except to the centre or the rim. */
export const STICK_CHANGE_HUNDREDTHS = 2;
const RIM_HUNDREDTHS = 99.5;

type Change = "none" | "movement" | "edge";

const isMovement = (before: number[], after: number[]): boolean => {
  if (before.every((value, index) => value === after[index])) return false;
  const largest = Math.max(
    ...after.map((value, index) => Math.abs(value - (before[index] ?? 0))),
  );
  return (
    largest >= STICK_CHANGE_HUNDREDTHS ||
    after.every((value) => value === 0) ||
    Math.hypot(...after) >= RIM_HUNDREDTHS
  );
};

const signed = (byte: number | undefined): number =>
  byte === undefined ? 0 : byte > 127 ? byte - 256 : byte;

/**
 * A phone's controls on their way to the room. Phones send on change, at
 * most once per the room's input interval: a button edge goes at once,
 * because a press is the latency a player feels, while stick and axis
 * movement waits for the interval and counts only past the change threshold,
 * so a thumb held still sends nothing.
 */
export class PhoneInputLane {
  private latest: Uint8Array;
  private sent: Uint8Array | null = null;
  private sentAt = Number.NEGATIVE_INFINITY;

  /** Untouched controls are sent too, so a host learns where the press counts stand. */
  constructor(private readonly layout: AirJamInput) {
    this.latest = encodeInputPayload(layout, completeInputState(layout, {}));
  }

  update(state: AirJamInputState): void {
    this.latest = encodeInputPayload(this.layout, state);
  }

  /**
   * When the latest state should go out, or null when nothing worth sending
   * changed. `spacingMs` keeps every frame within the room's input rate.
   */
  due(intervalMs: number, spacingMs: number): number | null {
    const change = this.change();
    if (change === "none") return null;
    return (
      this.sentAt +
      (change === "edge" ? spacingMs : Math.max(intervalMs, spacingMs))
    );
  }

  /** The frame to send now, whether or not it changed. */
  take(now: number): Uint8Array {
    this.sent = this.latest;
    this.sentAt = now;
    return encodePhoneInputFrame(this.latest);
  }

  private change(): Change {
    const latest = this.latest;
    const sent = this.sent;
    if (sent === null) return "edge";
    let offset = 0;
    let change: Change = "none";
    for (const control of Object.values(this.layout)) {
      if (control.kind === "button") {
        if (latest[offset] !== sent[offset]) return "edge";
        offset += 1;
        continue;
      }
      const width = control.kind === "stick" ? 2 : 1;
      const before: number[] = [];
      const after: number[] = [];
      for (let index = 0; index < width; index += 1) {
        before.push(signed(sent[offset + index]));
        after.push(signed(latest[offset + index]));
      }
      if (isMovement(before, after)) change = "movement";
      offset += width;
    }
    return change;
  }
}

/** A phone back within this time plays the taps made meanwhile. Redialling alone makes a half-second blink an absence of seconds. */
const KEEP_TAPS_WITHIN_MS = 5_000;

interface CountedSeat {
  /** Every press the host has been told of, by button; it only grows. */
  readonly presses: Map<string, number>;
  /** Each button's counter as the seat's page last sent it; null until that page says where it stands. */
  counters: Map<string, number> | null;
  /** When the seat's phone went away; null while it is here. */
  awaySince: number | null;
}

/**
 * A host's view of every seat's controls, and the one place that counts a
 * seat's presses. A phone sends wrapping counters; whatever happens to the
 * phone's link, its page or this host's link, the count given to the game
 * grows only by presses made since the last frame it can be compared with.
 */
export class HostInputDecoder {
  private readonly seats = new Map<SeatId, CountedSeat>();

  constructor(private readonly layout: AirJamInput) {}

  /** The seats' states in a host input frame; malformed records are skipped. */
  decode(frame: Uint8Array): Array<{ seat: SeatId; state: AirJamInputState }> {
    const decoded: Array<{ seat: SeatId; state: AirJamInputState }> = [];
    for (const record of decodeHostInputFrame(frame)) {
      const state = decodeInputPayload(this.layout, record.payload);
      if (state === null) continue;
      decoded.push({
        seat: record.seat,
        state: this.count(record.seat, state),
      });
    }
    return decoded;
  }

  /** The seat's page is new: its counters start from zero. */
  restart(seat: SeatId): void {
    this.seat(seat).counters = new Map();
  }

  /** The room says whether the seat's phone is here; taps made during a long absence are not played. */
  present(id: SeatId, connected: boolean, now: number): void {
    const seat = this.seat(id);
    if (!connected) {
      seat.awaySince ??= now;
      return;
    }
    if (seat.awaySince !== null && now - seat.awaySince > KEEP_TAPS_WITHIN_MS)
      seat.counters = null;
    seat.awaySince = null;
  }

  /**
   * This host could not hear the seat for a while, and its page may have
   * changed: its next frame says where its counters stand and is no press.
   */
  resume(seat: SeatId): void {
    this.seat(seat).counters = null;
    this.seat(seat).awaySince = null;
  }

  /** The seat left the room. */
  forget(seat: SeatId): void {
    this.seats.delete(seat);
  }

  private seat(id: SeatId): CountedSeat {
    let seat = this.seats.get(id);
    if (!seat) {
      seat = { presses: new Map(), counters: new Map(), awaySince: null };
      this.seats.set(id, seat);
    }
    return seat;
  }

  private count(id: SeatId, sent: AirJamInputState): AirJamInputState {
    const seat = this.seat(id);
    const before = seat.counters;
    seat.counters = new Map();
    const state = { ...sent };
    for (const { kind, name } of Object.values(this.layout)) {
      if (kind !== "button") continue;
      const { down, presses: counter } = sent[name] as AirJamButtonState;
      const made = before ? pressesBetween(before.get(name) ?? 0, counter) : 0;
      const presses = (seat.presses.get(name) ?? 0) + made;
      seat.presses.set(name, presses);
      seat.counters.set(name, counter);
      state[name] = { down, presses };
    }
    return state;
  }
}
