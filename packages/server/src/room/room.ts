import {
  encodeFrame,
  encodeHostInputFrame,
  INPUT_FRAME_KIND,
  MAXIMUM_SEAT_NUMBER,
  parseHostHello,
  parseHostToRoomFrame,
  parsePhoneHello,
  parsePhoneToRoomFrame,
  PING_FRAME,
  PONG_FRAME,
  roomLimitsSchema,
  seatIdFromNumber,
  seatNumberFromId,
  utf8ByteLength,
  type HostHello,
  type HostToRoomFrame,
  type PhoneHello,
  type PhoneToRoomFrame,
  type RoomCloseReason,
  type RoomLimits,
  type RoomRole,
  type RoomToHostFrame,
  type RoomToPhoneFrame,
  type SeatId,
  type SeatKind,
  type SeatView,
} from "@air-jam/sdk/room-protocol";
import { ChannelCopies } from "./channel-copies.js";
import { ConnectionBudget, type FrameLane } from "./connection-budget.js";
import type {
  RoomCloseCause,
  RoomEvent,
  RoomFact,
  RoomLabels,
  SeatLeaveCause,
} from "./facts.js";
import {
  ROOM_SAVE_SCHEMA,
  type ConnectionId,
  type SavedRoom,
  type SavedRoomChanges,
  type SavedRoomRecord,
  type SavedSeat,
} from "./saved-room.js";
import { sameSecret } from "./secrets.js";

export interface RoomSetup {
  readonly code: string;
  readonly instance: string;
  /** The opening host's key; only it can be the host of this room. */
  readonly hostKey: string;
  readonly limits: RoomLimits;
  readonly labels: RoomLabels;
  /** What is on screen as the room opens, such as the game a hosted grant names. */
  readonly activity: string | null;
  /** Whether the host may change it, as a launcher does when it starts a game. */
  readonly activityChangeable: boolean;
}

export type RoomEffect =
  | { readonly send: ConnectionId; readonly data: string | Uint8Array }
  | { readonly close: ConnectionId; readonly reason: RoomCloseReason }
  | { readonly fact: RoomFact };

export type RoomStopReason = "operator" | "restarting";

export interface RoomDescription {
  readonly code: string;
  readonly instance: string;
  readonly labels: RoomLabels;
  readonly openedAt: number;
  readonly closed: boolean;
  readonly activity: string | null;
  readonly limits: RoomLimits;
  readonly seatsWanted: number;
  readonly locked: boolean;
  readonly host: {
    readonly connected: boolean;
    readonly awayUntil: number | null;
  };
  readonly seats: ReadonlyArray<{
    readonly id: SeatId;
    readonly number: number;
    readonly kind: SeatKind;
    readonly label: string;
    readonly connected: boolean;
    readonly holdUntil: number | null;
  }>;
  readonly channels: ReadonlyArray<{
    readonly channel: string;
    readonly revision: number;
    readonly weight: number;
  }>;
  /** Frames handled since this room was opened or restored. */
  readonly counters: Readonly<RoomCounters>;
}

interface RoomCounters {
  inputs: number;
  states: number;
  requests: number;
  signals: number;
  /** Frames over their lane's rate; a phone's latest input among them still arrives when the rate allows. */
  overRate: number;
  strikes: number;
}

/**
 * A seat's number is the lowest no seat in the room holds, held seats
 * included, and it keeps it for life; its id is never reused and never shown.
 */
const lowestFreeNumber = (taken: ReadonlySet<number | undefined>) => {
  let number = 1;
  while (taken.has(number)) number += 1;
  return number;
};

/** What a seat is called until its player names it, by its number. */
const defaultLabel = (kind: SeatKind, number: number) =>
  `${kind === "agent" ? "Agent" : "Player"} ${number}`;

interface Seat {
  readonly id: SeatId;
  /** The player's number on every screen, chosen by `lowestFreeNumber`. */
  readonly number: number;
  readonly key: string;
  readonly kind: SeatKind;
  label: string;
  localSeatLabel?: string;
  avatarId?: string;
  color: string;
  page?: string;
  /** Its phone took it back after it had gone free, and its owner has done nothing since. */
  unclaimed?: boolean;
  connection: ConnectionId | null;
  /** When it goes free; null while its phone is here, or while the host is away. */
  holdUntil: number | null;
}

type Connection =
  | { readonly role: "host"; readonly budget: ConnectionBudget }
  | {
      readonly role: "phone";
      readonly seat: SeatId;
      readonly budget: ConnectionBudget;
      /**
       * Requests sent on this connection that the host has yet to answer; an
       * answer settles only one of these, so a reloaded phone, whose request
       * ids start again, never takes an answer meant for its earlier page.
       */
      readonly requests: Set<number>;
      /**
       * How many answers may still come to requests made before the room was
       * restored, which it no longer knows.
       */
      forgotten: number;
      /** The controls as this connection first sent them, untouched or not. */
      restingInput: Uint8Array | null;
    };

