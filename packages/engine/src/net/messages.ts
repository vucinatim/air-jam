import type { EntityId, PlayerId } from "../fields";
import type { Game } from "../game";
import { Hash } from "../hash";
import type { StepControls } from "../input";
import type { Answer } from "../match";
import { fingerprintOf } from "../saved";
import type { Happening } from "../step";
import type { Sight } from "../view";
import { ByteReader, type ByteWriter } from "./bytes";
import { readControls, writeControls } from "./controls";
import { readValues, writeValues } from "./values";

/** One player's controls for one step, and what they saw. */
export interface StampedControls {
  readonly tick: number;
  readonly controls: StepControls;
  readonly seen: Sight;
}

export interface NumberedCommand {
  readonly number: number;
  readonly name: string;
  readonly payload?: unknown;
}

/** Everything a client says, said again until the authority confirms it. */
export interface ClientMessage {
  /** Drawn at random by each page, so a reloaded one is not taken for the old. */
  readonly page: number;
  /** The run of the authority its steps are counted in; 0 before it knows one. */
  readonly run: number;
  /** The client's own clock, echoed back to measure the round trip. */
  readonly sentAt: number;
  /** Milliseconds its newest snapshot came later than the quickest did. */
  readonly lateMs: number;
  /** Its line is too slow to play well. */
  readonly slow: boolean;
  /** Its player can see the game and play. */
  readonly ready: boolean;
  /** The newest snapshot it has; 0 when it needs a whole one. */
  readonly confirmed: number;
  readonly steps: readonly StampedControls[];
  readonly commands: readonly NumberedCommand[];
  /** Every command up to this number has its answer. */
  readonly answered: number;
}

/** Raised whenever the messages here change. A saved match knows nothing of them and goes on. */
const WIRE_VERSION = 1;

/** What a page and a match must agree on to understand each other: the game's data, and these messages. */
export const languageOf = (game: Game): number =>
  new Hash().text(JSON.stringify([WIRE_VERSION, fingerprintOf(game)])).value;

const CLIENT_MESSAGE = 1;
/** Told in the first byte, beside what kind of message it is. */
const CLIENT_IS_SLOW = 0x80;
const CLIENT_IS_READY = 0x40;
const SNAPSHOT_MESSAGE = 2;
const BROKEN_MESSAGE = 3;

export const MAX_CLIENT_MESSAGE_BYTES = 16 * 1024;
export const MAX_STEPS_PER_MESSAGE = 64;
export const MAX_COMMANDS_PER_MESSAGE = 16;
/** Commands of one player the authority holds, from their arrival until the page has the answer. */
export const MAX_COMMANDS_OPEN = 32;
/** The longest payload a command may carry, and the most of them one message does. */
export const MAX_PAYLOAD_LENGTH = 2_000;

const SEEN_PARTS = 256;
const CONTROLS_CHANGED = 1;
const THINGS_SEEN = 2;
/** Things nobody owns that a page shows at another moment than the others, all told with every step. */
export const MAX_THINGS_SEEN = 16;
/** How long ago a player saw the others, as it travels: 256ths of a step. */
export const roundSeen = (tick: number, seen: number): number =>
  tick -
  Math.max(0, Math.min(0xffff, Math.round((tick - seen) * SEEN_PARTS))) /
    SEEN_PARTS;

export const writeClientMessage = (
  writer: ByteWriter,
  game: Game,
  message: ClientMessage,
): void => {
  writer.u8(
    CLIENT_MESSAGE |
      (message.slow ? CLIENT_IS_SLOW : 0) |
      (message.ready ? CLIENT_IS_READY : 0),
  );
  writer.u32(message.page);
  writer.u32(message.run);
  writer.u32(message.sentAt >>> 0);
  writer.u16(Math.min(0xffff, Math.round(message.lateMs)));
  writer.u32(message.confirmed);
  writer.u8(message.steps.length);
  let previous: string | null = null;
  message.steps.forEach(({ tick, controls, seen }, index) => {
    if (index === 0) writer.u32(tick);
    const now = JSON.stringify(controls);
    writer.u8(
      (now === previous ? 0 : CONTROLS_CHANGED) |
        (seen.things.length > 0 ? THINGS_SEEN : 0),
    );
    if (now !== previous) writeControls(writer, game.input, controls);
    previous = now;
    writer.u16(Math.round((tick - seen.others) * SEEN_PARTS));
    if (seen.things.length === 0) return;
    writer.u8(seen.things.length);
    for (const [id, step] of seen.things) {
      writer.count(id);
      writer.u16(Math.round((tick - step) * SEEN_PARTS));
    }
  });
  writer.count(message.answered);
  writer.u8(message.commands.length);
  for (const { number, name, payload } of message.commands) {
    writer.count(number);
    writer.u8(game.commands.findIndex((command) => command.name === name));
    writer.u8(payload === undefined ? 0 : 1);
    if (payload !== undefined) writer.json(payload);
  }
};

