import { z } from "zod";
import { channelCopySchema, seatViewSchema } from "../room-protocol";
import { airJamSettingsValuesSchema } from "./settings";

/**
 * What reaches a host's game from outside and changes what its simulation
 * reads: a seat joining, changing or dropping (`seat`), a seat freed
 * (`left`), a seat's controls (`input`), the runtime pausing or playing
 * (`runtime`), a store action applied between steps (`action`) and a
 * settings change (`settings`).
 */
export const AIR_JAM_INPUT_LOG_EVENTS = [
  "seat",
  "left",
  "input",
  "runtime",
  "action",
  "settings",
] as const;

const inputLogEntrySchema = z
  .object({
    /** The step the event reached the game before. */
    tick: z.number().int().positive(),
    event: z.enum(AIR_JAM_INPUT_LOG_EVENTS),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

/** What a reloaded host took over, when the log does not begin with the run. */
const inputLogStartSchema = z
  .object({
    /** Steps the run had taken. */
    tick: z.number().int().nonnegative(),
    /** Who had a place in the room. */
    seats: z.array(seatViewSchema),
    /** The room's copies the host took the run back from. */
    copies: z.array(channelCopySchema),
  })
  .strict();

export type AirJamInputLogStart = z.infer<typeof inputLogStartSchema>;

/**
 * Everything that reached a host's game from outside, by simulation step:
 * players joining, dropping and leaving, runtime state, store actions applied between
 * steps, and each seat's controls whenever they changed. Fed back to a host
 * with the same seed, it plays the same match.
 */
export const airJamInputLogSchema = z
  .object({
    version: z.literal(3),
    settings: airJamSettingsValuesSchema,
    seed: z.number().int().min(0).max(0xffff_ffff),
    stepMs: z.number().positive(),
    /** Steps the run had taken when the log ends. */
    ticks: z.number().int().nonnegative(),
    /** The store domain of stores that declare none, so actions find their store again. */
    storeDomain: z.string().min(1),
    start: inputLogStartSchema.optional(),
    entries: z.array(inputLogEntrySchema),
  })
  .strict();

export type AirJamInputLog = z.infer<typeof airJamInputLogSchema>;
export type AirJamInputLogEntry = AirJamInputLog["entries"][number];
export type AirJamInputLogEvent = AirJamInputLogEntry["event"];

/** Maximum played game time retained from the start of a log. */
export const AIR_JAM_INPUT_LOG_MAX_GAME_MS = 30 * 60 * 1000;
/** Sum of JSON lengths of entries, without serializing the whole log per step. */
export const AIR_JAM_INPUT_LOG_MAX_ENTRY_BYTES = 16 * 1024 * 1024;

/** A stable prefix, including any events pending after its last step. */
export interface AirJamInputLogCut {
  ticks: number;
  entryCount: number;
}

/** Collects a bounded input log. Entry positions and ticks never change. */
export class InputRecorder {
  private readonly entries: AirJamInputLogEntry[] = [];
  private bytes = 0;
  private ticks: number;
  private committedCount = 0;
  private frozen = false;

  constructor(private readonly start?: AirJamInputLogStart) {
    this.ticks = start?.tick ?? 0;
  }

  /** Number of appended entries, used to index separate wall times; never serialized into the replay log. */
  get entryCount(): number {
    return this.entries.length;
  }

  get full(): boolean {
    return this.frozen;
  }

  private append(entry: AirJamInputLogEntry): boolean {
    const bytes = JSON.stringify(entry).length;
    if (this.bytes + bytes > AIR_JAM_INPUT_LOG_MAX_ENTRY_BYTES) {
      this.frozen = true;
      return false;
    }
    this.entries.push(entry);
    this.bytes += bytes;
    return true;
  }

  /** Notes an event between steps with the tick it will reach. */
  record(event: AirJamInputLogEvent, payload: object): void {
    if (this.full) return;
    this.append({
      tick: this.ticks + 1,
      event,
      payload: structuredClone(payload) as Record<string, unknown>,
    });
  }

  /** Commits a whole step only if its time and all its entries fit. */
  flush(
    tick: number,
    entries: readonly Omit<AirJamInputLogEntry, "tick">[],
    stepMs: number,
  ): void {
    if (this.full) return;
    if (
      (tick - (this.start?.tick ?? 0)) * stepMs >
      AIR_JAM_INPUT_LOG_MAX_GAME_MS
    ) {
      this.frozen = true;
      return;
    }
    for (const entry of entries) {
      if (!this.append({ tick, ...entry })) return;
    }
    this.ticks = tick;
    this.committedCount = this.entries.length;
  }

  log(
    header: Omit<AirJamInputLog, "version" | "entries" | "ticks" | "start">,
    cut?: AirJamInputLogCut,
  ): AirJamInputLog {
    const ticks = cut?.ticks ?? this.ticks;
    const count =
      cut?.entryCount ??
      (this.full ? this.committedCount : this.entries.length);
    if (
      cut &&
      (ticks > this.ticks ||
        count > this.entries.length ||
        (count > 0 && this.entries[count - 1].tick > ticks + 1))
    )
      throw new Error("Invalid input log cut.");
    return {
      version: 3,
      ...header,
      ...(this.start
        ? {
            start: {
              tick: this.start.tick,
              seats: this.start.seats,
              copies: this.start.copies,
            },
          }
        : {}),
      ticks,
      // Retain the bounded backing prefix even on overflow: a previously read
      // cut may include pending entries, although a new full log excludes them.
      entries: this.entries.slice(0, count),
    };
  }
}