/** Requests a phone may have waiting for the host; past it the oldest answer is no longer expected. */
const MAXIMUM_WAITING_REQUESTS = 256;

/** How long a room waits for the host it opened for; one that was here gets `hostGraceMs`. */
const FIRST_HOST_WAIT_MS = 60_000;

/** Dropped people a room remembers; past it the one gone longest is forgotten. */
const MAXIMUM_DROPPED_SEATS = 64;

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength &&
  left.every((byte, index) => byte === right[index]);

const PLAYER_COLORS = [
  "#38bdf8",
  "#a78bfa",
  "#f472b6",
  "#34d399",
  "#fbbf24",
  "#60a5fa",
  "#c084fc",
  "#fb7185",
  "#4ade80",
  "#f87171",
  "#22d3ee",
  "#a855f7",
  "#ec4899",
  "#10b981",
  "#f59e0b",
  "#3b82f6",
] as const;

/**
 * The most text worth reading as a state frame. A document's weight leaves out
 * punctuation, which can outweigh the content of many small entries, so the
 * weight decides what a channel may hold and this only bounds the reading.
 */
const largestStateFrame = (limits: RoomLimits): number =>
  limits.stateBytes * 4 + limits.frameBytes;

/**
 * One host, its seats and what flows between them. Bytes and the current time
 * go in; frames to send, connections to close and facts come out. The room
 * never waits, sets a timer, reads a clock or draws a random number: every
 * deadline is a timestamp in its state, and `nextWake` says when the host
 * should call `wake`. Every entry point first applies the deadlines that have
 * passed, so a late wake changes nothing a device can observe.
 */
export class Room {
  private readonly seats = new Map<SeatId, Seat>();
  private readonly seatsByKey = new Map<string, SeatId>();
  /** Seats that went free because their phone stayed away, by key; only that phone takes one back. */
  private readonly droppedSeats = new Map<string, Seat>();
  private readonly connections = new Map<ConnectionId, Connection>();
  private readonly channels: ChannelCopies;
  private readonly counters: RoomCounters = {
    inputs: 0,
    states: 0,
    requests: 0,
    signals: 0,
    overRate: 0,
    strikes: 0,
  };
  /** Each phone's latest input that arrived over its rate, delivered when its rate window ends. */
  private readonly heldInputs = new Map<ConnectionId, Uint8Array>();
  private hostConnection: ConnectionId | null = null;
  private hostAwayUntil: number | null;
  private activity: string | null;
  private seatsWanted: number;
  private locked = false;
  private nextSeatNumber = 1;
  private closed = false;
  private roomChanged = true;
  private readonly changedSeats = new Set<SeatId>();
  private readonly changedChannels = new Set<string>();
  private effects: RoomEffect[] = [];

  private constructor(
    private readonly code: string,
    private readonly instance: string,
    private readonly hostKey: string,
    private readonly limits: RoomLimits,
    private readonly labels: RoomLabels,
    private readonly activityChangeable: boolean,
    private readonly openedAt: number,
    activity: string | null,
  ) {
    this.channels = new ChannelCopies(limits);
    this.activity = activity;
    // No player is admitted until the host has said how many its game takes.
    this.seatsWanted = 0;
    this.hostAwayUntil =
      openedAt + Math.min(FIRST_HOST_WAIT_MS, limits.hostGraceMs);
  }

  static open(
    setup: RoomSetup,
    now: number,
  ): { room: Room; effects: RoomEffect[] } {
    const room = new Room(
      setup.code,
      setup.instance,
      setup.hostKey,
      roomLimitsSchema.parse(setup.limits),
      setup.labels,
      setup.activityChangeable,
      now,
      setup.activity,
    );
    const effects = room.run(now, () => room.fact(now, { kind: "opened" }));
    return { room, effects };
  }

