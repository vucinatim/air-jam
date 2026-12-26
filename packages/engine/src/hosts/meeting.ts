import { z } from "zod";
import { Allowance } from "./allowance";
import { closeCodes } from "./hello";

const MAX_WORDS_LENGTH = 20_000;
export const MAX_CARRIED_BYTES = 256 * 1024;
const MAX_GUESTS = 32;
const NUMBER_BYTES = 4;
/** What passing on a message costs the room besides its length, in bytes. */
const MESSAGE_COST = 200;
/** Bytes a second and at once: a player's controls, and a whole match for everyone the room carries it to. */
const GUEST_MAY = [64 * 1024, 512 * 1024] as const;
const DECIDER_MAY = [1024 * 1024, 4 * 1024 * 1024] as const;

/** How many turns a page may name: its last known one, and those the room may not have heard of. */
export const MAX_TURNS = 32;
/** How long a room is remembered after the last page left. */
export const REMEMBER_ROOM_MS = 24 * 60 * 60 * 1000;

const turn = z.string().min(22).max(100);
const words = z.string().max(MAX_WORDS_LENGTH);
const guest = z.number().int().nonnegative();

/** What a page says to the room that introduces it. */
const toRoomSchema = z.discriminatedUnion("type", [
  /**
   * It decides the match here. Each page that does takes a turn of its own and
   * names those it follows, so one that has handed the match on cannot take
   * it back.
   */
  z.object({
    type: z.literal("decide"),
    turn,
    follows: z.array(turn).max(MAX_TURNS),
  }),
  /** It wants to play with whoever decides. */
  z.object({ type: z.literal("seek") }),
  /** Words for the other side: from the deciding page for one guest, from a guest for that page. */
  z.object({ type: z.literal("tell"), guest: guest.optional(), words }),
]);
export type ToRoom = z.infer<typeof toRoomSchema>;

/** What the room says to a page. */
const fromRoomSchema = z.discriminatedUnion("type", [
  /** To a guest: nobody decides here now. */
  z.object({ type: z.literal("waiting") }),
  /** To a guest: whoever decides is here and knows of them. */
  z.object({ type: z.literal("met") }),
  /** To the page that decides: the room knows its turn. */
  z.object({ type: z.literal("decides") }),
  z.object({ type: z.literal("came"), guest }),
  z.object({ type: z.literal("left"), guest }),
  z.object({ type: z.literal("told"), guest: guest.optional(), words }),
]);
export type FromRoom = z.infer<typeof fromRoomSchema>;

export const readFromRoom = (text: string): FromRoom =>
  fromRoomSchema.parse(JSON.parse(text));

/** Who a page is here. It is kept with its socket, which may outlive the room's memory. */
export type MeetingRole =
  | { readonly decides: true }
  | { readonly decides: false; readonly guest: number };