const isClientMessage = (kind: number): boolean =>
  (kind & ~(CLIENT_IS_SLOW | CLIENT_IS_READY)) === CLIENT_MESSAGE;

/** Reads what a client sent; anything malformed throws a `RangeError` or `SyntaxError`. */
export const readClientMessage = (
  bytes: Uint8Array,
  game: Game,
): ClientMessage => {
  if (bytes.byteLength > MAX_CLIENT_MESSAGE_BYTES)
    throw new RangeError("The message is too large.");
  const reader = new ByteReader(bytes);
  const kind = reader.u8();
  if (!isClientMessage(kind)) throw new RangeError("Not a client's message.");
  const page = reader.u32();
  const run = reader.u32();
  const sentAt = reader.u32();
  const lateMs = reader.u16();
  const confirmed = reader.u32();
  const stepCount = reader.u8();
  if (stepCount > MAX_STEPS_PER_MESSAGE)
    throw new RangeError("Too many steps in one message.");
  const first = stepCount > 0 ? reader.u32() : 0;
  const steps: StampedControls[] = [];
  for (let index = 0; index < stepCount; index += 1) {
    const flags = reader.u8();
    const same = (flags & CONTROLS_CHANGED) === 0;
    const previous = steps[index - 1]?.controls;
    if (same && !previous) throw new RangeError("Nothing to repeat.");
    const controls = same ? previous : readControls(reader, game.input);
    const tick = first + index;
    const others = tick - reader.u16() / SEEN_PARTS;
    const thingCount = (flags & THINGS_SEEN) === 0 ? 0 : reader.u8();
    if (thingCount > MAX_THINGS_SEEN)
      throw new RangeError("Too many things seen in one step.");
    const things = Array.from(
      { length: thingCount },
      () => [reader.count(), tick - reader.u16() / SEEN_PARTS] as const,
    );
    steps.push({ tick, controls, seen: { others, things } });
  }
  const answered = reader.count();
  const commandCount = reader.u8();
  if (commandCount > MAX_COMMANDS_PER_MESSAGE)
    throw new RangeError("Too many commands in one message.");
  const commands: NumberedCommand[] = [];
  for (let index = 0; index < commandCount; index += 1) {
    const number = reader.count();
    const command = game.commands[reader.u8()];
    if (!command) throw new RangeError("There is no such command.");
    commands.push({
      number,
      name: command.name,
      ...(reader.u8() === 1 && { payload: reader.json() }),
    });
  }
  return {
    page,
    run,
    sentAt,
    lateMs,
    slow: (kind & CLIENT_IS_SLOW) !== 0,
    ready: (kind & CLIENT_IS_READY) !== 0,
    confirmed,
    steps,
    commands,
    answered,
  };
};

/** The run a client's message was meant for, whatever version of a game wrote it; null when it is none. */
export const runMeant = (bytes: Uint8Array): number | null => {
  const reader = new ByteReader(bytes);
  if (bytes.byteLength < 9 || !isClientMessage(reader.u8())) return null;
  reader.u32();
  return reader.u32();
};

/** What comes with every snapshot besides the world. */
export interface SnapshotHeader {
  readonly tick: number;
  /** The snapshot this one is the difference from; 0 for none. */
  readonly baseline: number;
  readonly you: PlayerId;
  /** See `Session.decidedBy`. */
  readonly decidedBy: PlayerId | null;
  /** Drawn at random by each run of the authority: one restarted from a save begins anew. */
  readonly run: number;
  /** Told, like the language, only with a snapshot that has no baseline. */
  readonly seed: number;
  /** See `languageOf`: a page of another version is told to reload. */
  readonly language: number;
  /** The client's clock in its latest message, and the milliseconds since that arrived. */
  readonly echo: number;
  readonly heldMs: number;
  /** The newest step whose controls arrived. */
  readonly stepsReceived: number;
  /**
   * How many steps early the controls came at their latest since the last
   * snapshot; below zero they missed their step. Null when none came.
   */
  readonly slack: number | null;
  /** Entities made so far for this player, so both sides name the next alike. */
  readonly made: number;
  /** Answers the client has not yet said it has. */
  readonly answers: readonly { number: number; answer: Answer }[];
  /** What happened since the baseline. */
  readonly happenings: readonly Happening[];
}