  /**
   * Rebuilds a room from its saved state and the connections still open, as
   * a Durable Object does when it wakes. Devices whose connection closed
   * while the room was away are treated as having dropped now. State saved by
   * a newer release cannot be read: every connection is told the server is
   * restarting and there is no room.
   */
  static restore(
    saved: SavedRoom,
    live: readonly ConnectionId[],
    now: number,
  ): { room: Room | null; effects: RoomEffect[] } {
    if (saved.schema > ROOM_SAVE_SCHEMA)
      return {
        room: null,
        effects: live.map((connection) => ({
          close: connection,
          reason: "restarting",
        })),
      };
    const record = saved.room;
    const room = new Room(
      record.code,
      record.instance,
      record.hostKey,
      record.limits,
      record.labels,
      record.activityChangeable,
      record.openedAt,
      record.activity,
    );
    room.seatsWanted = record.seatsWanted;
    room.locked = record.locked;
    room.nextSeatNumber = record.nextSeatNumber;
    room.hostAwayUntil = record.hostAwayUntil;
    room.hostConnection = record.hostConnection;
    const savedSeats = Object.values(saved.seats).sort(
      (left, right) => seatNumberFromId(left.id) - seatNumberFromId(right.id),
    );
    const taken = new Set(
      savedSeats.filter((seat) => !seat.dropped).map((seat) => seat.number),
    );
    for (const { dropped, ...seat } of savedSeats) {
      if (seat.number !== undefined) {
        if (dropped)
          room.droppedSeats.set(seat.key, { ...seat, number: seat.number });
        else room.addSeat({ ...seat, number: seat.number });
        continue;
      }
      // Seats saved before schema 2 had no number; they take one in seat
      // order, and a default label named after the seat id takes it too.
      const number = lowestFreeNumber(taken);
      taken.add(number);
      const label =
        seat.label === `Player ${seatNumberFromId(seat.id)}`
          ? defaultLabel(seat.kind, number)
          : seat.label;
      room.addSeat({ ...seat, number, label });
      // Saved now, so a later wake never numbers them again from fewer seats.
      room.changedSeats.add(seat.id);
    }
    for (const channel of Object.values(saved.channels))
      room.channels.restore(channel);
    room.roomChanged = saved.schema < ROOM_SAVE_SCHEMA;
    // Bind what is still open before applying deadlines, so nothing is sent
    // to a connection that closed while the room was away.
    room.reconnect(new Set(live), now);
    room.settle(now);
    // Input held over the rate is not saved, so phones send their controls again.
    if (room.hostConnection !== null)
      room.toPhones({ type: "host", present: true });
    return { room, effects: room.effects };
  }

  /**
   * A device's first frame. `role` comes from the path it connected to, so
   * the path alone decides who may act as a host.
   */
  connect(
    connection: ConnectionId,
    role: RoomRole,
    hello: string,
    now: number,
  ): RoomEffect[] {
    return this.run(now, () => {
      if (this.connections.has(connection))
        throw new Error(`Connection ${connection} already said hello.`);
      if (this.closed) return this.closeConnection(connection, "closed");
      if (utf8ByteLength(hello) > this.limits.frameBytes)
        return this.closeConnection(connection, "limits-broken");
      if (role === "host") {
        const frame = parseHostHello(hello);
        if (!frame)
          return this.closeConnection(connection, "unsupported-version");
        this.connectHost(connection, frame, now);
      } else {
        const frame = parsePhoneHello(hello);
        if (!frame)
          return this.closeConnection(connection, "unsupported-version");
        this.connectPhone(connection, frame, now);
      }
    });
  }

  receive(
    connection: ConnectionId,
    data: string | Uint8Array,
    now: number,
  ): RoomEffect[] {
    return this.run(now, () => {
      const entry = this.connections.get(connection);
      if (!entry) return;
      if (data === PING_FRAME) {
        if (!entry.budget.spend("frame", now))
          return this.breakLimits(connection, entry, now);
        return this.send(connection, PONG_FRAME);
      }
      if (typeof data === "string") {
        if (entry.role === "host")
          this.receiveHostText(connection, entry, data, now);
        else this.receivePhoneText(connection, entry, data, now);
      } else if (entry.role === "phone") {
        this.receiveInput(connection, entry, data, now);
      } else this.ignore(connection, entry, "unknown", "frame", now);
    });
  }

  disconnect(connection: ConnectionId, now: number): RoomEffect[] {
    return this.run(now, () => {
      const entry = this.connections.get(connection);
      if (!entry) return;
      this.connections.delete(connection);
      this.release(entry, now);
    });
  }

  wake(now: number): RoomEffect[] {
    return this.run(now, () => {});
  }

  stop(reason: RoomStopReason, now: number): RoomEffect[] {
    return this.run(now, () => {
      if (!this.closed) this.closeRoom(reason, now);
    });
  }

  /** The earliest moment something is due, or null once the room is closed. */
  nextWake(): number | null {
    if (this.closed) return null;
    let earliest = this.openedAt + this.limits.maximumAgeMs;
    if (this.hostAwayUntil !== null)
      earliest = Math.min(earliest, this.hostAwayUntil);
    for (const seat of this.seats.values())
      if (seat.holdUntil !== null)
        earliest = Math.min(earliest, seat.holdUntil);
    for (const connection of this.heldInputs.keys()) {
      const entry = this.connections.get(connection);
      if (entry) earliest = Math.min(earliest, entry.budget.windowEndsAt);
    }
    const ask = this.hostConnection === null ? null : this.channels.nextAsk();
    if (ask !== null) earliest = Math.min(earliest, ask);
    return earliest;
  }

  save(): SavedRoomChanges | null {
    if (
      !this.roomChanged &&
      this.changedSeats.size === 0 &&
      this.changedChannels.size === 0
    )
      return null;
    const changes: SavedRoomChanges = {
      schema: ROOM_SAVE_SCHEMA,
      ...(this.roomChanged ? { room: this.record() } : {}),
      seats: Object.fromEntries(
        [...this.changedSeats].map((id) => [id, this.savedSeat(id)]),
      ),
      channels: Object.fromEntries(
        [...this.changedChannels].map((channel) => [
          channel,
          this.channels.saved(channel),
        ]),
      ),
    };
    this.roomChanged = false;
    this.changedSeats.clear();
    this.changedChannels.clear();
    return changes;
  }

