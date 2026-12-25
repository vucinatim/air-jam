import { z } from "zod";

export const MAXIMUM_ROOM_SEATS = 16;

const count = z.number().int().positive();
const duration = z.number().int().nonnegative();

/**
 * What a room enforces, fixed when it opens. Every host enforces the same
 * object against the time it passes in; hosted policy may tighten it per
 * account or app without the room knowing why.
 */
const roomLimitsShape = {
  seats: count.max(MAXIMUM_ROOM_SEATS),
  channels: count,
  /** How often a phone may send its controls; phones coalesce to it. */
  inputIntervalMs: count,
  /** One phone's whole control state; a host input record states its length in one byte. */
  inputBytes: count.max(255),
  inputsPerSecond: count,
  /** The most a channel's document may weigh; see `stateWeight`. */
  stateBytes: count,
  statesPerSecond: count,
  /** The most any other text frame may weigh. */
  frameBytes: count,
  /** Text frames other than state, per connection. */
  framesPerSecond: count,
  /** Frames that do not parse, within one second, before the connection is closed. */
  strikesPerSecond: count,
  /** How long a dropped seat is held, counted only while the host is here. */
  seatHoldMs: duration,
  /** How long the room waits for a host that was here and left. */
  hostGraceMs: count,
  maximumAgeMs: count,
};

/** Limits as configured: a field this release does not know is a mistake. */
export const roomLimitsSchema = z.strictObject(roomLimitsShape);

/** Limits as a room states them in its welcome, where a newer room may add fields and allow more. */
export const roomLimitsWireSchema = z.object({
  ...roomLimitsShape,
  seats: count,
  inputBytes: count,
});

export type RoomLimits = z.infer<typeof roomLimitsSchema>;

export const DEFAULT_ROOM_LIMITS: RoomLimits = Object.freeze({
  seats: MAXIMUM_ROOM_SEATS,
  channels: 8,
  inputIntervalMs: 16,
  inputBytes: 64,
  inputsPerSecond: 120,
  stateBytes: 65_536,
  statesPerSecond: 60,
  frameBytes: 8_192,
  framesPerSecond: 60,
  strikesPerSecond: 64,
  seatHoldMs: 120_000,
  hostGraceMs: 10 * 60_000,
  maximumAgeMs: 24 * 60 * 60 * 1000,
});
