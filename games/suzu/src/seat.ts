import { joinMatch, newSeatKey } from "@air-jam/engine/join";
import type { ClientReport } from "@air-jam/engine/net/client";
import { playLocally, type Session } from "@air-jam/engine/play";
import { practiceOnline, type Practice } from "@air-jam/engine/testing";
import { createBot } from "./game/bot";
import { suzu } from "./game/game";
import { FIRST_LINE, networkOf } from "./menu/line";

export type Way = "bot" | "alone" | "friend";

export interface Seat {
  readonly way: Way;
  readonly session: Session;
  /** The line in between, when it is a pretend one that can be spoiled. */
  readonly practice: Practice | null;
  /** How the line to the match is doing; none where the match is decided here. */
  readonly report: ClientReport | null;
}

const ROOM_LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const ROOM_LENGTH = 10;

const newRoom = () => {
  let room = "";
  while (room.length < ROOM_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // The bytes left over would make the first letters likelier.
    if (byte < 256 - (256 % ROOM_LETTERS.length))
      room += ROOM_LETTERS[byte % ROOM_LETTERS.length];
  }
  return room;
};

/** The room in the address, or a new one put there, so the address is the invitation. */
const roomOf = (asked: URLSearchParams) => {
  const given = asked.get("friend");
  if (given && /^[a-z0-9]{10}$/.test(given)) return given;
  const room = newRoom();
  asked.set("friend", room);
  history.replaceState(null, "", `?${asked}`);
  return room;
};

/** `?patience=old` waits for a late line as Suzu did at first, to feel the difference. */
const waitAsBefore = (covers: Practice["covers"]) => {
  covers.others = 0.9;
  covers.own = 1;
};

/** Kept by the tab, so a reloaded page finds its ringer again and a second tab gets another. */
const seatKey = (room: string) => {
  const place = `suzu-seat-${room}`;
  const kept = sessionStorage.getItem(place);
  if (kept) return kept;
  const made = newSeatKey();
  sessionStorage.setItem(place, made);
  return made;
};

/** Sits down at the match the address asks for. */
export const takeSeat = (): Seat => {
  const asked = new URLSearchParams(location.search);
  const seed = Date.now() >>> 0;
  const asBefore = asked.get("patience") === "old";
  if (asked.has("friend")) {
    const room = roomOf(asked);
    const session = joinMatch(
      suzu,
      `${location.origin.replace(/^http/, "ws")}/match/${room}`,
      { name: "Ringer", seat: seatKey(room) },
    );
    if (asBefore) waitAsBefore(session.covers);
    return { way: "friend", session, practice: null, report: session.report };
  }
  if (asked.has("alone"))
    return {
      way: "alone",
      session: playLocally(suzu, { name: "You", seed }),
      practice: null,
      report: null,
    };
  const practice = practiceOnline(suzu, {
    bots: [createBot()],
    network: networkOf(FIRST_LINE),
    seed,
  });
  if (asBefore) waitAsBefore(practice.covers);
  const { session, report } = practice;
  return { way: "bot", session, practice, report };
};