  describe(): RoomDescription {
    return {
      code: this.code,
      instance: this.instance,
      labels: this.labels,
      openedAt: this.openedAt,
      closed: this.closed,
      activity: this.activity,
      limits: this.limits,
      seatsWanted: this.seatsWanted,
      locked: this.locked,
      host: {
        connected: this.hostConnection !== null,
        awayUntil: this.hostAwayUntil,
      },
      seats: [...this.seats.values()].map((seat) => ({
        id: seat.id,
        number: seat.number,
        kind: seat.kind,
        label: seat.localSeatLabel ?? seat.label,
        connected: seat.connection !== null,
        holdUntil: seat.holdUntil,
      })),
      channels: this.channels.describe(),
      counters: { ...this.counters },
    };
  }

  private run(now: number, work: () => void): RoomEffect[] {
    this.effects = [];
    this.settle(now);
    work();
    // A deadline of zero length, such as an agent seat's hold, is due at once.
    this.settle(now);
    return this.effects;
  }

  private settle(now: number): void {
    if (this.closed) return;
    // A late wake closes for whichever deadline passed first.
    const expiresAt = this.openedAt + this.limits.maximumAgeMs;
    const hostGoneAt = this.hostAwayUntil ?? Number.POSITIVE_INFINITY;
    if (now >= Math.min(expiresAt, hostGoneAt))
      return hostGoneAt < expiresAt
        ? this.closeRoom("host-gone", hostGoneAt)
        : this.closeRoom("expired", expiresAt);
    for (const seat of [...this.seats.values()])
      if (seat.holdUntil !== null && now >= seat.holdUntil)
        this.freeSeat(seat, "dropped", seat.holdUntil);
    for (const [connection, frame] of [...this.heldInputs]) {
      const entry = this.connections.get(connection);
      if (entry?.role !== "phone") {
        this.heldInputs.delete(connection);
        continue;
      }
      if (now < entry.budget.windowEndsAt) continue;
      this.heldInputs.delete(connection);
      if (entry.budget.fits("input", now)) this.forwardInput(entry, frame);
    }
    if (this.hostConnection !== null)
      for (const channel of this.channels.due(now))
        this.send(this.hostConnection, { type: "need", channel });
  }

  private reconnect(live: ReadonlySet<ConnectionId>, now: number): void {
    const hostDropped =
      this.hostConnection !== null && !live.has(this.hostConnection);
    if (hostDropped) this.hostConnection = null;
    const droppedSeats: Seat[] = [];
    for (const seat of this.seats.values())
      if (seat.connection !== null && !live.has(seat.connection)) {
        seat.connection = null;
        droppedSeats.push(seat);
      }
    if (this.hostConnection !== null)
      this.connections.set(this.hostConnection, {
        role: "host",
        budget: new ConnectionBudget(this.limits, now),
      });
    for (const seat of this.seats.values())
      if (seat.connection !== null)
        this.connections.set(seat.connection, {
          role: "phone",
          seat: seat.id,
          budget: new ConnectionBudget(this.limits, now),
          requests: new Set(),
          forgotten: MAXIMUM_WAITING_REQUESTS,
          restingInput: null,
        });
    if (hostDropped) this.hostLeft(now);
    for (const seat of droppedSeats) this.seatLeft(seat, now);
  }

  private connectHost(
    connection: ConnectionId,
    hello: HostHello,
    now: number,
  ): void {
    if (hello.instance !== undefined && hello.instance !== this.instance)
      return this.closeConnection(connection, "not-found");
    if (!sameSecret(hello.key, this.hostKey))
      return this.closeConnection(connection, "unauthorised");
    if (this.hostConnection !== null) {
      this.connections.delete(this.hostConnection);
      this.closeConnection(this.hostConnection, "replaced");
    } else
      for (const seat of this.seats.values())
        if (seat.connection === null) {
          seat.holdUntil = now + this.holdOf(seat);
          this.changedSeats.add(seat.id);
        }
    this.hostConnection = connection;
    this.hostAwayUntil = null;
    this.connections.set(connection, {
      role: "host",
      budget: new ConnectionBudget(this.limits, now),
    });
    this.seatsWanted = Math.min(hello.seats, this.limits.seats);
    this.roomChanged = true;
    this.send(connection, {
      type: "welcome",
      code: this.code,
      instance: this.instance,
      seats: this.seatViews(),
      channels: this.channels.forHost(),
      limits: this.limits,
      features: [],
      seatsWanted: this.seatsWanted,
      locked: this.locked,
      activity: this.activity,
    });
    // Phones send their controls again to every new host connection, even
    // one that replaced a connection the room still thought was open.
    this.toPhones({ type: "host", present: true });
  }