export interface MeetingPage {
  role: MeetingRole | null;
  send(message: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

/** Puts a guest's number before what is carried from or to them. */
export const addressed = (number: number, message: Uint8Array): Uint8Array => {
  const whole = new Uint8Array(NUMBER_BYTES + message.byteLength);
  new DataView(whole.buffer).setUint32(0, number);
  whole.set(message, NUMBER_BYTES);
  return whole;
};

export const readAddressed = (
  whole: Uint8Array,
): { guest: number; message: Uint8Array } => ({
  guest: new DataView(whole.buffer, whole.byteOffset).getUint32(0),
  message: whole.subarray(NUMBER_BYTES),
});

/**
 * A room that introduces pages to the one among them that decides their
 * match. It passes on what they need to find a direct line, and carries the
 * match itself for those who cannot have one. It never looks into either.
 */
export class Meeting {
  private readonly allowances = new WeakMap<MeetingPage, Allowance>();

  constructor(
    /** Everyone connected now. */
    private readonly pages: () => Iterable<MeetingPage>,
    /** The turn of the page that decides here, or did last. */
    private readonly kept: { turn: string | null },
    /** A number nobody here has. */
    private readonly newNumber: () => number,
  ) {}

  /** Takes a message from a page. A malformed one throws, and its sender should be cut off. */
  receive(page: MeetingPage, message: string | Uint8Array, now: number): void {
    const allowance =
      this.allowances.get(page) ??
      new Allowance(...(page.role?.decides ? DECIDER_MAY : GUEST_MAY), now);
    this.allowances.set(page, allowance);
    if (!allowance.take(now, MESSAGE_COST + message.length))
      throw new Error("Too much at once.");
    if (typeof message !== "string") return this.carry(page, message);
    const said = toRoomSchema.parse(JSON.parse(message));
    if (said.type === "tell") return this.pass(page, said.guest, said.words);
    if (page.role) throw new Error("A page says once who it is.");
    if (said.type === "decide") this.welcomeDecider(page, said);
    else this.welcomeGuest(page);
  }

  closed(page: MeetingPage): void {
    const { role } = page;
    page.role = null;
    if (!role) return;
    if (!role.decides) {
      const decider = this.decider();
      if (decider) tell(decider, { type: "left", guest: role.guest });
    } else if (!this.decider())
      for (const [, other] of this.guests()) tell(other, { type: "waiting" });
  }

  private welcomeDecider(
    page: MeetingPage,
    { turn, follows }: { turn: string; follows: readonly string[] },
  ): void {
    const last = this.kept.turn;
    if (last !== null && last !== turn && !follows.includes(last))
      return page.close(closeCodes.taken, "Another page decides here.");
    this.kept.turn = turn;
    const before = this.decider();
    if (before) {
      before.role = null;
      before.close(closeCodes.moved, "Another page decides from this place.");
    }
    page.role = { decides: true };
    this.allowances.delete(page);
    tell(page, { type: "decides" });
    for (const [number, other] of this.guests()) {
      tell(page, { type: "came", guest: number });
      tell(other, { type: "met" });
    }
  }

  private welcomeGuest(page: MeetingPage): void {
    if ([...this.guests()].length >= MAX_GUESTS)
      return page.close(closeCodes.full, "Too many are waiting here.");
    const number = this.newNumber();
    page.role = { decides: false, guest: number };
    const decider = this.decider();
    if (!decider) return tell(page, { type: "waiting" });
    tell(decider, { type: "came", guest: number });
    tell(page, { type: "met" });
  }

  private pass(
    page: MeetingPage,
    to: number | undefined,
    passed: string,
  ): void {
    const other = this.across(page, to);
    if (!other || !page.role) return;
    tell(other, {
      type: "told",
      ...(!page.role.decides && { guest: page.role.guest }),
      words: passed,
    });
  }

  private carry(page: MeetingPage, bytes: Uint8Array): void {
    if (bytes.byteLength > MAX_CARRIED_BYTES)
      throw new RangeError("Too much to carry.");
    if (page.role && !page.role.decides)
      return this.decider()?.send(addressed(page.role.guest, bytes));
    const { guest: number, message } = readAddressed(bytes);
    this.across(page, number)?.send(message);
  }

  /** Who a page may talk to: guests only to the one who decides, and that one to any of them. */
  private across(
    { role }: MeetingPage,
    to: number | undefined,
  ): MeetingPage | undefined {
    if (!role) throw new Error("A page says first who it is.");
    if (!role.decides) return this.decider();
    // They may just have left.
    return this.guests().find(([number]) => number === to)?.[1];
  }

  private decider(): MeetingPage | undefined {
    return [...this.pages()].find(({ role }) => role?.decides);
  }

  private guests(): [number: number, page: MeetingPage][] {
    return [...this.pages()].flatMap((page) =>
      page.role && !page.role.decides ? [[page.role.guest, page]] : [],
    );
  }
}

const tell = (page: MeetingPage, message: FromRoom): void =>
  page.send(JSON.stringify(message));