const NO_SLACK = 0x7fff;
const SLACK_PARTS = 64;

export const writeSnapshotHeader = (
  writer: ByteWriter,
  game: Game,
  header: SnapshotHeader,
): void => {
  writer.u8(SNAPSHOT_MESSAGE);
  writer.u32(header.tick);
  writer.u32(header.baseline);
  writer.u8(header.you);
  writer.u32(header.run);
  if (header.baseline === 0) {
    writer.u32(header.seed);
    writer.u32(header.language);
  }
  writer.u32(header.echo);
  writer.u16(Math.min(0xffff, Math.round(header.heldMs)));
  writer.u32(header.stepsReceived);
  writer.i16(
    header.slack === null
      ? NO_SLACK
      : Math.max(
          -NO_SLACK,
          Math.min(NO_SLACK - 1, Math.round(header.slack * SLACK_PARTS)),
        ),
  );
  writer.u8(header.decidedBy ?? 0);
  writer.count(header.made);
  writer.count(header.answers.length);
  for (const { number, answer } of header.answers) {
    writer.count(number);
    writer.json(answer.accepted ? null : answer.reason);
  }
  writer.count(header.happenings.length);
  for (const { tick, event, values, source } of header.happenings) {
    writer.count(header.tick - tick);
    writer.u8(game.events.indexOf(event));
    writer.u8(source.system);
    writer.count(source.entity);
    writeValues(writer, event.fields, values);
  }
};

export type AuthorityMessage =
  | {
      readonly type: "snapshot";
      readonly header: SnapshotHeader;
      /** Stands where the world's difference begins. */
      readonly reader: ByteReader;
    }
  | { readonly type: "broken"; readonly reason: string }
  /** Of another version of the game, so the rest cannot be read. */
  | { readonly type: "outdated" };

export const readAuthorityMessage = (
  bytes: Uint8Array,
  game: Game,
  language: number,
): AuthorityMessage => {
  const reader = new ByteReader(bytes);
  const kind = reader.u8();
  if (kind === BROKEN_MESSAGE)
    return { type: "broken", reason: String(reader.json()) };
  if (kind !== SNAPSHOT_MESSAGE)
    throw new RangeError("Not an authority's message.");
  const tick = reader.u32();
  const baseline = reader.u32();
  const you = reader.u8();
  const run = reader.u32();
  const seed = baseline === 0 ? reader.u32() : 0;
  if (baseline === 0 && reader.u32() !== language) return { type: "outdated" };
  const start = {
    tick,
    baseline,
    you,
    run,
    seed,
    language,
    echo: reader.u32(),
    heldMs: reader.u16(),
    stepsReceived: reader.u32(),
  };
  const slack = reader.i16();
  const decidedBy = reader.u8() || null;
  const made = reader.count();
  const answers = Array.from({ length: reader.count() }, () => {
    const number = reader.count();
    const reason = reader.json() as string | null;
    const answer: Answer =
      reason === null ? { accepted: true } : { accepted: false, reason };
    return { number, answer };
  });
  const happenings = Array.from({ length: reader.count() }, (): Happening => {
    const at = tick - reader.count();
    const event = game.events[reader.u8()];
    if (!event) throw new RangeError("There is no such event.");
    const system = reader.u8();
    const entity: EntityId = reader.count();
    return {
      tick: at,
      event,
      to: null,
      source: { system, entity },
      values: readValues(reader, event.fields),
    };
  });
  return {
    type: "snapshot",
    reader,
    header: {
      ...start,
      slack: slack === NO_SLACK ? null : slack / SLACK_PARTS,
      decidedBy,
      made,
      answers,
      happenings,
    },
  };
};

export const writeBroken = (writer: ByteWriter, reason: string): void => {
  writer.u8(BROKEN_MESSAGE);
  writer.json(reason);
};