  private connectPhone(
    connection: ConnectionId,
    hello: PhoneHello,
    now: number,
  ): void {
    if (hello.instance !== undefined && hello.instance !== this.instance)
      return this.closeConnection(connection, "not-found");
    const existingId = this.seatsByKey.get(hello.key);
    let seat =
      existingId === undefined ? undefined : this.seats.get(existingId);
    let resumed: boolean | null = null;
    let inputBaseline = false;
    if (seat) {
      inputBaseline = hello.page !== seat.page;
      if (seat.connection !== null) {
        this.connections.delete(seat.connection);
        this.closeConnection(seat.connection, "replaced");
      } else resumed = true;
      const profile = hello.profile ?? {};
      if (profile.label !== undefined) seat.label = profile.label;
      if (profile.avatarId !== undefined) seat.avatarId = profile.avatarId;
      seat.localSeatLabel = profile.localSeatLabel;
    } else {
      const dropped = this.droppedSeats.get(hello.key);
      // A resume proves a seat the room no longer knows; it never makes one.
      if (hello.instance !== undefined && !dropped)
        return this.closeConnection(connection, "not-found");
      if (this.locked && !dropped)
        return this.closeConnection(connection, "locked");
      if (
        this.seats.size >= this.seatsWanted ||
        (!dropped && this.nextSeatNumber > MAXIMUM_SEAT_NUMBER)
      )
        return this.closeConnection(connection, "full");
      seat = dropped ? this.returnSeat(dropped, hello) : this.createSeat(hello);
      resumed = false;
    }
    seat.page = hello.page;
    seat.connection = connection;
    seat.holdUntil = null;
    this.changedSeats.add(seat.id);
    this.connections.set(connection, {
      role: "phone",
      seat: seat.id,
      budget: new ConnectionBudget(this.limits, now),
      requests: new Set(),
      forgotten: 0,
      restingInput: null,
    });
    this.send(connection, {
      type: "welcome",
      code: this.code,
      instance: this.instance,
      seat: seat.id,
      seats: this.seatViews(),
      channels: this.channels.forSeat(seat.id),
      limits: this.limits,
      features: [],
      host: this.hostConnection !== null,
    });
    this.announceSeat(seat, seat.id, inputBaseline);
    if (resumed !== null)
      this.fact(now, {
        kind: "seat-joined",
        seat: seat.id,
        seatKind: seat.kind,
        resumed,
      });
  }

  private createSeat(hello: PhoneHello): Seat {
    const seatNumber = this.nextSeatNumber;
    this.nextSeatNumber += 1;
    this.roomChanged = true;
    const number = lowestFreeNumber(this.numbersInUse());
    const seat: Seat = {
      id: seatIdFromNumber(seatNumber),
      number,
      key: hello.key,
      kind: hello.kind,
      label: hello.profile?.label ?? defaultLabel(hello.kind, number),
      localSeatLabel: hello.profile?.localSeatLabel,
      avatarId: hello.profile?.avatarId,
      color: this.freeColor(seatNumber),
      connection: null,
      holdUntil: null,
    };
    this.addSeat(seat);
    return seat;
  }

  /** A seat as its phone left it; what somebody else has taken meanwhile is replaced. */
  private returnSeat(dropped: Seat, hello: PhoneHello): Seat {
    this.droppedSeats.delete(dropped.key);
    const numbers = this.numbersInUse();
    const number = numbers.has(dropped.number)
      ? lowestFreeNumber(numbers)
      : dropped.number;
    const ownLabel =
      dropped.label === defaultLabel(dropped.kind, dropped.number)
        ? defaultLabel(dropped.kind, number)
        : dropped.label;
    const seat: Seat = {
      ...dropped,
      number,
      label: hello.profile?.label ?? ownLabel,
      localSeatLabel: hello.profile?.localSeatLabel,
      avatarId: hello.profile?.avatarId ?? dropped.avatarId,
      color: [...this.seats.values()].some(
        (other) => other.color === dropped.color,
      )
        ? this.freeColor(seatNumberFromId(dropped.id))
        : dropped.color,
      unclaimed: true,
    };
    this.addSeat(seat);
    return seat;
  }

  private numbersInUse(): Set<number> {
    return new Set([...this.seats.values()].map((seat) => seat.number));
  }

  private freeColor(seatNumber: number): string {
    const inUse = new Set([...this.seats.values()].map((seat) => seat.color));
    return (
      PLAYER_COLORS.find((color) => !inUse.has(color)) ??
      PLAYER_COLORS[(seatNumber - 1) % PLAYER_COLORS.length] ??
      PLAYER_COLORS[0]
    );
  }

  private addSeat(seat: Seat): void {
    this.seats.set(seat.id, seat);
    this.seatsByKey.set(seat.key, seat.id);
  }

  private receiveHostText(
    connection: ConnectionId,
    entry: Connection,
    text: string,
    now: number,
  ): void {
    const bytes = utf8ByteLength(text);
    if (bytes > largestStateFrame(this.limits))
      return this.breakLimits(connection, entry, now);
    const parsed = parseHostToRoomFrame(text);
    if (parsed.status !== "frame" && bytes > this.limits.stateBytes)
      return this.breakLimits(connection, entry, now);
    if (parsed.status !== "frame")
      return this.ignore(connection, entry, parsed.status, "frame", now);
    const frame = parsed.frame;
    if (frame.type !== "state" && bytes > this.limits.frameBytes)
      return this.breakLimits(connection, entry, now);
    if (frame.type === "response" && this.deliverAnswer(frame)) return;
    const admission = entry.budget.admit(
      frame.type === "state" ? "state" : "frame",
      now,
    );
    if (admission === "flooded")
      return this.breakLimits(connection, entry, now);
    if (admission === "over-rate") {
      this.counters.overRate += 1;
      // A dropped state frame leaves the room's copy behind the host's.
      if (frame.type === "state")
        this.channels.fellBehind(frame.channel, entry.budget.windowEndsAt);
      return;
    }
    this.handleHostFrame(connection, entry, frame, now);
  }

  /**
   * Hands an answer to the phone waiting for it; false when none is. It costs
   * the host none of its rate: the room let the request through, and the
   * phone's own rate already bounds how many answers it can be owed.
   */
  private deliverAnswer(
    answer: Extract<HostToRoomFrame, { type: "response" }>,
  ): boolean {
    const asker = this.seats.get(answer.seat)?.connection ?? null;
    const phone = asker === null ? undefined : this.connections.get(asker);
    if (asker === null || phone?.role !== "phone") return false;
    if (!phone.requests.delete(answer.id)) {
      if (phone.forgotten === 0) return false;
      phone.forgotten -= 1;
    }
    this.send(asker, {
      type: "response",
      id: answer.id,
      result: answer.result,
    });
    return true;
  }

  private handleHostFrame(
    connection: ConnectionId,
    entry: Connection,
    frame: HostToRoomFrame,
    now: number,
  ): void {
    switch (frame.type) {
      case "state": {
        this.counters.states += 1;
        const outcome = this.channels.receive(frame, now);
        if (outcome.kind === "applied") {
          this.changedChannels.add(outcome.channel);
          for (const seat of this.seats.values())
            if (seat.connection !== null)
              this.send(seat.connection, outcome.frameFor(seat.id));
        } else if (outcome.kind === "need") {
          this.send(connection, { type: "need", channel: outcome.channel });
        } else if (outcome.kind !== "waiting") {
          this.breakLimits(connection, entry, now);
        }
        return;
      }
      case "response":
        // Nobody waits for it; one somebody does is delivered before it is counted.
        return;
      case "signal": {
        this.counters.signals += 1;
        const signal = {
          type: "signal",
          kind: frame.kind,
          payload: frame.payload,
        } as const;
        if (frame.seat === undefined) return this.toPhones(signal);
        const seat = this.seats.get(frame.seat);
        if (seat?.connection) this.send(seat.connection, signal);
        return;
      }
      case "room":
        if (frame.seats !== undefined)
          this.seatsWanted = Math.min(frame.seats, this.limits.seats);
        if (frame.locked !== undefined) this.locked = frame.locked;
        this.roomChanged = true;
        return;
      case "remove": {
        const seat = this.seats.get(frame.seat);
        if (!seat) return;
        if (seat.connection !== null) {
          this.connections.delete(seat.connection);
          this.closeConnection(seat.connection, "removed");
        }
        return this.freeSeat(seat, "removed", now);
      }
      case "color": {
        const seat = this.seats.get(frame.seat);
        if (!seat || seat.color === frame.color) return;
        seat.color = frame.color;
        this.changedSeats.add(seat.id);
        return this.announceSeat(seat, null);
      }
      case "drop":
        if (!this.channels.drop(frame.channel)) return;
        this.changedChannels.add(frame.channel);
        return this.toPhones({ type: "drop", channel: frame.channel });
      case "activity": {
        if (!this.activityChangeable)
          return this.strike(connection, entry, now);
        if (frame.activity === this.activity) return;
        const previous = this.activity;
        this.activity = frame.activity;
        this.roomChanged = true;
        return this.fact(now, {
          kind: "activity",
          activity: frame.activity,
          previous,
        });
      }
      case "end":
        return this.closeRoom("ended", now);
    }
  }

  private receivePhoneText(
    connection: ConnectionId,
    entry: Extract<Connection, { role: "phone" }>,
    text: string,
    now: number,
  ): void {
    if (utf8ByteLength(text) > this.limits.frameBytes)
      return this.breakLimits(connection, entry, now);
    const parsed = parsePhoneToRoomFrame(text);
    if (parsed.status !== "frame")
      return this.ignore(connection, entry, parsed.status, "frame", now);
    const admission = entry.budget.admit("frame", now);
    if (admission === "flooded")
      return this.breakLimits(connection, entry, now);
    if (admission === "over-rate") {
      this.counters.overRate += 1;
      return;
    }
    this.handlePhoneFrame(connection, entry, parsed.frame, now);
  }

  private handlePhoneFrame(
    connection: ConnectionId,
    entry: Extract<Connection, { role: "phone" }>,
    frame: PhoneToRoomFrame,
    now: number,
  ): void {
    const seatId = entry.seat;
    const seat = this.seats.get(seatId);
    if (!seat) throw new Error(`Connection ${connection} has no seat.`);
    switch (frame.type) {
      case "request":
        this.counters.requests += 1;
        this.claim(seat);
        if (this.hostConnection === null)
          return this.send(connection, {
            type: "response",
            id: frame.id,
            refused: "host-away",
          });
        if (entry.requests.size >= MAXIMUM_WAITING_REQUESTS) {
          const [oldest] = entry.requests;
          if (oldest !== undefined) entry.requests.delete(oldest);
        }
        entry.requests.add(frame.id);
        return this.send(this.hostConnection, {
          type: "request",
          seat: seatId,
          id: frame.id,
          channel: frame.channel,
          name: frame.name,
          payload: frame.payload,
        });
      case "profile":
        if (frame.label !== undefined) seat.label = frame.label;
        if (frame.avatarId !== undefined) seat.avatarId = frame.avatarId;
        this.changedSeats.add(seatId);
        return this.announceSeat(seat, null);
      case "leave":
        this.connections.delete(connection);
        this.closeConnection(connection, "left");
        return this.freeSeat(seat, "left", now);
      case "baseline":
        return this.toHost({
          type: "seat",
          seat: this.seatView(seat),
          inputBaseline: true,
        });
    }
  }

  private receiveInput(
    connection: ConnectionId,
    entry: Extract<Connection, { role: "phone" }>,
    frame: Uint8Array,
    now: number,
  ): void {
    if (frame[0] !== INPUT_FRAME_KIND)
      return this.ignore(connection, entry, "unknown", "input", now);
    if (frame.byteLength - 1 > this.limits.inputBytes)
      return this.breakLimits(connection, entry, now);
    const admission = entry.budget.admit("input", now);
    if (admission === "flooded")
      return this.breakLimits(connection, entry, now);
    if (admission === "over-rate") {
      this.counters.overRate += 1;
      this.heldInputs.set(connection, frame);
      return;
    }
    this.heldInputs.delete(connection);
    this.forwardInput(entry, frame);
  }

  private forwardInput(
    entry: Extract<Connection, { role: "phone" }>,
    frame: Uint8Array,
  ): void {
    // A phone sends its controls when it joins and when the host returns;
    // only a change is somebody touching them.
    const controls = frame.slice(1);
    if (entry.restingInput === null) entry.restingInput = controls;
    else if (!sameBytes(entry.restingInput, controls)) {
      const seat = this.seats.get(entry.seat);
      if (seat) this.claim(seat);
    }
    if (this.hostConnection === null) return;
    this.counters.inputs += 1;
    this.send(this.hostConnection, encodeHostInputFrame(entry.seat, frame));
  }

  /**
   * A frame the room does not act on still spends its lane's flood
   * allowance; one that does not parse is also a strike, and one nested too
   * deep breaks the limits outright.
   */
  private ignore(
    connection: ConnectionId,
    entry: Connection,
    status: "unknown" | "invalid" | "too-deep",
    lane: FrameLane,
    now: number,
  ): void {
    if (status === "too-deep" || !entry.budget.spend(lane, now))
      return this.breakLimits(connection, entry, now);
    if (status === "invalid") this.strike(connection, entry, now);
  }

  private strike(
    connection: ConnectionId,
    entry: Connection,
    now: number,
  ): void {
    this.counters.strikes += 1;
    if (entry.budget.strike(now)) this.breakLimits(connection, entry, now);
  }

  /** Sizes are a property of the content, so a breach is final rather than counted. */
  private breakLimits(
    connection: ConnectionId,
    entry: Connection,
    now: number,
  ): void {
    this.connections.delete(connection);
    this.closeConnection(connection, "limits-broken");
    this.release(entry, now);
  }

  /** What follows a connection ending while its host or seat stays. */
  private release(entry: Connection, now: number): void {
    if (entry.role === "host") return this.hostLeft(now);
    const seat = this.seats.get(entry.seat);
    if (seat) this.seatLeft(seat, now);
  }

  private hostLeft(now: number): void {
    this.hostConnection = null;
    this.hostAwayUntil = now + this.limits.hostGraceMs;
    this.roomChanged = true;
    for (const seat of this.seats.values())
      if (seat.holdUntil !== null) {
        seat.holdUntil = null;
        this.changedSeats.add(seat.id);
      }
    this.toPhones({ type: "host", present: false });
  }

  /** The seat's owner did something, so it is held again like any player's. */
  private claim(seat: Seat): void {
    if (!seat.unclaimed) return;
    seat.unclaimed = undefined;
    this.changedSeats.add(seat.id);
  }

  private holdOf(seat: Seat): number {
    return seat.kind === "agent" || seat.unclaimed ? 0 : this.limits.seatHoldMs;
  }

  /** A seat's hold runs only while the host is here: nobody can come back to a screen that is gone. */
  private seatLeft(seat: Seat, now: number): void {
    seat.connection = null;
    const hold = this.holdOf(seat);
    if (hold === 0 && this.hostConnection !== null)
      return this.freeSeat(seat, "dropped", now);
    seat.holdUntil = this.hostConnection === null ? null : now + hold;
    this.changedSeats.add(seat.id);
    this.announceSeat(seat, null);
    this.fact(now, { kind: "seat-dropped", seat: seat.id });
  }

  private freeSeat(seat: Seat, cause: SeatLeaveCause, at: number): void {
    this.seats.delete(seat.id);
    this.seatsByKey.delete(seat.key);
    this.changedSeats.add(seat.id);
    if (cause === "dropped" && seat.kind !== "agent") this.rememberSeat(seat);
    const left = { type: "left", seat: seat.id } as const;
    this.toHost(left);
    this.toPhones(left);
    this.fact(at, { kind: "seat-left", seat: seat.id, cause });
  }

  private rememberSeat(seat: Seat): void {
    this.droppedSeats.set(seat.key, {
      ...seat,
      connection: null,
      holdUntil: null,
    });
    if (this.droppedSeats.size <= MAXIMUM_DROPPED_SEATS) return;
    const [oldest] = this.droppedSeats.values();
    if (!oldest) return;
    this.droppedSeats.delete(oldest.key);
    this.changedSeats.add(oldest.id);
  }

  private closeRoom(cause: RoomCloseCause, at: number): void {
    const reason = cause === "restarting" ? "restarting" : "closed";
    for (const connection of this.connections.keys())
      this.closeConnection(connection, reason);
    this.connections.clear();
    this.hostConnection = null;
    this.closed = true;
    this.fact(at, { kind: "closed", cause });
  }

  private announceSeat(
    seat: Seat,
    except: SeatId | null,
    inputBaseline = false,
  ): void {
    const frame = { type: "seat", seat: this.seatView(seat) } as const;
    this.toHost(inputBaseline ? { ...frame, inputBaseline: true } : frame);
    for (const other of this.seats.values())
      if (other.id !== except && other.connection !== null)
        this.send(other.connection, frame);
  }

  private seatView(seat: Seat): SeatView {
    return {
      id: seat.id,
      number: seat.number,
      label: seat.localSeatLabel ?? seat.label,
      color: seat.color,
      avatarId: seat.avatarId,
      kind: seat.kind,
      connected: seat.connection !== null,
    };
  }

  private seatViews(): SeatView[] {
    return [...this.seats.values()].map((seat) => this.seatView(seat));
  }

  private toHost(frame: RoomToHostFrame): void {
    if (this.hostConnection !== null) this.send(this.hostConnection, frame);
  }

  private toPhones(frame: RoomToPhoneFrame): void {
    const data = encodeFrame(frame);
    for (const seat of this.seats.values())
      if (seat.connection !== null) this.send(seat.connection, data);
  }

  private send(
    connection: ConnectionId,
    frame: RoomToHostFrame | RoomToPhoneFrame | string | Uint8Array,
  ): void {
    const data =
      typeof frame === "string" || frame instanceof Uint8Array
        ? frame
        : encodeFrame(frame);
    this.effects.push({ send: connection, data });
  }

  private closeConnection(
    connection: ConnectionId,
    reason: RoomCloseReason,
  ): void {
    this.effects.push({ close: connection, reason });
  }

  private fact(at: number, event: RoomEvent): void {
    this.effects.push({
      fact: {
        at,
        code: this.code,
        instance: this.instance,
        labels: this.labels,
        ...event,
      },
    });
  }

  private record(): SavedRoomRecord {
    return {
      code: this.code,
      instance: this.instance,
      hostKey: this.hostKey,
      limits: this.limits,
      labels: this.labels,
      activity: this.activity,
      activityChangeable: this.activityChangeable,
      openedAt: this.openedAt,
      seatsWanted: this.seatsWanted,
      locked: this.locked,
      nextSeatNumber: this.nextSeatNumber,
      hostConnection: this.hostConnection,
      hostAwayUntil: this.hostAwayUntil,
    };
  }

  private savedSeat(id: SeatId): SavedSeat | null {
    const seat = this.seats.get(id);
    if (seat) return { ...seat };
    for (const dropped of this.droppedSeats.values())
      if (dropped.id === id) return { ...dropped, dropped: true };
    return null;
  }
}
